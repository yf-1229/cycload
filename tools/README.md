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

## 全国投入（週次・GitHub Actions）

`.github/workflows/bike-infra-refresh.yml` が毎週月曜 03:17 UTC（12:17 JST）に
PBF 取得 → `fetch-osm-bike.py` → `import-bike-infra-d1.py` → `wrangler d1 execute`
までを通しで実行する。`workflow_dispatch` の `dry_run` を立てると staging と検証で止まる。

- **ランナーは GitHub Actions（`ubuntu-latest`）**。全国抽出には PBF 約2GB と
  pyosmium のノード索引（`sparse_file_array`、16 bytes/node で数GB）が要る。常時起動の
  マシンを用意せず、一時ディスクで完結できる。このリポジトリは private なので分数は
  課金対象だが、週1回 45〜120分 = 月 200〜520分で Free の 2,000分/月に収まる。
- **PBF はキャッシュしない**。毎回 Geofabrik から取得し、`.md5` を照合してから抽出する。
  1GB の cache restore は再ダウンロードと大差なく、古いファイルを D1 に流す事故だけ増える。
  切り詰め・HTML エラーページ・Geofabrik 側の更新との競合は md5 不一致で止まる。
- **失敗しても live は壊れない**。staging (`bike_infra_next`) を埋める → 検証1文 →
  upsert 1文 → prune 1文 の順で、検証 NG なら swap の手前で停止する。検証は
  `--expect-rows`（manifest の `rows=`）と staging 行数の一致も要求するので、upload が
  途中で欠けたまま prune に進んで live を削ることはない。upsert が失敗しても旧行は残り、
  prune が失敗しても「古い行が残る」方向に倒れる。
- **レポート**は job summary に upsert 件数（= staging 行数）、削除件数（= rows_to_prune）、
  反映後 live 行数を残す。抽出サマリ（feature 数・observed_at）も同じ表に載る。
- 必要な secret: `CLOUDFLARE_API_TOKEN`（D1:Edit を含む）と `CLOUDFLARE_ACCOUNT_ID`。
- `worker/migrations` は適用済みであること（`bike_infra_next` が無いと staging だけが
  失敗し、live は無傷）。migration は workflow では流さない。
- GitHub は 60日間コミットが無いと scheduled workflow を無効化する。Actions 画面で再有効化する。

### 手元で流す場合（同じ順序）

```sh
# 1. Japan PBF（Geofabrik、約2GB）+ 完全性確認
curl -fL -o .wrangler/osm/japan-latest.osm.pbf \
  https://download.geofabrik.de/asia/japan-latest.osm.pbf
curl -fL -o .wrangler/osm/japan-latest.osm.pbf.md5 \
  https://download.geofabrik.de/asia/japan-latest.osm.pbf.md5
(cd .wrangler/osm && md5sum -c japan-latest.osm.pbf.md5)

# 2. 抽出（形状は簡略化しない。200m 超は分割、bbox 外は除外）
.venv-osm/bin/python tools/fetch-osm-bike.py .wrangler/osm/japan-latest.osm.pbf \
  --out .wrangler/osm/bike-osm.geojson --stats-out .wrangler/osm/bike-osm-stats.json

# 3. D1 投入 SQL を生成（staging 経由・入れ替えは単一文）
python3 tools/import-bike-infra-d1.py .wrangler/osm/bike-osm.geojson \
  public/data/bike-extra.geojson --out-dir .wrangler/bike-infra-import

# 4. migration（bbox 列 + 索引 + staging）は初回だけ適用
cd worker && wrangler d1 migrations apply cycload-db --remote

# 5. staging へ投入（live には触れない）
wrangler d1 execute cycload-db --remote --file ../.wrangler/bike-infra-import/00_stage_reset.sql
for f in ../.wrangler/bike-infra-import/10_stage_*.sql; do
  wrangler d1 execute cycload-db --remote --file "$f"
done

# 6. 検証（1文）。NG なら 7 に進まない
wrangler d1 execute cycload-db --remote \
  --command "$(python3 ../tools/import-bike-infra-d1.py --print-gate-sql)" --json \
  > ../.wrangler/gate.json
python3 ../tools/import-bike-infra-d1.py --check-staging ../.wrangler/gate.json \
  --expect-rows "$(sed -n 's/^rows=\([0-9][0-9]*\).*/\1/p' ../.wrangler/bike-infra-import/manifest.txt)"

# 7. 反映（upsert → prune の順）
wrangler d1 execute cycload-db --remote --file ../.wrangler/bike-infra-import/99_swap_1_upsert.sql
wrangler d1 execute cycload-db --remote --file ../.wrangler/bike-infra-import/99_swap_2_prune.sql

# 8. 反映後（live==staging / rows_to_prune=0）
wrangler d1 execute cycload-db --remote \
  --command "$(python3 ../tools/import-bike-infra-d1.py --print-gate-sql)" --json \
  > ../.wrangler/final.json
python3 ../tools/import-bike-infra-d1.py --check-staging ../.wrangler/final.json --final \
  --expect-rows "$(sed -n 's/^rows=\([0-9][0-9]*\).*/\1/p' ../.wrangler/bike-infra-import/manifest.txt)"

# 9. 確認（東京駅・札幌・大阪・福岡・那覇）
curl -s "https://cycload.branchead.com/api/bike-infra?south=35.678&west=139.758&north=35.684&east=139.768&detail=full" | head -c 300
```

`98_validate.sql` は検証1文そのもの（`--print-gate-sql` と同じ）。wrangler 4 の
`d1 execute --file` は SELECT の値を返さず「Total queries executed」等の集計しか
出さないため、件数を見るには `--command` で流す。

`--bbox south,west,north,east` を付けると開発用に範囲を絞れる（PBF 全体は走査する）。
ノード索引は既定で一時ファイル（`sparse_file_array`）。小さな PBF は
`--locations-index flex_mem` が速い（全国では id 空間が広く dense 側に落ちるので使わない）。

## 生成物

`.wrangler/` 配下に出るものはコミットしない（`.gitignore` 済み）。
`public/data/bike-extra.geojson` だけはクライアントが直接読むのでコミットする。

## テスト

```sh
python3 -m unittest tools.test_bike_infra_import   # ゲートと入れ替え手順
python3 tools/fetch-osm-bike.py --self-check       # 200m / bbox / id / 分類表
npm test                                           # 上の2つ + JS パリティ
```
