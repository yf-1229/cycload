# tools — 参照レイヤーの取り込み（開発用）

どれも `reports` には触れない。出力は `bike_infra`（表示専用）に入るだけである。

## なぜ pyosmium か（osmium-tool ではない）

`tools/fetch-osm-bike.py` は **pyosmium**（`pip install osmium`、Python 3.10+）を使う。
`osmium-tool` の CLI でも同じ抽出はできるが、

- 抽出条件（`cycleway:left/right/both` の値、`bicycle=yes|designated`）と
  `kind` 分類を **1つの Python 関数** に閉じ込められる
- `kind` を JS の `classifyCycleway` とパリティテストで固定できる
  （`src/lib/bikeInfraClassifyParity.test.js` が同じ関数を呼ぶ）
- 品質ゲート（200m 分割・日本 bbox・id 重複）を抽出と同じパスで実行できる
- GeoJSON への書き出しでタグを捨てずに `id/kind/name/source/observed_at` を載せられる

CLI だと JMESPath 式や後段の Python がもう 1 本増え、分類表が 2 箇所に散る。
pyosmium は **開発時のみ** の依存で、npm / Worker / クライアントには入らない。

```sh
python3 -m venv .venv-osm
.venv-osm/bin/pip install osmium
```

## 全国投入の手順（月1回・手動）

```sh
# 1. Japan PBF（Geofabrik、約2GB）
curl -L -O https://download.geofabrik.de/asia/japan-latest.osm.pbf

# 2. 抽出（形状は簡略化しない。200m 超は分割、bbox 外は除外）
.venv-osm/bin/python tools/fetch-osm-bike.py japan-latest.osm.pbf \
  --out .wrangler/bike-osm.geojson --stats-out .wrangler/bike-osm-stats.json

# 3. D1 投入 SQL を生成（staging 経由・入れ替えは単一文）
python3 tools/import-bike-infra-d1.py .wrangler/bike-osm.geojson \
  public/data/bike-extra.geojson --out-dir .wrangler/bike-infra-import

# 4. migration（bbox 列 + 索引 + staging）を適用してから、生成順に流す
cd worker && wrangler d1 migrations apply cycload-db --remote
for f in ../.wrangler/bike-infra-import/0*.sql ../.wrangler/bike-infra-import/1*.sql; do
  wrangler d1 execute cycload-db --remote --file "$f"
done
wrangler d1 execute cycload-db --remote --file ../.wrangler/bike-infra-import/98_validate.sql
#   → staged_rows>0 / outside_japan=0 / missing_bbox=0 / duplicate_ids=0 /
#     live_rows の ±70% 以内、を確認してから進む
for f in ../.wrangler/bike-infra-import/99_*.sql; do
  wrangler d1 execute cycload-db --remote --file "$f"
done

# 5. 確認（東京駅・札幌・大阪・福岡・那覇）
curl -s "https://cycload.branchead.com/api/bike-infra?south=35.678&west=139.758&north=35.684&east=139.768&detail=full" | head -c 300
```

`--bbox south,west,north,east` を付けると開発用に範囲を絞れる（PBF 全体は走査する）。
ノード索引は既定で一時ファイル（`sparse_file_array`）。小さな PBF は
`--locations-index flex_mem` が速い。

## 生成物

`.wrangler/` 配下に出るものはコミットしない（`.gitignore` 済み）。
`public/data/bike-extra.geojson` だけはクライアントが直接読むのでコミットする。

## テスト

```sh
python3 -m unittest tools.test_bike_infra_import   # ゲートと入れ替え手順
python3 tools/fetch-osm-bike.py --self-check       # 200m / bbox / id / 分類表
npm test                                           # 上の2つ + JS パリティ
```
