#!/usr/bin/env python3
"""参照レイヤー GeoJSON -> bike_infra の D1 投入 SQL（純stdlib）。

読み込むのは表示専用レイヤーの GeoJSON（`tools/fetch-osm-bike.py` の OSM 抽出や
`public/data/bike-extra.geojson`）。reports / 集約 / ルート採点とは無関係。

- staging (`bike_infra_next`) に全行を入れてから、検証 → 入れ替えの順に SQL を出す。
  入れ替えは「live への upsert 1文」と「staging に無い id の削除1文」。どちらも
  単一ステートメントなので、途中で失敗しても live の既存行は消えない
  （日本の D1 は明示的な BEGIN/COMMIT を受け付けないため、複数文のトランザクションは
  使わない。upsert が失敗した場合は live は旧データのまま）。
- bbox 列 (min_lat/min_lng/max_lat/max_lng) を計算して入れる。viewport クエリは
  この列と `idx_bike_infra_bbox` で引く（migration 00016）。
- 品質ゲート（生成時に落とす）:
  - 1区間 ≤ 200m。超える feature は捨てる（`--max-segment-m`）
  - 日本 bbox（緯度20–46 / 経度122–154）の外を含む feature は捨てる
  - id 重複はエラー（生成を止める）
- 生成物はコミットしない（既定は .wrangler/ 配下）。

使い方:
  python3 tools/import-bike-infra-d1.py bike-osm.geojson public/data/bike-extra.geojson \
    --out-dir .wrangler/bike-infra-import
  # 生成物を 00 → 10* → 98（検証）→ 99* の順に流す。手順は docs/bike-infra.md。
"""
import argparse
import datetime
import hashlib
import json
import math
import os

# 参照レイヤーに 200m 超の直線を出さない。東京都データの「建物を突っ切る線」と
# 同じ基準を OSM 側にも通す。分割ではなく除外（分割は fetch-osm-bike.py の仕事）。
MAX_SEGMENT_M = 200.0
# 日本の bbox（南, 西, 北, 東）。fetch-osm-bike.py と同じ。
JAPAN_BBOX = (20.0, 122.0, 46.0, 154.0)
DEFAULT_ROWS_PER_FILE = 2000
DEFAULT_TTL_DAYS = 90
# D1 の 1ステートメント上限は 100KB。余裕を残して 90KB で切る。
STATEMENT_BUDGET = 90 * 1024

COLUMNS = ("id", "kind", "name", "geometry", "source", "observed_at", "expires_at",
           "min_lat", "min_lng", "max_lat", "max_lng")


def dist_m(a, b):
    r = math.pi / 180
    x = (b[0] - a[0]) * r * math.cos((a[1] + b[1]) * r / 2)
    y = (b[1] - a[1]) * r
    return math.hypot(x, y) * 6371000


def clean_coords(raw):
    coords = []
    for pair in raw if isinstance(raw, list) else []:
        if not isinstance(pair, (list, tuple)) or len(pair) < 2:
            continue
        lng, lat = pair[0], pair[1]
        if not isinstance(lng, (int, float)) or not isinstance(lat, (int, float)):
            continue
        if not (-180 <= lng <= 180 and -90 <= lat <= 90):
            continue
        coords.append((round(float(lng), 6), round(float(lat), 6)))
    return coords


def stable_id(source, name, coords):
    payload = json.dumps([source, name, coords], ensure_ascii=False, separators=(",", ":"))
    return "geo-" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def sql_literal(value):
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return repr(float(value))
    return "'" + str(value).replace("'", "''") + "'"


def feature_lines(feature):
    geometry = feature.get("geometry") or {}
    kind = geometry.get("type")
    coords = geometry.get("coordinates")
    if kind == "LineString":
        return [coords]
    if kind == "MultiLineString":
        return coords if isinstance(coords, list) else []
    return []


def in_japan(point):
    south, west, north, east = JAPAN_BBOX
    return south <= point[1] <= north and west <= point[0] <= east


