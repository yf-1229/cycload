#!/usr/bin/env python3
"""OSM PBF -> 自転車インフラ GeoJSON（開発専用・pyosmium）。

`tools/import-bike-infra-d1.py` の入力になる参照レイヤー GeoJSON を作る。
reports とは無関係で、D1 の bike_infra にしか入らない。

使い方（pyosmium が必要。tools/README.md 参照）:
  python3 tools/fetch-osm-bike.py --pbf japan.osm.pbf --out .wrangler/bike-infra/osm.geojson
  python3 tools/fetch-osm-bike.py --pbf tokyo.osm.pbf \
    --bbox 139.55,35.51,139.93,35.83 --out .wrangler/bike-infra/tokyo-osm.geojson

- 対象タグはクライアントの Overpass クエリと同じ:
  highway=cycleway / cycleway[*]=lane|track|opposite|share / bicycle_road=yes /
  highway=footway|path + bicycle=yes|designated。
- 形状は OSM のノード位置そのまま。簡略化しない。
- 200m を超える隣接ノード間は分割して落とす（地図上の長い直線コードを防ぐ
  品質ゲート）。ノード自体は削らないので、残る部分は簡略化されない。
- kind の分類は src/lib/cycleReference.js の classifyCycleway と同じ表。
  `tools/cycleway-kind-cases.json` を両言語のテストが共有する。

`--classify-json FILE` はパリティテスト用の単体モードで、osmium 不要。
"""
import argparse
import json
import sys

# src/lib/cycleReference.js の classifyCycleway と同じ順序・同じ語で判定する。
# 片方だけ直る事故を防ぐため、この表は tools/cycleway-kind-cases.json を
# JS テスト（src/lib/cyclewayParity.test.js）と共有して固定する。
CYCLEWAY_TAG_KEYS = ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both")
CYCLEWAY_VALUES = ("lane", "track", "opposite", "share")
MAX_SEGMENT_M = 200
JAPAN_BBOX = (122.0, 20.0, 154.0, 46.0)


def classify_cycleway(tags):
    """OSM タグ -> kind。docs/bike-infra.md と API の kind はこの語彙。"""
    values = " ".join(str(tags.get(key) or "") for key in CYCLEWAY_TAG_KEYS).strip()
    if tags.get("route") == "bicycle":
        return "route"
    if tags.get("highway") == "cycleway":
        return "dedicated"
    if "track" in values:
        return "track"
    # JS 側は /(^|[\s|])lane([\s|]|$)/。前後が区切りでない "shared_lane" は
    # lane ではなく shared になる（この差がパリティテストの対象）。
    if any(word == "lane" for word in values.replace("|", " ").split()):
        return "lane"
    if "share" in values or "opposite" in values:
        return "shared"
    if tags.get("bicycle_road") == "yes":
        return "bicycle_road"
    if tags.get("highway") in ("path", "footway") and tags.get("bicycle") in ("designated", "yes"):
        return "shared_path"
    return "other"


def is_bike_way(tags):
    """抽出対象か。Overpass クエリの way 条件と同じ（リレーションは対象外）。"""
    if tags.get("highway") == "cycleway":
        return True
    for key in CYCLEWAY_TAG_KEYS:
        value = tags.get(key) or ""
        if any(word in value for word in CYCLEWAY_VALUES):
            return True
    if tags.get("bicycle_road") == "yes":
        return True
    if tags.get("highway") in ("path", "footway") and tags.get("bicycle") in ("designated", "yes"):
        return True
    return False


def dist_m(a, b):
    import math
    r = math.pi / 180
    x = (b[0] - a[0]) * r * math.cos((a[1] + b[1]) * r / 2)
    y = (b[1] - a[1]) * r
    return math.sqrt(x * x + y * y) * 6371000


def split_on_long_segments(coords, max_m):
    """200m 超の区間で切る。座標は間引かない。"""
    if len(coords) < 2:
        return []
    parts, current = [], [coords[0]]
    for prev, cur in zip(coords, coords[1:]):
        if dist_m(prev, cur) > max_m:
            if len(current) >= 2:
                parts.append(current)
            current = [cur]
        else:
            current.append(cur)
    if len(current) >= 2:
        parts.append(current)
    return parts


def intersects_bbox(coords, bbox):
    lngs = [point[0] for point in coords]
    lats = [point[1] for point in coords]
    return not (max(lngs) < bbox[0] or min(lngs) > bbox[2]
                or max(lats) < bbox[1] or min(lats) > bbox[3])


