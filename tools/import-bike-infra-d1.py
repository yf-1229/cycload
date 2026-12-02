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

  # 自動化（.github/workflows/bike-infra-refresh.yml）用の検証:
  python3 tools/import-bike-infra-d1.py --print-gate-sql   # 1文の SELECT
  python3 tools/import-bike-infra-d1.py --check-staging gate.json [--final]
  #   wrangler d1 execute --json の出力を読み、NG なら終了コード 1。
  #   --final は prune 済み（rows_to_prune=0 / live_rows==staged_rows）を要求する。
"""
import argparse
import datetime
import hashlib
import json
import math
import os
import sys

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

# 検証は **1文** で書く。wrangler 4 の `d1 execute --file` は（1文でも複数文でも）
# 一括アップロード経路を通り、`{"Total queries executed", "Rows written", ...}` の
# 集計しか返さない。SELECT の値は `--command` でしか取れないので、自動化のゲートも
# 手元の確認も同じ 1文を `--command` で流す。
GATE_SQL = """SELECT
  (SELECT COUNT(*) FROM bike_infra_next) AS staged_rows,
  (SELECT COUNT(*) FROM bike_infra) AS live_rows,
  (SELECT COUNT(*) FROM bike_infra WHERE NOT EXISTS
     (SELECT 1 FROM bike_infra_next WHERE bike_infra_next.id = bike_infra.id)) AS rows_to_prune,
  (SELECT COUNT(*) FROM bike_infra_next WHERE source = 'OpenStreetMap') AS osm_rows,
  (SELECT COUNT(*) FROM bike_infra_next WHERE source <> 'OpenStreetMap') AS static_rows,
  (SELECT COUNT(*) FROM bike_infra_next WHERE min_lat IS NULL OR min_lng IS NULL
     OR max_lat IS NULL OR max_lng IS NULL) AS missing_bbox,
  (SELECT COUNT(*) FROM bike_infra_next WHERE min_lat < 20 OR max_lat > 46
     OR min_lng < 122 OR max_lng > 154) AS outside_japan,
  (SELECT COUNT(*) FROM (SELECT id FROM bike_infra_next GROUP BY id HAVING COUNT(*) > 1))
     AS duplicate_ids"""

# 98_validate.sql にはコメントを置かない。wrangler は `--command` の値が `--` で
# 始まるとオプションとして解釈するため、ファイル先頭が SELECT である必要がある。
VALIDATE_SQL = GATE_SQL + ";\n"

# live 行数の ±70% を超える変動は抽出ミスとみなして中止する（docs/bike-infra.md）。
MAX_ROW_DRIFT = 0.7


def gate_problems(summary, final=False, expect_rows=None):
    """GATE_SQL の1行 -> 中止すべき理由のリスト。空なら通過。"""
    problems = []
    staged = summary.get("staged_rows") or 0
    live = summary.get("live_rows") or 0
    if staged <= 0:
        problems.append("staged_rows=0（staging が空。抽出か投入が失敗している）")
    if expect_rows is not None and staged != expect_rows:
        problems.append(f"staged_rows={staged} != 生成時の rows={expect_rows}（投入が途中で欠けた）")
    for key in ("outside_japan", "missing_bbox", "duplicate_ids"):
        if summary.get(key):
            problems.append(f"{key}={summary[key]}")
    if live and abs(staged - live) > live * MAX_ROW_DRIFT:
        problems.append(f"staged_rows={staged} が live_rows={live} の ±70% を外れる")
    if final:
        if summary.get("rows_to_prune"):
            problems.append(f"rows_to_prune={summary['rows_to_prune']}（prune が未実行または失敗）")
        if live != staged:
            problems.append(f"live_rows={live} != staged_rows={staged}（反映が不完全）")
    return problems


def read_wrangler_rows(path):
    """`wrangler d1 execute --command ... --json` の出力から結果行を1つにまとめる。"""
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    # --json でも進捗行が stdout に混ざることがある。最初の JSON 開始位置から読む。
    starts = [index for index in (text.find("["), text.find("{")) if index >= 0]
    if not starts:
        raise SystemExit(f"JSON が見つかりません: {path}")
    try:
        payload = json.loads(text[min(starts):])
    except json.JSONDecodeError:
        snippet = text.strip().splitlines()[:3]
        raise SystemExit("wrangler の出力を JSON として読めません（--json を付けたか確認）: "
                         + " / ".join(snippet))
    entries = payload if isinstance(payload, list) else [payload]
    merged = {}
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if entry.get("success") is False:
            raise SystemExit(f"wrangler が失敗を返しました: {entry.get('error')}")
        for row in entry.get("results") or []:
            if isinstance(row, dict):
                merged.update(row)
    if not merged:
        raise SystemExit(f"結果行がありません: {path}")
    return merged


def print_gate_result(summary, problems):
    keys = ("staged_rows", "live_rows", "rows_to_prune", "osm_rows", "static_rows",
            "missing_bbox", "outside_japan", "duplicate_ids")
    print(" ".join(f"{key}={summary.get(key)}" for key in keys))
    if problems:
        for problem in problems:
            print(f"NG: {problem}", file=sys.stderr)
        return 1
    print("OK: staging は反映可能", file=sys.stderr)
    return 0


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
    parser.add_argument("inputs", nargs="*", help="参照レイヤー用 GeoJSON FeatureCollection")
    parser.add_argument("--out-dir", default=".wrangler/bike-infra-import")
    parser.add_argument("--rows-per-file", type=int, default=DEFAULT_ROWS_PER_FILE)
    parser.add_argument("--ttl-days", type=int, default=DEFAULT_TTL_DAYS)
    parser.add_argument("--observed-at", default=datetime.date.today().isoformat())
    parser.add_argument("--print-gate-sql", action="store_true",
                        help="検証 SELECT を1文で出力する（workflow が --command に渡す）")
    parser.add_argument("--check-staging", metavar="WRANGLER_JSON",
                        help="wrangler d1 execute --json の出力を検証し、NG なら終了コード1")
    parser.add_argument("--final", action="store_true",
                        help="--check-staging 用: 反映後（prune 済み・live==staging）を要求する")
    parser.add_argument("--summary-out", help="--check-staging 用: 件数を JSON で書き出す")
    parser.add_argument("--expect-rows", type=int,
                        help="--check-staging 用: 生成時の manifest の rows。staged_rows と一致させる")
    args = parser.parse_args()

    if args.print_gate_sql:
        print(GATE_SQL + ";")
        return
    if args.check_staging:
        summary = read_wrangler_rows(args.check_staging)
        problems = gate_problems(summary, final=args.final, expect_rows=args.expect_rows)
        if args.summary_out:
            with open(args.summary_out, "w", encoding="utf-8") as handle:
                json.dump(summary, handle, ensure_ascii=False, sort_keys=True)
                handle.write("\n")
        raise SystemExit(print_gate_result(summary, problems))
    if not args.inputs:
        parser.error("GeoJSON を指定するか --check-staging を使ってください")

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
        "  2. 98_validate.sql（1文）                --command で流し件数を確認",
        "     合否: python3 tools/import-bike-infra-d1.py --check-staging <wrangler.json>",
        "     中止条件: staged_rows=0 / outside_japan>0 / missing_bbox>0 / duplicate_ids>0",
        "     中止条件: live_rows の ±70% を外れる（抽出ミス）",
        "  3. 99_swap_1_upsert.sql                   live へ反映（単文・失敗しても旧行は残る）",
        "  4. 99_swap_2_prune.sql                    今回入れなかった id を削除",
        "     反映後: --check-staging <wrangler.json> --final（rows_to_prune=0 / live==staging）",
        f"  dir={os.path.abspath(args.out_dir)}",
    ]
    write("manifest.txt", "\n".join(manifest) + "\n")
    print("\n".join(manifest))


if __name__ == "__main__":
    main()