def rows_from_feature(feature, ttl_days, fallback_observed_at, stats):
    """1 feature -> 行のリスト。品質ゲートで落としたものは stats に数える。"""
    props = feature.get("properties") or {}
    kind = props.get("kind") if isinstance(props.get("kind"), str) and props.get("kind") else "other"
    name = props.get("name") if isinstance(props.get("name"), str) else None
    source = props.get("source") if isinstance(props.get("source"), str) and props.get("source") else "OpenStreetMap"
    observed_at = (props.get("observed_at") if isinstance(props.get("observed_at"), str) and props.get("observed_at")
                   else fallback_observed_at)
    explicit_id = props.get("id") if isinstance(props.get("id"), str) and props.get("id") else feature.get("id")
    expires_at = (datetime.datetime.now(datetime.timezone.utc)
                  + datetime.timedelta(days=ttl_days)).strftime("%Y-%m-%dT%H:%M:%SZ")

    lines = [coords for coords in (clean_coords(line) for line in feature_lines(feature)) if len(coords) >= 2]
    if not lines:
        stats["dropped_short"] += 1
        return []
    # ゲートは feature 単位ではなく線単位で判定し、通った線だけを残す。
    accepted = []
    for coords in lines:
        if any(not in_japan(point) for point in coords):
            stats["dropped_outside_japan"] += 1
            continue
        longest = max(dist_m(a, b) for a, b in zip(coords, coords[1:]))
        if longest > MAX_SEGMENT_M:
            stats["dropped_long_segment"] += 1
            continue
        stats["max_segment_m"] = max(stats["max_segment_m"], longest)
        accepted.append(coords)
    rows = []
    for index, coords in enumerate(accepted):
        lngs = [point[0] for point in coords]
        lats = [point[1] for point in coords]
        # OSM 抽出は `osm-way/<id>` を明示的に持つ。1 feature が複数行になるときだけ
        # 枝番を付け、id 重複（= 上書き事故）を防ぐ。
        row_id = explicit_id or stable_id(source, name, coords)
        if explicit_id and len(accepted) > 1:
            row_id = f"{explicit_id}#{index}"
        geometry = {"type": "LineString", "coordinates": [list(p) for p in coords],
                    "bbox": [min(lngs), min(lats), max(lngs), max(lats)]}
        rows.append({
            "id": row_id,
            "kind": kind,
            "name": name,
            "geometry": json.dumps(geometry, ensure_ascii=False, separators=(",", ":")),
            "source": source,
            "observed_at": observed_at,
            "expires_at": expires_at,
            "min_lat": min(lats),
            "min_lng": min(lngs),
            "max_lat": max(lats),
            "max_lng": max(lngs),
        })
    return rows


def stage_insert_sql(row):
    """staging への1行。live より先に必ず staging を埋める。"""
    values = ", ".join(sql_literal(row[key]) for key in COLUMNS)
    return f"INSERT OR REPLACE INTO bike_infra_next ({', '.join(COLUMNS)}) VALUES ({values});"


SWAP_UPSERT_SQL = (
    "INSERT INTO bike_infra (" + ", ".join(COLUMNS) + ") "
    "SELECT " + ", ".join(COLUMNS) + " FROM bike_infra_next "
    "WHERE true ON CONFLICT(id) DO UPDATE SET "
    + ", ".join(f"{column}=excluded.{column}" for column in COLUMNS if column != "id") + ";"
)
# staging に無い id を消す。新しい行を入れた後にだけ流すので、失敗しても
# 「古い行が残る（＝多い）」方向に倒れ、表示が空になることはない。
SWAP_PRUNE_SQL = ("DELETE FROM bike_infra WHERE NOT EXISTS "
                  "(SELECT 1 FROM bike_infra_next WHERE bike_infra_next.id = bike_infra.id);")

VALIDATE_SQL = """-- 検証: すべて目視で確認してから 99_swap_*.sql を流す。
SELECT COUNT(*) AS staged_rows FROM bike_infra_next;
SELECT source, COUNT(*) AS rows FROM bike_infra_next GROUP BY source ORDER BY rows DESC;
SELECT kind, COUNT(*) AS rows FROM bike_infra_next GROUP BY kind ORDER BY rows DESC;
SELECT COUNT(*) AS outside_japan FROM bike_infra_next
  WHERE min_lat < 20 OR max_lat > 46 OR min_lng < 122 OR max_lng > 154;
SELECT COUNT(*) AS missing_bbox FROM bike_infra_next
  WHERE min_lat IS NULL OR min_lng IS NULL OR max_lat IS NULL OR max_lng IS NULL;
SELECT COUNT(*) AS duplicate_ids FROM
  (SELECT id FROM bike_infra_next GROUP BY id HAVING COUNT(*) > 1);
SELECT (SELECT COUNT(*) FROM bike_infra) AS live_rows,
       (SELECT COUNT(*) FROM bike_infra_next) AS staged_rows,
       (SELECT COUNT(*) FROM bike_infra WHERE NOT EXISTS
          (SELECT 1 FROM bike_infra_next WHERE bike_infra_next.id = bike_infra.id)) AS rows_to_prune;
"""


