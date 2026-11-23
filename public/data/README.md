# bike-extra.geojson — 自治体の整備区間（公開オープンデータ受け皿）

`reports`には保存しない。参照レイヤーとして重ねるだけ。

現在84件入り。すべて東京都オープンデータカタログ「自転車走行空間について」の
**整備済・優先整備区間**（CC-BY-4.0、`tools/import-tokyo-bike.py` で WGS84 化）。

- 自転車推奨ルート（231件、平均8点の粗い線）は不採用（issue #30）。
- 200m 超の区間を含む feature は不採用。残っている最大線分は約195m。
- OSM 由来（専用道・レーン・歩道通行可）はこのファイルではなく D1 の
  `bike_infra` に入る（`tools/fetch-osm-bike.py`）。このファイルは
  「OSM に無い自治体の計画・整備区間」だけを持つ小さな静的ファイルである。
- いずれも正確な位置は各資料・現地確認が必要。有効期限付きの参考表示であり、
  報告DBの信頼モデルとは分離する。

## 形式

GeoJSON FeatureCollection。`LineString` / `MultiLineString`のみ描画。

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "properties": {
        "kind": "extra",
        "name": "都道○号 自転車レーン",
        "source": "東京都オープンデータカタログ「自転車走行空間について」",
        "observed_at": "2024-01-01"
      },
      "geometry": { "type": "LineString", "coordinates": [[139.7, 35.68], [139.701, 35.681]] }
    }
  ]
}
```

- `kind`: `extra` / `lane` / `dedicated` / `route` 等。未指定は `extra`。
- `source`: 凡例とポップアップに出る出典表記。各データの利用規約に従う。
- 座標は `[経度, 緯度]`（GeoJSON順）。

## 東京都データの足し方（例）

1. 東京都オープンデータカタログ「自転車走行空間について」からSHPを取得
   （自転車推奨ルート / 優先整備区間）
2. mapshaper等でGeoJSON化・簡略化：
   `mapshaper input.shp -simplify 10% -o output.geojson`
3. `properties`に `source` を付けてこのファイルの `features` に追加
4. `npm run dev`で凡例ONにして確認

ライセンス：各データの利用規約（東京都はカタログの利用規約、CC BY相当の表示義務あり）に従い、
`source`と地図上の出典表示を残すこと。期限切れデータは削除すること。
