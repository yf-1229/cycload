# 自転車インフラ参照レイヤー（全国・表示専用）

## 方針

- ネット文献の自動転載はしない（著作権・鮮度・位置精度・3人確認モデルとの衝突のため）。
- データ源は OSM cycleway系＋route=bicycleリレーション（ODbL）と、東京都オープンデータカタログ「自転車走行空間について」（CC-BY-4.0）。ネット文献の転記はしない。
- `reports` テーブルには保存しない。投稿・確認・通報・集約・ルート採点に混ぜない。
- データ源は3分類: ①OSMの専用道・レーン ②OSMの歩道通行可（`shared_path`）
  ③東京都オープンデータの整備済・優先整備区間（`extra`）。計画・推奨ルート218〜231件は不採用。
- 全国分を `bike_infra`（D1）に週次の GitHub Actions
  （`.github/workflows/bike-infra-refresh.yml`）で投入する。表示は
  `GET /api/bike-infra` が D1 を bbox 索引で引き、**D1 が空のときだけ** Overpass へ落ちる。
- クライアントは引き続きズーム14以上・1辺0.12度以下にゲートする（表示範囲ゲートは
  通信量の制御で、データの有無とは別）。24時間TTLのメモリキャッシュは従来どおり。

## テスト環境での試し方（DB変更なし）

1. `npm run dev` で起動する。
2. 地図をズーム14以上まで寄せる（例：渋谷・新宿周辺の狭い範囲）。
3. 凡例 →「詳しく」→「開発中」を開き、「自転車レーン参照」をONにする。
4. ティール色の線が出ればOK。ポップアップに出典（© OpenStreetMap contributors / ODbL）と取得日時が出る。
5. さらにズーム14以上で0.06度以下まで寄せると、歩行者自転車道（path/footway + bicycle=yes/designated）とbicycle_road=yesまで含めた詳細取得になります。凡例に「歩行者自転車道まで含む」と出ます。

実装：`src/lib/cycleReference.js`＋`src/lib/staticReference.js`＋`src/components/MapView.jsx`（MapLibre の source/layer）。静的データの足し方は `public/data/README.md`。
取込スクリプト：`tools/import-tokyo-bike.py`（純stdlib。平面直角IX系→WGS84内蔵、1km超の飛びは分割）。
現在の静的データ84件：東京都オープンデータの整備済・優先整備区間のうち、200m 超の区間を含まないもの（推奨ルート231件は不採用）。
表示は報告5色と被らない4群色分け（公認ルート紫・専用道/分離青・レーン/整備区間ティール・共用グレー破線）。
ポップアップに幅員・設置側・進行方向（タグにある場合のみ、無いものは出さない）。
2案比較の採点は参照重なりを加点に使う（分離1.0・レーン0.6・共用0.3、20m一致。危険回避より下位の同点決戦のみ）。
OFF開始なので初回表示で外部リクエストは飛ばない。
取得は二段構え：14以上はレーン・専用道のみ（軽量）、15以上かつ狭範囲のみ歩行者自転車道まで（重量）。キャッシュは段階別。
速度対策：Overpassサーバtimeout 10秒・1ミラー12秒・out geom 800件上限。静的データを先に即描画し、OSMは後からマージする。

## 本番D1

`bike_infra` は `reports` と完全に別テーブルで、投稿・確認・通報・集約・ルート採点には一切関与しない。

- migration: `00015_bike_infra.sql`（表と `expires_at` 索引）、
  `00016_bike_infra_bbox.sql`（bbox 列・`idx_bike_infra_bbox`・staging `bike_infra_next`）。
  既存行の bbox は 00016 が `json_extract` でバックフィルする。
- viewport クエリは `min_lat <= :north AND max_lat >= :south AND min_lng <= :east AND max_lng >= :west`。
  `json_extract` を WHERE で使わない（行ごとに関数を評価し、索引が効かない）。
  `EXPLAIN QUERY PLAN` に `SEARCH bike_infra USING INDEX idx_bike_infra_bbox` が出ること。
  `ORDER BY id` は付けない: 主キー索引の走査になり、全国規模では全表走査に戻る。
