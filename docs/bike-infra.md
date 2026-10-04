# 自転車インフラ参照レイヤー（テスト/パイロット）

## 方針

- ネット文献の自動転載はしない（著作権・鮮度・位置精度・3人確認モデルとの衝突のため）。
- データ源は OpenStreetMap の cycleway 系タグのみ（ODbL、出典表示で利用可）。
- `reports` テーブルには保存しない。投稿・確認・通報・集約・ルート採点に混ぜない。
- 表示範囲分だけ Overpass から取得し、24時間TTLのメモリキャッシュで保持する。
- 全国一括はしない。ズーム14以上・1辺0.12度以下にゲートしたパイロット運用とする。

## テスト環境での試し方（DB変更なし）

1. `npm run dev` で起動する。
2. 地図をズーム14以上まで寄せる（例：渋谷・新宿周辺の狭い範囲）。
3. 凡例の「自転車レーン参照(テスト・OSM)」をONにする。
4. ティール色の線が出ればOK。ポップアップに出典（© OpenStreetMap contributors / ODbL）と取得日時が出る。

実装：`src/lib/cycleReference.js`＋`src/components/CycleReferenceLayer.jsx`。
OFF開始なので初回表示で外部リクエストは飛ばない。

## 本番DBに反映する場合（承認後のみ）

現時点では本番D1への書き込みは行わない。見た目が良いと判断されたら、以下の順で別途作業する：

1. 新テーブル案（`reports`とは別）:
   ```sql
   CREATE TABLE IF NOT EXISTS bike_infra (
     id TEXT PRIMARY KEY,           -- osm-way/123 のような安定ID
     kind TEXT NOT NULL,            -- dedicated/track/lane/shared/other
     name TEXT,
     geometry TEXT NOT NULL,        -- GeoJSON LineString
     source TEXT NOT NULL DEFAULT 'OpenStreetMap',
     observed_at TEXT NOT NULL,     -- OSM取得日時
     expires_at TEXT NOT NULL,      -- TTL切れ日時
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   ```
2. 取り込みはバッチスクリプトで地域分割＋レビュー後に `wrangler d1 execute --remote` で投入する。全国一括投入はしない。
3. Workerに `GET /api/bike-infra?bounds=`（範囲＋上限付き）を追加し、クライアントはOverpass直叩きからWorker経由に切り替える。
4. 期限切れ行はcronで削除し、地図上の出典表示は残す。

いずれも `reports` の信頼モデル（hCaptcha・日本国内・確認・通報）とは分離したまま運用する。