def split_statement_batches(statements, rows_per_file):
    """1文ずつが 90KB 未満になるよう切り、ファイルあたり rows_per_file 行にまとめる。"""
    batches, current, current_bytes = [], [], 0
    for statement in statements:
        size = len(statement.encode("utf-8")) + 1
        if size >= STATEMENT_BUDGET:
            raise SystemExit(f"1ステートメントが 100KB に近すぎます ({size} bytes): {statement[:80]}...")
        if current and (len(current) >= rows_per_file or current_bytes + size > STATEMENT_BUDGET):
            batches.append(current)
            current, current_bytes = [], 0
        current.append(statement)
        current_bytes += size
    if current:
        batches.append(current)
    return batches


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("inputs", nargs="+", help="参照レイヤー用 GeoJSON FeatureCollection")
    parser.add_argument("--out-dir", default=".wrangler/bike-infra-import")
    parser.add_argument("--rows-per-file", type=int, default=DEFAULT_ROWS_PER_FILE)
    parser.add_argument("--ttl-days", type=int, default=DEFAULT_TTL_DAYS)
    parser.add_argument("--observed-at", default=datetime.date.today().isoformat())
    args = parser.parse_args()
    if args.rows_per_file <= 0:
        raise SystemExit("--rows-per-file must be positive")
    if args.ttl_days <= 0:
        raise SystemExit("--ttl-days must be positive")

    stats = {"dropped_short": 0, "dropped_outside_japan": 0, "dropped_long_segment": 0,
             "max_segment_m": 0.0}
    rows = []
    seen = set()
    duplicates = set()
    for path in args.inputs:
        with open(path, encoding="utf-8") as handle:
            collection = json.load(handle)
        for feature in collection.get("features") or []:
            for row in rows_from_feature(feature, args.ttl_days, args.observed_at, stats):
                if row["id"] in seen:
                    duplicates.add(row["id"])
                seen.add(row["id"])
                rows.append(row)
    if duplicates:
        raise SystemExit(f"id が重複しています ({len(duplicates)}件): {sorted(duplicates)[:5]}")
    if not rows:
        raise SystemExit("投入できる行がありません（品質ゲートで全滅）")

    rows.sort(key=lambda row: row["id"])
    statements = [stage_insert_sql(row) for row in rows]
    batches = split_statement_batches(statements, args.rows_per_file)

    os.makedirs(args.out_dir, exist_ok=True)
    for stale in os.listdir(args.out_dir):
        if stale.endswith(".sql") or stale == "manifest.txt":
            os.unlink(os.path.join(args.out_dir, stale))

    def write(name, text):
        with open(os.path.join(args.out_dir, name), "w", encoding="utf-8") as handle:
            handle.write(text)

    write("00_stage_reset.sql",
          "-- 前回の残骸を消す（staging は scratch。live には触れない）。\n"
          "DELETE FROM bike_infra_next;\n")
    for index, batch in enumerate(batches, start=1):
        write(f"10_stage_{index:04d}.sql",
              f"-- staging rows {len(batch)} (batch {index}/{len(batches)}).\n"
              + "\n".join(batch) + "\n")
    write("98_validate.sql", VALIDATE_SQL)
    write("99_swap_1_upsert.sql",
          "-- live への反映（単一ステートメント。これが成功するまで既存行は消えない）。\n"
          + SWAP_UPSERT_SQL + "\n")
    write("99_swap_2_prune.sql",
          "-- 今回入れなかった id を消す。99_swap_1 の後に流す。\n"
          + SWAP_PRUNE_SQL + "\n")

    manifest = [
        "# bike_infra import files (generated, do not commit)",
        "",
        f"rows={len(rows)} files={len(batches)} max_segment_m={stats['max_segment_m']:.2f}",
        f"dropped: short={stats['dropped_short']} outside_japan={stats['dropped_outside_japan']} "
        f"long_segment={stats['dropped_long_segment']}",
        "",
        "apply order (from worker/):",
        "  1. 00_stage_reset.sql + 10_stage_*.sql   staging へ投入",
        "  2. 98_validate.sql                       件数/重複/国外/bbox を目視",
        "     中止条件: staged_rows=0 / outside_japan>0 / missing_bbox>0 / duplicate_ids>0",
        "     中止条件: live_rows の ±70% を外れる（抽出ミス）",
        "  3. 99_swap_1_upsert.sql                   live へ反映（単文・失敗しても旧行は残る）",
        "  4. 99_swap_2_prune.sql                    今回入れなかった id を削除",
        f"  dir={os.path.abspath(args.out_dir)}",
    ]
    write("manifest.txt", "\n".join(manifest) + "\n")
    print("\n".join(manifest))


if __name__ == "__main__":
    main()
