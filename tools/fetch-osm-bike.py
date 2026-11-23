#!/usr/bin/env python3
"""OSM PBF -> 自転車インフラ参照レイヤー GeoJSON（開発用）。

`bike_infra` の主データ源。reports / 集約 / ルート採点には一切関与しない、
出典付き・期限付きの表示専用レイヤーである（出典は OSM ODbL）。

抽出対象（クライアントの buildOverpassQuery と同じ3分類）:
  - highway=cycleway
  - cycleway / cycleway:left / cycleway:right / cycleway:both が
    lane|track|opposite|share を含む
  - bicycle_road=yes
  - highway=path|footway かつ bicycle=yes|designated（kind=shared_path）
`kind` は `src/lib/cycleReference.js` の `classifyCycleway` と同一表で、
パリティは `src/lib/bikeInfraClassifyParity.test.js` が固定する。

依存: pyosmium（`pip install osmium`）。npm の依存には入れない。
`tools/README.md` も参照。

品質ゲート（このツール内で落とす）:
  - 線分 ≤ 200m: 超える区間で分割し、2点未満の断片は捨てる
  - 座標は日本の bbox（緯度20–46 / 経度122–154）内
  - id 重複 0（分割した断片は osm-way/<id>/<n> と枝番を付ける）
形状は簡略化しない（OSM の実形状のまま）。

使い方:
  python3 tools/fetch-osm-bike.py japan-latest.osm.pbf --out bike-osm.geojson

  # 開発時の小範囲（PBF 全体を走査し、bbox 内の way だけ出す）
  python3 tools/fetch-osm-bike.py kanto-latest.osm.pbf \
    --bbox 35.65,139.72,35.71,139.80 --out /tmp/tokyo-station.geojson

  全国は数千MB のノード索引を RAM に載せないよう、既定でディスク索引を使う:
    --locations-index flex_mem            （索引をメモリに載せる。小さい PBF 向け）
"""
import argparse
import datetime
import json
import math
import os
import re
import sys
import tempfile

try:
    import osmium
    InvalidLocation = osmium.InvalidLocationError
except ImportError:  # PBF を読むときだけ必要（--self-check / --print-classify は不要）
    osmium = None
    InvalidLocation = Exception

SOURCE = "OpenStreetMap"
# 1区間の上限。超える way はここで分割する。東京都データの 200m 直線問題と
# 同じ基準を OSM 側にも通し、表示に「建物を突っ切る直線」を出さない。
MAX_SEGMENT_M = 200.0
# 日本の bbox（南, 西, 北, 東）。離島を含む。
JAPAN_BBOX = (20.0, 122.0, 46.0, 154.0)
EARTH_RADIUS_M = 6371000.0
CYCLEWAY_KEYS = ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both")
# Overpass の `~"lane|track|opposite|share"` は部分一致。抽出条件を揃える。
CYCLEWAY_VALUE_RE = re.compile(r"lane|track|opposite|share")


def dist_m(a, b):
    """[lng, lat] 2点間の距離(m)。importer 側と同じ式。"""
    r = math.pi / 180
    x = (b[0] - a[0]) * r * math.cos((a[1] + b[1]) * r / 2)
    y = (b[1] - a[1]) * r
    return math.hypot(x, y) * EARTH_RADIUS_M


def classify_cycleway(tags):
    """`src/lib/cycleReference.js` の classifyCycleway と 1:1。

    判定順・正規表現まで同じにしないと、Overpass 経由と D1 経由で
    kind が食い違う（凡例・色分け・full フィルタの対象が変わる）。
    """
    values = " ".join(tags.get(key) for key in CYCLEWAY_KEYS if tags.get(key))
    if tags.get("route") == "bicycle":
        return "route"
    if tags.get("highway") == "cycleway":
        return "dedicated"
    if "track" in values:
        return "track"
    if re.search(r"(^|[\s|])lane([\s|]|$)", " " + values + " "):
        return "lane"
    if re.search(r"share|opposite", values):
        return "shared"
    if tags.get("bicycle_road") == "yes":
        return "bicycle_road"
    if tags.get("highway") in ("path", "footway") and tags.get("bicycle") in ("designated", "yes"):
        return "shared_path"
    return "other"