- 上限は `BIKE_INFRA_D1_LIMIT`（2000行）。超えた応答は `truncated: true` を返し、
  凡例に「範囲内が多いため一部のみ表示」を出す。黙って欠けさせない。
- Overpass フォールバックは「その viewport の D1 行が0件」「D1 が読めない」ときだけ。
  全国投入後は通常発火しない。レート制限（`route_requests` purpose=`bike-infra`、60/分/IP）は不変。
- cron: 既存の `*/10` が `expires_at <= now` の行を削除する。
- 出典: OSM 行は `source = "OpenStreetMap"`（© OpenStreetMap contributors / ODbL）、
  東京都データは元の CC-BY 文字列。クライアントの `isOsmSource()` が
  `osm` / `osm-route` / `OpenStreetMap` を同一扱いする。

### 取り込み（OSM・全国）

`tools/fetch-osm-bike.py`（pyosmium。選定理由は `tools/README.md`）。

- 対象: `highway=cycleway` / `cycleway(:left|:right|:both)` に `lane|track|opposite|share` /
  `bicycle_road=yes` / `highway=footway|path` かつ `bicycle=yes|designated`。
- `kind` はクライアントの `classifyCycleway` と同一表。**パリティテスト**
  (`src/lib/bikeInfraClassifyParity.test.js`) が両実装を同じ fixture で突き合わせる。
- 形状は簡略化しない。**200m 超の区間は分割**（2点未満になった断片は捨てる）。
  日本 bbox（緯度20–46 / 経度122–154）外は捨てる。id は `osm-way/<id>`
  （分割時は `osm-way/<id>/<n>`）で重複 0。
- 件数サマリ（kind 別・都道府県別の概算・200m 超の有無）を stderr と `--stats-out` に出す。

### 入れ替え（staging → 検証 → 反映）

`tools/import-bike-infra-d1.py` は staging テーブル前提の SQL を生成する。

1. `00_stage_reset.sql` + `10_stage_*.sql` → `bike_infra_next` に全行（live には触れない）
2. `98_validate.sql`（**1文**）→ staging/live の件数・国外0・bbox 欠損0・id 重複0・削除予定数。
   `--command` で流し、`tools/import-bike-infra-d1.py --check-staging --expect-rows` が
   同じ判定と「manifest の rows と staging 行数の一致」を確認する（NG なら live に触れる前に停止）
3. `99_swap_1_upsert.sql` → live へ upsert（**単一ステートメント**。失敗しても旧行は残る）
4. `99_swap_2_prune.sql` → 今回入れなかった id を削除
5. `98_validate.sql` を再実行し、`live_rows == staged_rows` / `rows_to_prune = 0` を確認

D1 は明示的な `BEGIN/COMMIT` を受け付けないため、複数文トランザクションは使わない。
代わりに「反映は単一文」「削除は反映の後」「削除は今回の集合に無い id だけ」という順序で、
どのステップで止まっても live が空にならない。生成時の品質ゲート（200m・bbox・重複）は
Python 側で落とし、件数は 200行前後・1文 90KB 未満に切る。生成物はコミットしない。
旧データは捨ててよい（オーナー承認済み）。

## クライアント

- `src/lib/staticReference.js`: `public/data/bike-extra.geojson`（整備区間のみ・各線分
  ≤200m）を先に即描画し、OSM（D1/Overpass）を後からマージする。
- `src/lib/cycleReference.js`: プロキシ応答を描画形式へ。`truncated` を
  `fetchCycleReference()` の戻り値とキャッシュに持ち回る。
- 凡例（`src/components/Legend.jsx`）: 件数内訳は `isOsmSource()` で数える。
  0件のときは「この範囲のデータは未取得です」（データが無い、とは言わない）。
- ポップアップ: OSM 行は ODbL 表記、公開データ行は元の出典文字列。
