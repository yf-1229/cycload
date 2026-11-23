#!/usr/bin/env python3
"""GeoJSON -> bike_infra の地域分割 SQL（D1 投入用・純stdlib）。

読み込むのは参照レイヤー用の GeoJSON（`tools/import-tokyo-bike.py` の出力や
OSM から書き出した同じ形式）。reports とは無関係で、投入先は bike_infra のみ。

- 0.25度（約28km）タイル単位に SQL ファイルを分ける。全国一括はしない。
- id は source/name/座標から決まる安定ハッシュなので、再実行しても重複しない
  （ON CONFLICT DO UPDATE）。TTL を延ばす再投入にもそのまま使える。
- 1km 超の飛びは分割する。クライアントの参照ローダーが長い区間の線を落とすため。
- 出力はコミットしない（既定は .wrangler/ 配下。--out-dir で /tmp 等も可）。

使い方:
  python3 tools/import-bike-infra-d1.py public/data/bike-extra.geojson \
    --out-dir .wrangler/bike-infra-import
  cd worker
  for f in ../.wrangler/bike-infra-import/*.sql; do
    wrangler d1 execute cycload-db --remote --file "$f"
  done
"""
import argparse
import datetime
import hashlib
import json
import math
import os

MAX_GAP_M = 1000
DEFAULT_TILE_DEG = 0.25
DEFAULT_TTL_DAYS = 90


def dist_m(a, b):
    r = math.pi / 180
    x = (b[0] - a[0]) * r * math.cos((a[1] + b[1]) * r / 2)
    y = (b[1] - a[1]) * r
    return math.sqrt(x * x + y * y) * 6371000


def split_on_gaps(coords):
    if len(coords) < 2:
        return []
    parts, current = [], [coords[0]]
    for prev, cur in zip(coords, coords[1:]):
        if dist_m(prev, cur) > MAX_GAP_M:
            if len(current) >= 2:
                parts.append(current)
            current = [cur]
        else:
            current.append(cur)
    if len(current) >= 2:
        parts.append(current)
    return parts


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


def rows_from_feature(feature, ttl_days, fallback_observed_at):
    props = feature.get("properties") or {}
    kind = props.get("kind") if isinstance(props.get("kind"), str) and props.get("kind") else "other"
    name = props.get("name") if isinstance(props.get("name"), str) else None
    source = props.get("source") if isinstance(props.get("source"), str) and props.get("source") else "OpenStreetMap"
    observed_at = props.get("observed_at") if isinstance(props.get("observed_at"), str) and props.get("observed_at") else fallback_observed_at
    expires_at = (datetime.datetime.now(datetime.timezone.utc)
                  + datetime.timedelta(days=ttl_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = []
    for line in feature_lines(feature):
        for part in split_on_gaps(clean_coords(line)):
            bbox = [min(p[0] for p in part), min(p[1] for p in part),
                    max(p[0] for p in part), max(p[1] for p in part)]
            geometry = {"type": "LineString", "coordinates": [list(p) for p in part], "bbox": bbox}
            rows.append({
                "id": stable_id(source, name, part),
                "kind": kind,
                "name": name,
                "geometry": json.dumps(geometry, ensure_ascii=False, separators=(",", ":")),
                "source": source,
                "observed_at": observed_at,
                "expires_at": expires_at,
            })
    return rows


def insert_sql(row):
    return (
        "INSERT INTO bike_infra (id, kind, name, geometry, source, observed_at, expires_at) VALUES ("
        + ", ".join(sql_literal(row[key]) if row[key] is not None else "NULL"
                   for key in ("id", "kind", "name", "geometry", "source", "observed_at", "expires_at"))
        + ") ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, name=excluded.name,"
          " geometry=excluded.geometry, source=excluded.source,"
          " observed_at=excluded.observed_at, expires_at=excluded.expires_at;"
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("inputs", nargs="+", help="参照レイヤー用 GeoJSON FeatureCollection")
    parser.add_argument("--out-dir", default=".wrangler/bike-infra-import")
    parser.add_argument("--tile-deg", type=float, default=DEFAULT_TILE_DEG)
    parser.add_argument("--ttl-days", type=int, default=DEFAULT_TTL_DAYS)
    parser.add_argument("--observed-at", default=datetime.date.today().isoformat())
    args = parser.parse_args()
    if args.tile_deg <= 0:
        raise SystemExit("--tile-deg must be positive")
    if args.ttl_days <= 0:
        raise SystemExit("--ttl-days must be positive")

    tiles = {}
    skipped = 0
    for path in args.inputs:
        with open(path, encoding="utf-8") as handle:
            collection = json.load(handle)
        for feature in collection.get("features") or []:
            rows = rows_from_feature(feature, args.ttl_days, args.observed_at)
            if not rows:
                skipped += 1
                continue
            for row in rows:
                lat = float(json.loads(row["geometry"])["bbox"][1])
                lng = float(json.loads(row["geometry"])["bbox"][0])
                key = (math.floor(lat / args.tile_deg) * args.tile_deg,
                       math.floor(lng / args.tile_deg) * args.tile_deg)
                tiles.setdefault(key, []).append(row)

    os.makedirs(args.out_dir, exist_ok=True)
    manifest = ["# bike_infra import files (generated, do not commit)", ""]
    total = 0
    for (lat, lng), rows in sorted(tiles.items()):
        rows.sort(key=lambda row: row["id"])
        name = f"bike_infra_{lat:.2f}_{lng:.2f}.sql"
        path = os.path.join(args.out_dir, name)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(f"-- bike_infra rows for tile {lat:.2f},{lng:.2f}; idempotent (upsert by id).\n")
            for row in rows:
                handle.write(insert_sql(row) + "\n")
        total += len(rows)
        manifest.append(f"{name}  rows={len(rows)}")
    manifest.append("")
    manifest.append(f"total rows={total} tiles={len(tiles)} skipped_features={skipped}")
    manifest.append("apply (from worker/): for f in " + os.path.abspath(args.out_dir)
                    + "/*.sql; do wrangler d1 execute cycload-db --remote --file \"$f\"; done")
    with open(os.path.join(args.out_dir, "manifest.txt"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(manifest) + "\n")
    print("\n".join(manifest))


if __name__ == "__main__":
    main()