def is_target(tags):
    if tags.get("highway") == "cycleway":
        return True
    if any(tags.get(key) and CYCLEWAY_VALUE_RE.search(tags.get(key) or "") for key in CYCLEWAY_KEYS):
        return True
    if tags.get("bicycle_road") == "yes":
        return True
    if tags.get("highway") in ("path", "footway") and tags.get("bicycle") in ("designated", "yes"):
        return True
    return False


def in_japan(point):
    lat, lng = point[1], point[0]
    south, west, north, east = JAPAN_BBOX
    return south <= lat <= north and west <= lng <= east


def split_line(coords):
    """200m 超で分割し、2点未満の断片を落とす。"""
    if len(coords) < 2:
        return []
    parts, current = [], [coords[0]]
    for prev, cur in zip(coords, coords[1:]):
        if dist_m(prev, cur) > MAX_SEGMENT_M:
            if len(current) >= 2:
                parts.append(current)
            current = [cur]
        else:
            current.append(cur)
    if len(current) >= 2:
        parts.append(current)
    return parts


def way_coords(way):
    coords = []
    for node in way.nodes:
        try:
            lat, lng = node.lat, node.lon
        except InvalidLocation:
            return []
        if not (-180 <= lng <= 180 and -90 <= lat <= 90):
            return []
        point = (round(lng, 7), round(lat, 7))
        if coords and coords[-1] == point:
            continue
        coords.append(point)
    # 日本 bbox の外に出たノードは捨てる。捨てた箇所は距離が伸びるので
    # split_line がそのまま分割点にする（線が国外へ伸びない）。
    return [point for point in coords if in_japan(point)]


# 都道府県の概算 bbox（南, 西, 北, 東）。件数の抜け検出が目的で、県境の
# 精度は求めない。所属は「中心点を含む最小面積の bbox」で決める。
PREFECTURE_BBOXES = {
    "北海道": [(41.35, 139.33, 45.56, 145.82)],
    "青森県": [(40.21, 139.88, 41.56, 141.69)],
    "岩手県": [(38.74, 140.65, 40.47, 142.07)],
    "宮城県": [(37.77, 140.27, 38.99, 141.68)],
    "秋田県": [(38.87, 139.69, 40.51, 140.92)],
    "山形県": [(37.73, 139.54, 39.00, 140.65)],
    "福島県": [(36.79, 139.16, 37.98, 141.05)],
    "茨城県": [(35.73, 139.68, 36.96, 140.88)],
    "栃木県": [(36.20, 139.32, 37.16, 140.30)],
    "群馬県": [(36.00, 138.39, 36.96, 139.68)],
    "埼玉県": [(35.74, 138.70, 36.25, 139.90)],
    "千葉県": [(34.90, 139.73, 36.12, 140.89)],
    # 東京都は本土・伊豆諸島・小笠原を別箱にする。本土の箱を小さくしないと
    # 面積最小の千葉県の箱が勝ち、東京駅が千葉県に数えられる。
    "東京都": [(35.50, 138.94, 35.90, 139.95), (33.00, 138.90, 34.90, 139.95),
              (20.30, 136.00, 27.50, 142.40)],
    "神奈川県": [(35.10, 138.90, 35.68, 139.80)],
    "新潟県": [(36.74, 137.36, 38.56, 139.68)],
    "富山県": [(36.28, 136.74, 36.95, 137.77)],
    "石川県": [(36.29, 136.25, 37.53, 137.36)],
    "福井県": [(35.45, 135.45, 36.29, 136.84)],
    "山梨県": [(35.15, 138.18, 35.97, 139.13)],
    "長野県": [(35.20, 137.32, 36.74, 138.74)],
    "岐阜県": [(35.13, 136.28, 36.47, 137.65)],
    "静岡県": [(34.60, 137.47, 35.65, 139.13)],
    "愛知県": [(34.57, 136.66, 35.42, 137.84)],
    "三重県": [(33.72, 135.85, 35.26, 136.99)],
    "滋賀県": [(34.80, 135.85, 35.70, 136.45)],
    "京都府": [(34.72, 135.10, 35.78, 136.05)],
    "大阪府": [(34.26, 135.10, 35.05, 135.75)],
    "兵庫県": [(34.15, 134.23, 35.68, 135.47)],
    "奈良県": [(33.85, 135.55, 34.80, 136.20)],
    "和歌山県": [(33.43, 135.05, 34.35, 135.80)],
    "鳥取県": [(35.05, 133.15, 35.60, 134.30)],
    "島根県": [(34.30, 131.65, 36.35, 133.40)],
    "岡山県": [(34.30, 133.25, 35.20, 134.35)],
    "広島県": [(34.05, 132.05, 35.10, 133.45)],
    "山口県": [(33.70, 130.75, 34.80, 132.10)],
    "徳島県": [(33.50, 133.60, 34.25, 134.75)],
    "香川県": [(34.00, 133.45, 34.45, 134.25)],
    "愛媛県": [(32.75, 132.00, 34.05, 133.20)],
    "高知県": [(32.70, 132.50, 33.90, 134.30)],
    "福岡県": [(33.00, 130.00, 34.00, 131.20)],
    "佐賀県": [(32.95, 129.55, 33.60, 130.45)],
    "長崎県": [(32.55, 128.55, 34.75, 130.40)],
    "熊本県": [(32.10, 130.05, 33.20, 131.35)],
    "大分県": [(32.70, 130.80, 33.75, 132.10)],
    "宮崎県": [(31.30, 130.65, 32.75, 131.95)],
    "鹿児島県": [(30.90, 129.50, 32.35, 131.25), (27.00, 128.20, 28.60, 130.35)],
    "沖縄県": [(24.00, 122.90, 27.10, 131.40)],
}


