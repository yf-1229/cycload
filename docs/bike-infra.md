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

## 本番DBに反映する場合（承認後のみ）

現時点では本番D1への書き込みは行わない。見た目が良いと判断されたら、以下の順で別途作業する：

1. 新テーブル案（`reports`とは別）:
   ```sql
   CREATE TABLE IF NOT EXISTS bike_infra (
     id TEXT PRIMARY KEY,           -- osm-way/123 のような安定ID
     kind TEXT NOT NULL,            -- dedicated/track/lane/shared/shared_path/bicycle_road/route/extra/other
     name TEXT,
     geometry TEXT NOT NULL,        -- GeoJSON LineString
     source TEXT NOT NULL DEFAULT 'OpenStreetMap',
     observed_at TEXT NOT NULL,     -- OSM取得日時
     expires_at TEXT NOT NULL,      -- TTL切れ日時
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   ```
2. 取り込みはバッチスクリプトで地域分割＋レビュー後に `wrangler d1 execute --remote` で投入する。全国一括投入はしない。
3. Worker `GET /api/bike-infra?south&west&north&east&detail` を実装済み（2026-10-04）。クライアントはプロキシ優先・直叩き予備。レート制限は route_requests テーブルを目的別HMAC(bike-infra)で共用し、cron消去も共用。
4. 期限切れ行はcronで削除し、地図上の出典表示は残す。

いずれも `reports` の信頼モデル（hCaptcha・日本国内・確認・通報）とは分離したまま運用する。
