#!/usr/bin/env python3
"""東京都「自転車走行空間について」SHP -> bike-extra.geojson 変換(テスト用)。

純stdlibのみ(pip不要)。JGD2000平面直角IX系は内蔵の逆投影でWGS84化する。
JGD2000とWGS84の差は都内で約10cmのため無視する。

使い方:
  python3 tools/import-tokyo-bike.py \
    --route-shp /tmp/tokyo_shp/route/<dir>/<name>.shp \
    --seibi-shp /tmp/tokyo_shp/seibi/<dir>/<name>.shp \
    --manual public/data/bike-extra.geojson \
    --out public/data/bike-extra.geojson

SHPの取得元(要 grand truth 確認):
  東京都オープンデータカタログ「自転車走行空間について」(CC-BY-4.0)
  - 自転車推奨ルート(シェープファイル)
  - 優先整備区間(シェープファイル)
出力は reports には入れない参照レイヤー専用。出典・observed_atを必ず付ける。
"""
import argparse
import glob
import json
import math
import os
import struct

A = 6378137.0
F_INV = 298.257222101
F = 1 / F_INV
E2 = 2 * F - F * F
E4 = E2 * E2
E6 = E4 * E2
K0 = 0.9999
LAT0 = math.radians(36.0)
LON0 = math.radians(139 + 50 / 60)

ROUTE_SOURCE = "東京都オープンデータカタログ「自転車走行空間について」自転車推奨ルート（CC-BY-4.0）を加工"
SEIBI_SOURCE = "東京都オープンデータカタログ「自転車走行空間について」整備済・優先整備区間（CC-BY-4.0）を加工"
OBSERVED_AT = "2025-12"

# 手動概略のうち公式データと重複するため落とすもの(部分一致)。
# 加えて、裏付けのない市街地の直線概略は道路に沿って見えないため落とす。
# 河川・湖・橋など地形に沿うものと全国主要ルートのみ残す。
DROP_MANUAL_SUBSTRINGS = [
    "皇居周辺", "新国立競技場周辺", "臨海部周辺", "葛西臨海公園",
    "大井ふ頭", "武蔵野の森", "浅草・東京スカイツリー",
    "青山通り", "目黒川沿い", "善福寺川緑地", "石神井川沿い",
    "隅田川テラス", "多摩湖自転車道",
]


def meridian_arc(phi):
    return A * ((1 - E2 / 4 - 3 * E4 / 64 - 5 * E6 / 256) * phi
                - (3 * E2 / 8 + 3 * E4 / 32 + 45 * E6 / 1024) * math.sin(2 * phi)
                + (15 * E4 / 256 + 45 * E6 / 1024) * math.sin(4 * phi)
                - (35 * E6 / 3072) * math.sin(6 * phi))


M0 = meridian_arc(LAT0)