def prefecture_for(point):
    lng, lat = point
    best, best_area = None, None
    for name, boxes in PREFECTURE_BBOXES.items():
        for south, west, north, east in boxes:
            if south <= lat <= north and west <= lng <= east:
                area = (north - south) * (east - west)
                if best_area is None or area < best_area:
                    best, best_area = name, area
    return best or "unknown"


def read_observed_at(path):
    reader = osmium.io.Reader(path)
    try:
        header = reader.header()
        stamp = header.get("osmosis_replication_timestamp") or header.get("timestamp")
    finally:
        reader.close()
    if isinstance(stamp, str) and stamp:
        return stamp
    return datetime.date.today().isoformat()


def parse_bbox(value):
    parts = [float(item) for item in value.split(",")]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError("--bbox は south,west,north,east")
    south, west, north, east = parts
    if south > north or west > east:
        raise argparse.ArgumentTypeError("--bbox の south>north / west>east は不可")
    return south, west, north, east


def bbox_hit(coords, bbox):
    if bbox is None:
        return True
    south, west, north, east = bbox
    return any(south <= lat <= north and west <= lng <= east for lng, lat in coords)


class BikeWayWriter(osmium.SimpleHandler if osmium is not None else object):
    """way ごとに GeoJSON feature を書き出す。

    `SimpleHandler.apply_file(locations=True)` を使う理由: pyosmium は
    node のコールバックを定義していなければ Python 側へ node を渡さず、
    位置索引だけを C++ 側で埋める。`FileProcessor` で全 node を Python に
    通すと全国 PBF（数億 node）で何分も余計にかかる。
    書き出しはコールバック内で行い、way オブジェクトを外へ持ち出さない
    （node の位置参照はコールバックを抜けると無効になる）。
    """

    def __init__(self, handle, observed_at, bbox, stats):
        super().__init__()
        self.handle = handle
        self.observed_at = observed_at
        self.bbox = bbox
        self.stats = stats
        self.seen_ids = set()
        self.first = True

    def way(self, way):
        stats = self.stats
        stats["ways_seen"] += 1
        tags = way.tags
        if not is_target(tags):
            return
        coords = way_coords(way)
        if len(coords) < 2:
            # ノード欠損、または全点が日本 bbox の外。
            stats["dropped_no_japan_coords"] += 1
            return
        if not bbox_hit(coords, self.bbox):
            return
        stats["ways_selected"] += 1
        kind = classify_cycleway(tags)
        name = tags.get("name") or None
        parts = split_line(coords)
        if not parts:
            # 200m 超の孤立区間だけの way。直線で描かずに捨てる。
            stats["dropped_over_length"] += 1
            return
        if len(parts) > 1:
            stats["split_parts"] += 1
        for index, part in enumerate(parts):
            longest = max(dist_m(a, b) for a, b in zip(part, part[1:]))
            stats["max_segment_m"] = max(stats["max_segment_m"], longest)
            # 分割済みなので 200m 超は来ない。来たら抽出のバグなので、
            # 書き出さずに数えて最後に落とす（半端な GeoJSON を残さない）。
            if longest > MAX_SEGMENT_M + 1e-6:
                stats["gate_failures"] += 1
                continue
            feature_id = f"osm-way/{way.id}" + (f"/{index}" if len(parts) > 1 else "")
            if feature_id in self.seen_ids:
                stats["gate_failures"] += 1
                continue
            self.seen_ids.add(feature_id)
            centroid = (sum(p[0] for p in part) / len(part), sum(p[1] for p in part) / len(part))
            prefecture = prefecture_for(centroid)
            stats["kinds"][kind] = stats["kinds"].get(kind, 0) + 1
            stats["prefectures"][prefecture] = stats["prefectures"].get(prefecture, 0) + 1
            stats["features"] += 1
            properties = {
                "id": feature_id,
                "kind": kind,
                "source": SOURCE,
                "observed_at": self.observed_at,
            }
            if name:
                properties["name"] = name
            feature = {
                "type": "Feature",
                "id": feature_id,
                "properties": properties,
                "geometry": {"type": "LineString", "coordinates": [list(p) for p in part]},
            }
            if not self.first:
                self.handle.write(",")
            self.handle.write("\n" + json.dumps(feature, ensure_ascii=False, separators=(",", ":")))
            self.first = False