def feature_for(way_id, part_index, part_count, tags, coords, observed_at):
    kind = classify_cycleway(tags)
    name = tags.get("name")
    feature_id = f"osm-way/{way_id}" if part_count == 1 else f"osm-way/{way_id}/{part_index + 1}"
    return {
        "type": "Feature",
        "properties": {
            "id": feature_id,
            "kind": kind,
            "name": name if isinstance(name, str) and name else None,
            "source": "OpenStreetMap",
            "observed_at": observed_at,
        },
        "geometry": {"type": "LineString", "coordinates": [list(point) for point in coords]},
    }


def read_observed_at(pbf_path, override):
    if override:
        return override
    try:
        import osmium
        with osmium.io.Reader(pbf_path) as reader:
            header = reader.header()
            stamp = header.get("osmosis_replication_timestamp") or header.get("timestamp")
        if stamp:
            return str(stamp)[:10]
    except Exception:
        pass
    import datetime
    return datetime.date.today().isoformat()


def run_extract(args):
    try:
        import osmium
    except ImportError:
        raise SystemExit("pyosmium が必要です: python3 -m venv .venv && .venv/bin/pip install osmium (tools/README.md)")

    bbox = tuple(float(value) for value in args.bbox.split(",")) if args.bbox else JAPAN_BBOX
    if len(bbox) != 4 or bbox[0] >= bbox[2] or bbox[1] >= bbox[3]:
        raise SystemExit("--bbox は min_lon,min_lat,max_lon,max_lat の順で指定してください")
    observed_at = read_observed_at(args.pbf, args.observed_at)
    stats = {"features": 0, "ways_matched": 0, "ways_outside_bbox": 0,
             "ways_fragmented": 0, "segments_dropped_over_max": 0,
             "by_kind": {}, "max_segment_m": 0.0, "bbox": list(bbox),
             "observed_at": observed_at}

    class Collector(osmium.SimpleHandler):
        def __init__(self, handle):
            super().__init__()
            self.handle = handle
            self.first = True

        def way(self, way):
            tags = {tag.k: tag.v for tag in way.tags}
            if not is_bike_way(tags):
                return
            stats["ways_matched"] += 1
            coords = []
            for node in way.nodes:
                if not node.location.valid():
                    continue
                coords.append((round(node.location.lon, 6), round(node.location.lat, 6)))
            if len(coords) < 2:
                return
            if not intersects_bbox(coords, bbox):
                stats["ways_outside_bbox"] += 1
                return
            parts = split_on_long_segments(coords, args.max_segment_m)
            stats["segments_dropped_over_max"] += sum(
                1 for prev, cur in zip(coords, coords[1:]) if dist_m(prev, cur) > args.max_segment_m)
            if not parts:
                return
            if len(parts) > 1:
                stats["ways_fragmented"] += 1
            kind = classify_cycleway(tags)
            for index, part in enumerate(parts):
                feature = feature_for(way.id, index, len(parts), tags, part, observed_at)
                record = json.dumps(feature, ensure_ascii=False, separators=(",", ":"))
                self.handle.write(("" if self.first else ",") + record)
                self.first = False
                stats["features"] += 1
                stats["by_kind"][kind] = stats["by_kind"].get(kind, 0) + 1
                for prev, cur in zip(part, part[1:]):
                    stats["max_segment_m"] = max(stats["max_segment_m"], dist_m(prev, cur))

    with open(args.out, "w", encoding="utf-8") as handle:
        handle.write('{"type":"FeatureCollection","features":[')
        Collector(handle).apply_file(args.pbf, locations=True)
        handle.write("]}\n")

    stats_path = args.stats_out or (args.out + ".stats.json")
    with open(stats_path, "w", encoding="utf-8") as handle:
        json.dump(stats, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


def run_classify_fixture(path):
    with open(path, encoding="utf-8") as handle:
        cases = json.load(handle)
    print(json.dumps([classify_cycleway(case.get("tags") or {}) for case in cases], ensure_ascii=False))
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pbf", help="入力 .osm.pbf（Geofabrik japan-latest など）")
    parser.add_argument("--out", default=".wrangler/bike-infra/osm-bike.geojson")
    parser.add_argument("--stats-out", default=None)
    parser.add_argument("--bbox", default=None,
                        help="min_lon,min_lat,max_lon,max_lat。省略時は日本全域 122,20,154,46")
    parser.add_argument("--observed-at", default=None, help="省略時は PBF ヘッダの日付")
    parser.add_argument("--max-segment-m", type=float, default=MAX_SEGMENT_M)
    parser.add_argument("--classify-json", default=None,
                        help="タグ例 JSON を分類して kind を出力（パリティテスト用・osmium不要）")
    args = parser.parse_args()
    if args.classify_json:
        return run_classify_fixture(args.classify_json)
    if not args.pbf:
        parser.error("--pbf か --classify-json が必要です")
    if args.max_segment_m <= 0:
        parser.error("--max-segment-m は正の値にしてください")
    return run_extract(args)


if __name__ == "__main__":
    sys.exit(main())