def jpr9_to_wgs84(east, north):
    m = north / K0 + M0
    mu = m / (A * (1 - E2 / 4 - 3 * E4 / 64 - 5 * E6 / 256))
    e1 = (1 - math.sqrt(1 - E2)) / (1 + math.sqrt(1 - E2))
    fp = (mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * math.sin(2 * mu)
          + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * math.sin(4 * mu)
          + (151 * e1 ** 3 / 96) * math.sin(6 * mu)
          + (1097 * e1 ** 4 / 512) * math.sin(8 * mu))
    sinf, cosf, tanf = math.sin(fp), math.cos(fp), math.tan(fp)
    c1 = (E2 / (1 - E2)) * cosf * cosf
    t1 = tanf * tanf
    n1 = A / math.sqrt(1 - E2 * sinf * sinf)
    r1 = A * (1 - E2) / ((1 - E2 * sinf * sinf) ** 1.5)
    d = east / (n1 * K0)
    ep2 = E2 / (1 - E2)
    lat = fp - (n1 * tanf / r1) * (d * d / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4 / 24
                                      + (61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d ** 6 / 720)
    lon = LON0 + (d - (1 + 2 * t1 + c1) * d ** 3 / 6
                  + (5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d ** 5 / 120) / cosf
    return round(math.degrees(lon), 6), round(math.degrees(lat), 6)


def read_dbf(path):
    with open(path, "rb") as f:
        data = f.read()
    n_records = struct.unpack("<I", data[4:8])[0]
    header_len = struct.unpack("<H", data[8:10])[0]
    record_len = struct.unpack("<H", data[10:12])[0]
    fields = []
    off = 32
    while off < header_len - 1:
        name = data[off:off + 11].split(b"\x00")[0].decode("cp932", errors="replace")
        fields.append((name, data[off + 16]))
        off += 32
    recs = []
    pos = header_len
    for _ in range(n_records):
        rec = {}
        cur = pos + 1
        for name, length in fields:
            rec[name] = data[cur:cur + length].decode("cp932").strip()
            cur += length
        recs.append(rec)
        pos += record_len
    return recs


def read_shp_lines(path):
    with open(path, "rb") as f:
        data = f.read()
    pos, lines = 100, []
    while pos + 12 <= len(data):
        rlen = struct.unpack(">i", data[pos + 4:pos + 8])[0] * 2
        stype = struct.unpack("<i", data[pos + 8:pos + 12])[0]
        if stype != 3:
            raise ValueError(f"unexpected shape type {stype} at {pos}")
        nparts = struct.unpack("<i", data[pos + 44:pos + 48])[0]
        npts = struct.unpack("<i", data[pos + 48:pos + 52])[0]
        parts = struct.unpack("<" + "i" * nparts, data[pos + 52:pos + 52 + 4 * nparts])
        base = pos + 52 + 4 * nparts
        flat = struct.unpack("<" + "d" * (2 * npts), data[base:base + 16 * npts])
        pts = [(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]
        starts = list(parts) + [npts]
        for i in range(nparts):
            lines.append(pts[starts[i]:starts[i + 1]])
        pos += 8 + rlen
    return lines


def convert_route(shp_path):
    base = shp_path[:-4]
    attrs = read_dbf(base + ".dbf")
    lines = read_shp_lines(shp_path)
    if len(attrs) != len(lines):
        raise ValueError(f"record/geometry mismatch: {len(attrs)} vs {len(lines)}")
    features = []
    for rec, line in zip(attrs, lines):
        coords = [[round(x, 6), round(y, 6)] for x, y in line]
        name = f"自転車推奨ルート {rec.get('エリア', '')}（{rec.get('区間番号', '')}・{rec.get('道路種別', '')}・{rec.get('整備状況', '')}）"
        parts = split_on_gaps(coords)
        for part_index, part in enumerate(parts):
            suffix = f"・{part_index + 1}/{len(parts)}" if len(parts) > 1 else ""
            features.append({
                "type": "Feature",
                "properties": {
                    "kind": "route",
                    "name": name + suffix,
                    "source": ROUTE_SOURCE,
                    "observed_at": OBSERVED_AT,
                },
                "geometry": {"type": "LineString", "coordinates": part},
            })
    return features


def convert_seibi(shp_path):
    base = shp_path[:-4]
    attrs = read_dbf(base + ".dbf")
    lines = read_shp_lines(shp_path)
    # マルチパートは行数より多くなる。属性はレコード単位なのでパートに分配する。
    features = []
    pos = 100
    with open(shp_path, "rb") as f:
        data = f.read()
    rec_index = 0
    while pos + 12 <= len(data):
        rlen = struct.unpack(">i", data[pos + 4:pos + 8])[0] * 2
        nparts = struct.unpack("<i", data[pos + 44:pos + 48])[0]
        npts = struct.unpack("<i", data[pos + 48:pos + 52])[0]
        parts = struct.unpack("<" + "i" * nparts, data[pos + 52:pos + 52 + 4 * nparts])
        base_off = pos + 52 + 4 * nparts
        flat = struct.unpack("<" + "d" * (2 * npts), data[base_off:base_off + 16 * npts])
        pts = [(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]
        starts = list(parts) + [npts]
        rec = attrs[rec_index]
        for i in range(nparts):
            east_north = pts[starts[i]:starts[i + 1]]
            coords = [list(jpr9_to_wgs84(e, n)) for e, n in east_north]
            name = f"{rec.get('凡例名称', '')}（{rec.get('建設事務2', '')}）"
            parts = split_on_gaps(coords)
            for part_index, part in enumerate(parts):
                suffix = f"・{part_index + 1}/{len(parts)}" if len(parts) > 1 else ""
                features.append({
                    "type": "Feature",
                    "properties": {
                        "kind": "extra",
                        "name": name + suffix,
                        "source": SEIBI_SOURCE,
                        "observed_at": OBSERVED_AT,
                    },
                    "geometry": {"type": "LineString", "coordinates": part},
                })
        rec_index += 1
        pos += 8 + rlen
    assert rec_index == len(attrs), (rec_index, len(attrs))
    return features


def dist_m(a, b):
    r = math.pi / 180
    x = (b[0] - a[0]) * r * math.cos((a[1] + b[1]) * r / 2)
    y = (b[1] - a[1]) * r
    return math.sqrt(x * x + y * y) * 6371000


def split_on_gaps(coords, max_m=950):
    """1km超の飛びで分割する。参照ローダーが長い区間を含む線を落とすため。"""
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
    return parts if parts else []


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--route-shp", required=True)
    parser.add_argument("--seibi-shp", required=True)
    parser.add_argument("--manual", required=True, help="既存bike-extra.geojson(重複概略の除外元・その他線の保持元)")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    official = convert_route(args.route_shp) + convert_seibi(args.seibi_shp)
    with open(args.manual, encoding="utf-8") as f:
        manual = json.load(f).get("features", [])
    kept = [feat for feat in manual
            if not any(s in (feat.get("properties", {}).get("name") or "") for s in DROP_MANUAL_SUBSTRINGS)]
    dropped = len(manual) - len(kept)
    collection = {"type": "FeatureCollection", "features": official + kept}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(collection, f, ensure_ascii=False)
    total_pts = sum(len(feat["geometry"]["coordinates"]) for feat in collection["features"])
    print(f"official={len(official)} kept_manual={len(kept)} dropped_manual={dropped} "
          f"total_features={len(collection['features'])} total_points={total_pts}")


if __name__ == "__main__":
    main()