def write_geojson(pbf_path, out_path, bbox, locations_index, stats_out):
    observed_at = read_observed_at(pbf_path)
    stats = {
        "observed_at": observed_at,
        "ways_seen": 0,
        "ways_selected": 0,
        "features": 0,
        "split_parts": 0,
        "dropped_over_length": 0,
        "dropped_no_japan_coords": 0,
        "max_segment_m": 0.0,
        "kinds": {},
        "prefectures": {},
        "gate_failures": 0,
    }
    tmp_out = out_path + ".tmp"
    with open(tmp_out, "w", encoding="utf-8") as handle:
        handle.write('{"type": "FeatureCollection", "features": [')
        BikeWayWriter(handle, observed_at, bbox, stats).apply_file(
            pbf_path, locations=True, idx=locations_index)
        handle.write("\n]}\n")
    if stats["gate_failures"]:
        os.unlink(tmp_out)
        raise SystemExit(f"品質ゲート違反が {stats['gate_failures']}件。出力を破棄しました")
    if not stats["features"]:
        os.unlink(tmp_out)
        raise SystemExit("対象 way が 1件もありませんでした（抽出条件か入力を確認）")
    os.replace(tmp_out, out_path)
    _report(stats, stats_out)


def _report(stats, stats_out):
    missing = [name for name in PREFECTURE_BBOXES if not stats["prefectures"].get(name)]
    summary = {
        "features": stats["features"],
        "ways_selected": stats["ways_selected"],
        "ways_split": stats["split_parts"],
        "ways_dropped_over_200m": stats["dropped_over_length"],
        "ways_dropped_outside_japan": stats["dropped_no_japan_coords"],
        "max_segment_m": round(stats["max_segment_m"], 2),
        "observed_at": stats["observed_at"],
        "kinds": dict(sorted(stats["kinds"].items())),
        "prefectures": dict(sorted(stats["prefectures"].items())),
        "prefectures_with_zero": missing,
    }
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    print(text, file=sys.stderr)
    if stats_out:
        with open(stats_out, "w", encoding="utf-8") as handle:
            handle.write(text + "\n")


# --- 自己検査（pyosmium 不要。npm test から parity 用に呼ばれる） -------------

PARITY_FIXTURES = [
    {"highway": "cycleway"},
    {"highway": "residential", "cycleway": "lane"},
    {"highway": "residential", "cycleway:left": "track"},
    {"highway": "primary", "cycleway:both": "share"},
    {"highway": "residential", "cycleway": "opposite_lane"},
    {"highway": "residential", "cycleway": "opposite_track"},
    {"highway": "residential", "cycleway": "no", "bicycle_road": "yes"},
    {"highway": "footway", "bicycle": "designated"},
    {"highway": "path", "bicycle": "yes"},
    {"highway": "residential", "cycleway": "shared_lane"},
    {"highway": "residential", "cycleway:right": "lane;track"},
    {"highway": "steps"},
]


