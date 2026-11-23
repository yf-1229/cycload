# 自転車インフラ参照レイヤー（テスト/パイロット）

## 方針

- ネット文献の自動転載はしない（著作権・鮮度・位置精度・3人確認モデルとの衝突のため）。
- データ源は OSM cycleway系＋route=bicycleリレーション（ODbL）と、東京都オープンデータカタログ「自転車走行空間について」（CC-BY-4.0）。ネット文献の転記はしない。
- `reports` テーブルには保存しない。投稿・確認・通報・集約・ルート採点に混ぜない。
- 表示範囲分だけ Overpass＋静的GeoJSON(public/data/bike-extra.geojson)から取得し、24時間TTLのメモリキャッシュで保持する。
- 全国一括はしない。ズーム14以上・1辺0.12度以下にゲートしたパイロット運用とする。

## テスト環境での試し方（DB変更なし）

1. `npm run dev` で起動する。
2. 地図をズーム14以上まで寄せる（例：渋谷・新宿周辺の狭い範囲）。
3. 凡例 →「詳しく」→「開発中」を開き、「自転車レーン参照」をONにする。
4. ティール色の線が出ればOK。ポップアップに出典（© OpenStreetMap contributors / ODbL）と取得日時が出る。
5. さらにズーム14以上で0.06度以下まで寄せると、歩行者自転車道（path/footway + bicycle=yes/designated）とbicycle_road=yesまで含めた詳細取得になります。凡例に「歩行者自転車道まで含む」と出ます。

実装：`src/lib/cycleReference.js`＋`src/lib/staticReference.js`＋`src/components/CycleReferenceLayer.jsx`。静的データの足し方は `public/data/README.md`。
取込スクリプト：`tools/import-tokyo-bike.py`（純stdlib。平面直角IX系→WGS84内蔵、1km超の飛びは分割）。
現在の静的データ364件：自転車推奨ルート218件（7エリア）＋整備済・優先整備区間133件＋手動概略13件（河川・主要ルートのみ。裏付けのない市街地直線は除去）。
表示は報告5色と被らない4群色分け（公認ルート紫・専用道/分離青・レーン/整備区間ティール・共用グレー破線）。
ポップアップに幅員・設置側・進行方向（タグにある場合のみ、無いものは出さない）。
2案比較の採点は参照重なりを加点に使う（分離1.0・レーン0.6・共用0.3、20m一致。危険回避より下位の同点決戦のみ）。
OFF開始なので初回表示で外部リクエストは飛ばない。
取得は二段構え：14以上はレーン・専用道のみ（軽量）、15以上かつ狭範囲のみ歩行者自転車道まで（重量）。キャッシュは段階別。
速度対策：Overpassサーバtimeout 10秒・1ミラー12秒・out geom 800件上限。静的データを先に即描画し、OSMは後からマージする。

## 本番D1（実装済み・remote適用は運用者が実行）

`bike_infra` は `reports` と完全に別テーブルで、投稿・確認・通報・集約・ルート採点には一切関与しない。

- migration: `worker/migrations/00015_bike_infra.sql`（`expires_at` に索引）。
- 取り込み: `tools/import-bike-infra-d1.py`。`tools/import-tokyo-bike.py` の出力など
  `properties: { kind, name, source, observed_at }` を持つ GeoJSON を読み、
  0.25度タイルごとの冪等 SQL（`ON CONFLICT(id) DO UPDATE`）を生成する。全国一括はしない。
  id は source/name/座標のハッシュなので、再実行しても重複しない。TTL は既定90日
  （`--ttl-days`）。
- Worker: `GET /api/bike-infra` は D1 を先に引き、期限切れ行（`expires_at <= now`）は返さない。
  その viewport に行が無い・D1 が読めないときだけ Overpass へフォールバックする。
  `south/west/north/east/detail` の意味と表示範囲ゲートは従来のまま。
- cron: 既存の `*/10` が `expires_at <= now` の行を削除する。
- 出典表示: D1 行の `source` をそのまま返す（`osm` は © OpenStreetMap contributors / ODbL、
  東京都データは元の CC-BY 表記）。取得日時はクライアントが取得時刻を表示する。

適用（レビュー後に運用者が実行する。生成SQLはコミットしない）:

```sh
python3 tools/import-bike-infra-d1.py public/data/bike-extra.geojson --out-dir .wrangler/bike-infra-import
cd worker
wrangler d1 migrations apply cycload-db --remote
for f in ../.wrangler/bike-infra-import/*.sql; do wrangler d1 execute cycload-db --remote --file "$f"; done
curl -s "https://cycload.branchead.com/api/bike-infra?south=35.68&west=139.76&north=35.70&east=139.78" | head -c 300
```

`reports` の信頼モデル（hCaptcha・日本国内・確認・通報）とは分離したまま運用する。

## OSM由来行の投入

D1 の行は OSM のタグ（幅員・設置側・進行方向）を保持しない。GeoJSON に
`kind/name/source/observed_at` があれば投入でき、`source: "osm"` は ODbL 表記の
ポップアップになる。タグ詳細が要る場合は参照レイヤーを Overpass フォールバックで
表示したときだけ出る（D1 優先のため通常は出ない）。