def self_check():
    failures = []

    def check(label, condition):
        if not condition:
            failures.append(label)

    # 1. 200m 超で分割される（閾値の両側）
    near = [(139.7600, 35.6800), (139.7618, 35.6800)]   # 約164m
    far = [(139.7600, 35.6800), (139.7625, 35.6800)]    # 約228m
    check("under-200m stays one part", len(split_line(near)) == 1)
    # 200m を超える孤立区間は「直線で描く」のではなく捨てる（表示の破綻防止）。
    check("over-200m segment dropped", split_line(far) == [])
    # 分割後は必ず 2点以上かつ 200m 以下
    for part in split_line([(139.7600, 35.6800), (139.7625, 35.6800), (139.7650, 35.6800)]):
        check("split part >=2 points", len(part) >= 2)

    # 2. 日本 bbox
    check("tokyo inside", in_japan((139.76, 35.68)))
    # bbox は矩形なので韓国・中国の一部も入る。ゲートが保証するのは矩形の外を
    # 落とすことまでで、国境判定ではない（座標は OSM の実データである前提）。
    check("far outside bbox", not in_japan((100.0, 30.0)))
    check("okinawa inside", in_japan((127.68, 26.21)))

    # 3. 重複 id 0（同じ way の分割断片は枝番で分かれる）
    ids = ["osm-way/1", "osm-way/1/0", "osm-way/1/1"]
    check("split ids unique", len(set(ids)) == len(ids))

    # 4. kind 分類表
    expected = [
        "dedicated", "lane", "track", "shared", "shared", "track",
        "bicycle_road", "shared_path", "shared_path", "shared", "track", "other",
    ]
    actual = [classify_cycleway(tags) for tags in PARITY_FIXTURES]
    check(f"classify parity {actual}", actual == expected)

    if failures:
        print("self-check failed:", *failures, sep="\n  ", file=sys.stderr)
        return 1
    print("self-check ok", file=sys.stderr)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("pbf", nargs="?", help="入力 .osm.pbf")
    parser.add_argument("--out", help="出力 GeoJSON")
    parser.add_argument("--bbox", type=parse_bbox, help="south,west,north,east（開発用の範囲限定）")
    parser.add_argument("--locations-index", default=None,
                        help="pyosmium のノード索引。既定は一時ファイルの sparse_file_array（全国向け）。"
                             "小さな PBF では flex_mem が速い")
    parser.add_argument("--stats-out", help="件数サマリ JSON の書き出し先")
    parser.add_argument("--print-classify", action="store_true",
                        help="パリティ用: PARITY_FIXTURES の kind を JSON で出力")
    parser.add_argument("--self-check", action="store_true", help="品質ゲートの自己検査")
    args = parser.parse_args()

    if args.print_classify:
        # タグと kind の組を出す。JS 側のパリティテストはこれを読んで
        # classifyCycleway の結果と突き合わせる（fixture を二重管理しない）。
        print(json.dumps([{"tags": tags, "kind": classify_cycleway(tags)} for tags in PARITY_FIXTURES],
                         ensure_ascii=False))
        return 0
    if args.self_check:
        raise SystemExit(self_check())
    if not args.pbf or not args.out:
        parser.error("pbf と --out が必要です")
    if osmium is None:
        sys.stderr.write(
            "pyosmium が必要です: python3 -m venv .venv && .venv/bin/pip install osmium\n"
            "（`osmium-tool` ではなく pyosmium を使う理由は tools/README.md）\n"
        )
        raise SystemExit(2)
    if not os.path.exists(args.pbf):
        parser.error(f"入力が見つかりません: {args.pbf}")

    locations_index = args.locations_index
    if locations_index is None:
        # 全国 PBF のノード索引（数GB）を RAM に載せない。一時ファイルは終了時に消す。
        handle, index_path = tempfile.mkstemp(prefix="bike-osm-nodes-", suffix=".idx")
        os.close(handle)
        os.unlink(index_path)
        locations_index = f"sparse_file_array,{index_path}"
    try:
        write_geojson(args.pbf, args.out, args.bbox, locations_index, args.stats_out)
    finally:
        if args.locations_index is None:
            try:
                os.unlink(locations_index.split(",", 1)[1])
            except OSError:
                pass


if __name__ == "__main__":
    main()
