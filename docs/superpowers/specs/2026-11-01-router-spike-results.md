# Phase 1 ルーター実証スパイク — 計測結果

- 日付: 2026-11-22
- 対象: issue #13 / 計画 `docs/superpowers/plans/2026-11-01-router-spike.md` Step 1〜7
- 位置づけ: 使い捨てスパイクの結果。サーバー設定・スクリプト・PBF・グラフは残していない。
- 前提: 借り物の VPS は使わない（オーナー決定）。計測はこの開発マシン上で行った。クラウド契約・課金・外部アカウント作成はしていない。

数字の区分:

- **測定**: このマシンで実行して得た値。
- **引用**: 公開ページの価格・規約（URL 付き）。
- **[推定]**: 測っていない、または測定値から外挿した値。測定値とは混ぜない。

## 結論

| 判定項目 | 結果 | 根拠 |
|---|---|---|
| 関東グラフが 16GB で動く | **合格** | インポートのピーク RSS **5.10 GiB**、サーバー定常 **0.65 GiB** / 50ポリゴン負荷後 **約1.4 GiB**。15.5GiB のマシンで他プロセスが約7.9GiB使用中（空き7.6GiB）でも成功し、スワップ 0。 |
| ポリゴン50個つき10km級経路の p95 < 1.5秒 | **合格** | 13.3km 経路 + 50ポリゴンで **p95 892.7 ms**（p50 758.0 ms）。ただし初回コールドは **2261.3 ms**。 |
| Step 5 で未舗装と「通れない」の2ケース以上が期待どおり変わる | **合格** | 未舗装: 114m → 0m（距離 +82.3m）。通れない: 4680.9m → 4431.3m で経路が別通りへ。国道沿い・橋も変化。 |
| タイル提供元が Android MapLibre・アプリ利用・キャッシュ規約を満たす | **Stadia Maps を採用** | MapLibre Native Android 公式手順あり。有効なサブスクリプションで 100MB/端末までキャッシュ可。月1万タイルは Starter $20/月。 |

一言で: **GraphHopper 11.1 + 関東グラフは 16GB で余裕を持って動き、50ポリゴンの p95 は 0.89 秒。** Phase 2 に進める。タイルは Stadia Maps Starter（先読みは 100MB/端末のキャッシュのみに制限）。

## 1. 計測環境

| 項目 | 値 |
|---|---|
| CPU | 8 コア |
| RAM | 15.5 GiB（インポート開始時点の空き 7.6 GiB、他プロセス使用 7.9 GiB） |
| ディスク | 195 GB 空き |
| OS | Linux 7.0.0-43-generic (x86_64) |
| Java | OpenJDK **21.0.13.1**（Ubuntu 24.04）。Java 17 の追加導入は不要だった。 |
| GraphHopper | **11.1**（`graphhopper-web-11.1.jar`） |
| OSM | Geofabrik `kanto-latest.osm.pbf`、**525,215,820 B（500.9 MiB）**、`road_data_timestamp: 2026-11-21T21:20:51Z` |
| 実行 | `nice -n 15`、JVM `-Xmx9g -XX:MaxMetaspaceSize=512m` |

`-Xmx9g` は、このマシンの空きが約 7.6GiB だったため、他プロセスを OOM killer に巻き込まないための上限。実際のピークは 5.10GiB で、9g の上限には達していない。16GB VPS では `-Xmx10g` でも同じ結果になる [推定]（実使用量が上限より小さいため）。

## 2. インポート（Step 1〜2）

コマンド:

```sh
nice -n 15 java -Xmx9g -XX:MaxMetaspaceSize=512m \
  -jar graphhopper-web-11.1.jar import config.yml
```

プロファイルは GraphHopper 同梱の `bike.json`。`profiles_ch: []` / `profiles_lm: []` で CH/LM を作らず、`ch.disable=true` の flexible routing だけを受ける。`import.osm.ignored_highways: motorway,motorway_link`。

| 測定項目 | 値 |
|---|---|
| インポート時間 | **83 秒**（`/usr/bin/time` の elapsed 1:22.97） |
| ピーク RSS | **5,352,112 KB = 5.10 GiB** |
| インポート中のスワップ | **0** |
| グラフのディスク使用量 | **328 MB**（`du -sh graph-kanto`） |
| ノード / エッジ | 3,855,591 / 5,289,207 |
| インポート後のヒープ使用 | 3,682 MB（`totalMB:5048, usedMB:3682`） |

内訳（`graph-kanto/`）: edges 206.6MB、geometry 56.6MB、nodes 47.2MB、location_index 29.4MB、edgekv 3.1MB。

**解釈**: 関東の bike グラフは 16GB に十分収まる。ピーク 5.1GiB は 16GB VPS の 1/3 程度。インポートは 83 秒なので、週次の OSM 更新も「再インポート → グラフ差し替え」で現実的。

## 3. アクセスログ（Step 3）

座標を含む URL を残さない設定:

`config.yml`:

```yaml
server:
  application_connectors:
  - type: http
    port: 8989
    bind_host: 127.0.0.1
  request_log:
    appenders: []
  admin_connectors:
  - type: http
    port: 8990
    bind_host: 127.0.0.1

logging:
  loggers:
    "com.graphhopper":
      level: INFO
    # RouteResource は 1 リクエストごとに「POST /route」と IP/UA/距離を INFO で出す。
    # URL そのものは出ないが、リクエスト単位の記録を残さないため WARN に落とす。
    "com.graphhopper.resources.RouteResource":
      level: WARN
```

リバースプロキシ（Caddy 2.10.2）:

```caddyfile
:8080 {
	log {
		output discard
	}
	reverse_proxy 127.0.0.1:8989
}
```

確認:

- 座標 `139.7654321,35.6876543` を含むリクエストを GraphHopper 直（8989）と Caddy 経由（8080）の両方に送り、両方 200。
- GraphHopper のログ、Caddy のログ、`logs/` ディレクトリのいずれにも `139.7654321` / `139.765432` / `POST /route` は **0 件**。
- GraphHopper は `request_log.appenders: []` でアクセスログを出さず、`RouteResource` を WARN に落としてリクエスト要約も残さない。Caddy は `output discard` でアクセスログを捨てる。

**注意**: `server.request_log.appenders: []` だけでは不十分だった。GraphHopper の `RouteResource` が INFO で `[dw-xx - POST /route] ... distance0: ...` を出す（座標は含まないが、IP と UA は含む）。本番では上記の WARN も入れる。

## 4. 経路速度（Step 4）

経路: 東京駅 `(35.681236, 139.767125)` → 大森・多摩川河口付近 `(35.588, 139.728)`。**13.32 km**（計画の「10km 程度」よりやや長い。実際の距離を記録する）。

方法:

- 各構成でサーバーを再起動し、最初の 1 回を **コールド**、続く 20 回を **ウォーム**として計測。
- p50/p95 は nearest-rank（20 標本の p95 は 19 番目）。
- 3 構成:
  1. カスタムモデルなし（プロファイルの `bike.json` のみ）
  2. 表面・滑らかさ・track_type の追加ペナルティ + **10 ポリゴン**（`priority 0.35`）
  3. 同 + **50 ポリゴン**（上限）
- ポリゴンは経路上に 60m 角で配置。ペナルティで経路が変わることは距離の増加で確認済み（13.32 → 14.08 → 14.42 km）。
- `points_encoded=false`、`instructions=true`、`locale=ja`。

| 構成 | コールド | p50 | p95 | 最小 / 最大 | 経路距離 | 応答サイズ (instructions あり / なし) | instructions なし p50 / p95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| なし | 1119.5 ms | 107.7 ms | 134.0 ms | 96.5 / 186.5 ms | 13.32 km | 9,535 B / 4,610 B | 94.6 / 108.9 ms |
| +10 ポリゴン | 1509.0 ms | 279.6 ms | 492.6 ms | 231.6 / 581.9 ms | 14.08 km | 13,416 B / 6,348 B | 256.7 / 303.7 ms |
| +50 ポリゴン | **2261.3 ms** | **758.0 ms** | **892.7 ms** | 603.3 / 948.5 ms | 14.42 km | 16,222 B / 7,485 B | 700.5 / 1087.0 ms |

**判定**: 50 ポリゴンの p95 **892.7 ms < 1.5 s** で合格。10 ポリゴンは p95 492.6 ms。ポリゴン数が 5 倍になると p95 は約 1.8 倍（493 → 893 ms）で、50 個でも余裕がある。

**コールド**: 50 ポリゴンの初回は **2261.3 ms** で 1.5 秒を超える。JVM/JIT の暖機と最初の経路探索のコスト。デプロイ直後にダミー経路を 1 回投げて暖機するか、最初の 1 リクエストだけ遅いことを許容する。ウォーム後の p95 は 0.89 秒。

**応答サイズ**: `points_encoded=false` + instructions ありで 9.5〜16.2 KB、instructions なしで 4.6〜7.5 KB。50 ポリゴンでも 16 KB 程度で、モバイル回線では問題にならない。

## 5. 経路品質（Step 5）

比較は 4 段階:

- **stock**: カスタムモデルなし（`bike.json` のみ）。
- **stock_rules**: 空のカスタムモデル（`{"priority": []}`）。マージ挙動の対照。
- **comfort**: 設計 §5.3 の追加ルール（surface 0.5 / smoothness 0.3 / track_type 0.4）のみ。
- **area**: comfort + 対象区間のポリゴン（`priority 0.35`、通れないは 0.15 / 0.0）。

| ケース | 経路 | stock | comfort | area 適用後 | 判定 |
|---|---|---|---:|---:|---|---|
| 河川敷 | 砧公園付近の多摩川サイクリングロード | 1,947.9 m / 414.8 s | 同左 | 0.35 でも同左 | 最初から河川敷を選択。ペナルティしても代替がなく変わらない。 |
| 国道沿い | 笹塚→烏山（甲州街道） | 6,175.9 m / 1287.4 s | 同左 | **6,331.9 m / 1345.5 s**（+156.0 m, +58.1 s） | 甲州街道から観音通り・環七通り・羽根木通りへ。**変化**。 |
| 未舗装 | 砧公園西側の dirt 路を横切る | 774.5 m / 321.2 s、dirt **114 m** | **856.8 m / 351.1 s、dirt 0 m**（+82.3 m, +30.0 s） | 0.0 で 1,263.3 m（別経路） | surface ルールで未舗装を完全に回避。**期待どおり**。 |
| 通れない | 渋谷→赤坂（六本木通り方面） | 4,680.9 m / 1088.0 s | 同左 | **4,431.3 m / 1050.0 s**（-249.6 m, -38.0 s） | 高樹町通り・霞ケ関渋谷線へ。0.15 と 0.0 が同じ経路。**変化**。 |
| 橋のみ | 田園調布→川崎（丸子橋） | 1,169.3 m / 238.7 s | 同左 | 0.15: **2,230.3 m / 462.6 s**（+1061.0 m, +223.9 s）<br>0.0: **1,930.5 m / 402.6 s**（+761.2 m, +163.9 s） | 別の橋へ迂回。経路失敗なし。**変化**。 |

補足:

- **stock と stock_rules は全ケースで完全一致**。つまりリクエストのカスタムモデルはプロファイルの `bike.json` と**マージ**される。`bike.json` のルールをリクエストに写すと二重適用になり、経路が変わる（例: 未舗装ケースで stock 786m → 写した場合 1,395m）。**Worker の `buildCustomModel` は追加ルールだけを送ること。**
- 通れないの 0.15 と 0.0 が同じ経路になったのは、0.15 でも 85% の減点で代替経路が選ばれたため。弱い報告でも経路が変わることを示す。ただし、これはこの 1 ケースの結果で、すべての道路で同じとは限らない。
- 河川敷ケースは、stock がすでに `多摩川サイクリングロード` を選んでいる（paved 1,776m / gravel 53m / missing 119m）。設計の「快適な道を選ぶ」は満たしている。ペナルティしても代替がないため経路は変わらない。
- 表面タグの `missing` は多い（国道ケースで 3,786m）。日本の OSM は surface/smoothness が疎で、タグ由来の快適さは補助的にしか効かない。報告データ（エリア）が主、という設計 §5.3 の位置づけを裏付ける。

**判定**: 未舗装（dirt 114m → 0m）と通れない（経路変更）の 2 ケースが期待どおり。国道沿いと橋も変化。**合格**。

品質ケースの座標（`[lon, lat]`）:

| ケース | from | to | エリア |
|---|---|---|---|
| 河川敷 | `[139.6188682, 35.6161775]` | `[139.6012463, 35.6190760]` | comfort 経路の中点に 140m 角、0.35 |
| 国道沿い | `[139.6680, 35.6750]` | `[139.6150, 35.6650]` | comfort 経路の中点に 140m 角、0.35 |
| 未舗装 | `[139.6164843, 35.6291634]` | `[139.6189666, 35.6329631]` | stock の dirt 区間に幅 60m の帯、0.0 |
| 通れない | `[139.7016, 35.6580]` | `[139.7360, 35.6720]` | comfort 経路の中点に 140m 角、0.15 / 0.0 |
| 橋のみ | `[139.6640, 35.5850]` | `[139.6680, 35.5780]` | comfort 経路の中点に 450m 角、0.15 / 0.0 |

未舗装の from/to は、dirt 路の両端から垂直に 30m ずらして舗装路側に置いたもの。これで stock は dirt 路を横切り、comfort は迂回する。

## 6. タイル提供元（Step 6）

比較条件: Android の MapLibre Native で表示できるか、アプリ利用とキャッシュ（先読み）が規約上認められているか、月 1 万タイルの費用、出典表示、オフライン可否。

### MapTiler

- Android / MapLibre: MapLibre GL Native Android の手順あり（<https://docs.maptiler.com/maplibre-gl-native-android>）。
- 価格（<https://www.maptiler.com/cloud/pricing/>）: Free は **100,000 API requests/月**（5,000 sessions/月）、**非商用のみ**。Flex は **$30/月**で **500,000 requests/月**、超過 $0.15/1,000 requests。月 1 万タイルは Free の枠内だが非商用なので、商用は **$30/月**。
- キャッシュ（<https://www.maptiler.com/terms/cloud>）:
  - 許可: 「End-user Device Caching. Results of requests can be stored in a temporary personal cache (browser cache, mobile app cache, etc.) for use by a single end-user only.」
  - 禁止: 「Bulk Downloading. ... it is prohibited to batch or excessive bulk download of map tiles or otherwise use the Service beyond the limits of these Terms.」
  - サーバー側キャッシュも禁止（「Server-side Proxy & Caching」）。
  - → **経路周辺の先読みは不可**。端末の一時キャッシュのみ。オフライン用の一括ダウンロードも不可。
- 出典: `© MapTiler` + `© OpenStreetMap contributors`。Free はロゴも必要（<https://docs.maptiler.com/guides/map-design/attribution/add-attribution>）。
- オフライン: 一時キャッシュの範囲のみ。先読み・オフラインパックは規約上できない。

### Stadia Maps

- Android / MapLibre: MapLibre Native の Android クイックスタートあり（<https://docs.stadiamaps.com/native-multiplatform/maplibre-gl-native/>）。
- 価格（<https://stadiamaps.com/pricing/>）: Free は **200,000 credits/月**、**商用利用不可**。Starter は **$20/月**で **1,000,000 credits/月**、超過 3¢/1,000 credits。標準ベクタータイルは **1 credit/tile**。月 1 万タイルは **Starter $20/月**。
- キャッシュ（<https://stadiamaps.com/terms-of-service/>）:
  - 「bulk downloading of data, except for the purpose of caching small amounts of data for offline use in a mobile application, **not to exceed 100MB cached at a time per device**」
  - 「proxying or caching access to our Services in any way, except for the above exception ... or standard client-side caching (server-side caching is prohibited)」
  - FAQ（<https://stadiamaps.com/faqs>）: 「With an active subscription you may cache up to 100 MB of tiles per device」。
  - → **100MB/端末まで先読み・オフラインキャッシュ可**。それを超える一括ダウンロードとサーバー側キャッシュは不可。
- 出典: `© Stadia Maps` `© OpenMapTiles` `© OpenStreetMap`（<https://docs.stadiamaps.com/attribution/>）。
- オフライン: 100MB/端末まで。経路周辺の先読みはこの範囲に収めれば可。

### Protomaps PMTiles on Cloudflare R2

- Android / MapLibre: MapLibre Android **11.7.0 以降**が `pmtiles://https://`（リモート）と `pmtiles://file://`（端末内）に対応（<https://www.maplibre.org/maplibre-native/android/examples/data/PMTiles>）。
- 重要: 同じページに「**PMTiles sources do not support offline pack downloads or caching.**」とある。部分的なオフラインパックは作れない。完全オフラインにするなら、PMTiles アーカイブ全体を端末に置いて `file://` で読む。
- 費用（<https://developers.cloudflare.com/r2/pricing/>）: ストレージ $0.015/GB-month、Class B（GET/range）$0.36/百万、**egress 無料**。無料枠は 10GB-month、Class B 1,000 万/月。月 1 万タイルは無料枠内で **$0**。関東の PMTiles は 1〜3GB [推定] で、これも 10GB の無料枠内 [推定]。ビルドと更新の計算資源は別。
- 出典: ODbL の Produced Work。`© OpenStreetMap`（リンク付き）が必要（<https://protomaps.com/legal>）。
- 注意: Protomaps の Terms of Use には「use the Site for 'Real Time Navigation', i.e. using location data from the Site to produce dynamic maps ... provide directions ... for real-time, turn-by-turn navigation」を禁止する条項がある（<https://protomaps.com/legal>）。自前 R2 に置いた ODbL データにはサイト利用規約が及ばない可能性が高いが、**ナビアプリでの利用は法務確認が必要**。このスパイクでは採用を確定しない。
- オフライン: アーカイブ全体を同梱・ダウンロードすれば可。MapLibre の PMTiles オフラインパック機能はない。

### タイルの判定

**Stadia Maps Starter（$20/月）を採用。**

理由:

1. Android の MapLibre Native 公式手順があり、アプリ利用が明確に許可されている。
2. 商用利用が $20/月で、月 1 万タイルは 1M credits に余裕で収まる。
3. **100MB/端末までのキャッシュが明示的に許可**されている。設計 §7.2 の「走行前に経路周辺を先読み」は、この上限内のキャッシュとしてなら維持できる。
4. MapTiler は $30/月で先読み（bulk download）が禁止。Protomaps は最安だが、運用負荷と PMTiles のオフラインパック非対応、利用規約の「Real Time Navigation」条項の確認が必要。

**設計への変更**: §7.2 の先読みは「100MB/端末を上限に、経路周辺のキャッシュのみ」。サーバー側でタイルをキャッシュ・プロキシしない。100MB を超える広域先読みはしない。MapTiler を選ぶ場合は先読みを落として「端末の一時キャッシュのみ」にする。

## 7. VPS 費用（16GB RAM）

実際には借りていない。公開価格の引用のみ。

| 提供元 / プラン | リージョン | 時間単価 | 月額 | 備考 |
|---|---|---:|---:|---|
| さくらのVPS 16GB | 東京 / 大阪 / 石狩 | 時間課金なし | **12,100 円/月**（年額 145,200 円の月額換算） | 8 vCPU、16GB、SSD 800GB、SLA 対応。年払いの月額換算。月払いは別価格。 |
| Hetzner CPX42 | EU (NBG1/HEL1) | **€0.0953/h** | **€59.49/月** | 8 vCPU AMD、16GB、320GB NVMe、20TB トラフィック。VAT 別。 |
| Hetzner CPX42 | シンガポール (SIN1) | ページ上は月額のみ | **€93.99/月** | 8 vCPU、16GB、320GB NVMe、3TB トラフィック。VAT 別。 |

出典: さくら <https://vps.sakura.ad.jp/specification/>、Hetzner <https://www.hetzner.com/cloud/regular-performance/>。Vultr はボット保護で公開ページを取得できなかったため比較に使っていない。

**推奨**: 日本向けなら **さくらのVPS 東京 16GB（12,100 円/月換算）**。レイテンシと価格の両面で Hetzner シンガポール（€93.99/月）より有利。測定ピークはインポート 5.1GiB、サーバー 1.4GiB なので、16GB は余裕がある。8GB でも足りる可能性は高い [推定] が、週次再インポートとグラフ差し替えの余裕を考えると 16GB を推す。

## 8. 判定

計画の判定条件に対する合否:

- **関東グラフが16GBで動く**: 合格。ピーク RSS 5.10GiB、スワップ 0。16GB VPS で余裕。
- **ポリゴン50個つき10km級経路の p95 < 1.5秒**: 合格。13.3km 経路で p95 892.7ms。コールドは 2261.3ms なので暖機が必要。
- **Step 5 で未舗装と通れないの2ケース以上が期待どおり変わる**: 合格。未舗装は dirt 114m → 0m、通れないは経路変更。国道沿い・橋も変化。
- **タイルが Android MapLibre・アプリ利用・キャッシュ規約を満たす**: Stadia Maps Starter で合格。先読みは 100MB/端末のキャッシュのみに制限。

## 9. Phase 2 の構成案

**構成**: Worker `/api/nav/route` → 非公開 GraphHopper 11.1（さくらのVPS 東京 16GB）→ 応答をそのまま返す。

- GraphHopper は `bike` プロファイル、`ch.disable=true`、CH/LM なし。関東グラフ 328MB、インポート 83 秒、定常 RSS 0.65GiB。
- Worker は `from`/`to`/`vias` と `personal_avoid` を受け、D1 の報告からエリアを組み立てる。**カスタムモデルは追加ルールだけ**（surface/smoothness/track_type + `in_areaN`）。`bike.json` を写さない（マージされるため二重適用になる）。
- 最大 50 エリア、`priority` は設計 §5.1 の係数。`points_encoded=false`、`instructions=true`。
- GraphHopper はインターネットに直接公開しない。Caddy/nginx で `access_log off` / `output discard`、GraphHopper は `request_log.appenders: []` + `RouteResource` WARN。Worker からの Bearer トークンと送信元制限。
- デプロイ後にダミー経路で暖機（コールド 2.26 秒対策）。ウォーム p95 0.89 秒。
- 週次で関東 PBF を再インポートし、グラフを差し替える（83 秒 + 起動 2 秒）。更新中は旧グラフで応答し、差し替え後に切り替える。
- タイルは Stadia Maps Starter（$20/月）。先読みは 100MB/端末上限のキャッシュのみ。出典 `© Stadia Maps © OpenMapTiles © OpenStreetMap`。

**やらない場合の代替**: GraphHopper を立てず、既存の `GET /api/route`（OSRM）を Android ナビの経路取得に使い続ける。コミュニティ報告による減点・エリア回避は行わず、OSM の bike プロファイルが返す経路をそのまま案内する。サーバー運用・週次インポート・16GB VPS の費用はゼロになるが、「通りやすさ」という差別化と、通れない報告を避ける経路選択は失われる。Phase 2 以降を止める判断はこの代替になる。

## 10. 設計への反映（変更点）

1. **`buildCustomModel` は追加ルールだけを送る**。GraphHopper はリクエストのカスタムモデルをプロファイルの `bike.json` とマージする。`bike.json` のルールを写すと二重適用になり、経路が変わる（未舗装ケースで 786m → 1,395m）。設計 §9 の実装注意として明記する。
2. **先読みは 100MB/端末まで**（Stadia Maps の規約）。サーバー側のタイルキャッシュ・プロキシはしない。設計 §7.2 を「キャッシュのみ、100MB 上限」に変更する。
3. **コールド対策**: 50 エリアの初回は 2.26 秒。デプロイ後の暖機を運用に入れる。p95 の判定には影響しない。
4. **通れないの弱い係数**: 0.15 でもこのケースでは経路が変わった。設計 §5.1 の係数は変更しない。ただし 1 ケースの結果なので、Phase 5 で実データで再確認する。
5. **表面タグは補助**: 国道ケースで 3,786m が `missing`。タグ由来の快適さだけでは不足し、報告エリアが主になる。設計 §5.3 の位置づけどおり。

## 11. 測れなかったもの

- **12m バッファが並行道路を巻き込むか**: 未測定。道路中心線の間隔を解析する必要があり、Step 5 の 5 ケースとは別の作業。設計 §15 の未決として残す。今回のエリアは手作りの矩形・帯で、12m バッファそのものではない。
- **全国グラフ**: 未測定。関東のみ。全国はインポート時間・メモリ・ディスクが数倍になる [推定]。関東 500.9MiB でピーク 5.1GiB なので、全国 2.58GB では 16GB に収まらない可能性がある [推定]。全国展開は別途計測が必要。
- **同時リクエスト**: 未測定。20 回は逐次。並列負荷・スループット・レイテンシの裾は測っていない。
- **VPS 実機**: 未測定（オーナー決定で借りていない）。価格は引用、挙動はローカル。VPS の CPU 性能・ディスク IO・ネットワークはこのマシンと異なる。
- **タイルの実機表示**: 未測定。MapTiler / Stadia / Protomaps のドキュメントで対応を確認しただけで、Android 実機で描画・先読み・オフラインは試していない。
- **長時間の安定性**: 未測定。メモリリーク・GC 停止・週次更新の切り替えは試していない。
- **OSM タグの全国的な充足率**: 5 ケースのみ。日本の surface/smoothness の欠損率は地域差が大きい。

## 12. 再現に使った設定（抜粋）

GraphHopper `config.yml`（重要部分）:

```yaml
graphhopper:
  datareader.file: kanto-latest.osm.pbf
  graph.location: graph-kanto
  profiles:
    - name: bike
      custom_model_files: [bike.json]
  profiles_ch: []
  profiles_lm: []
  graph.encoded_values: bike_access, bike_average_speed, bike_priority, bike_road_access, roundabout, road_class, surface, smoothness, track_type, mtb_rating, hike_rating, country
  import.osm.ignored_highways: motorway,motorway_link
  graph.dataaccess.default_type: RAM_STORE

server:
  application_connectors:
  - type: http
    port: 8989
    bind_host: 127.0.0.1
  request_log:
    appenders: []
  admin_connectors:
  - type: http
    port: 8990
    bind_host: 127.0.0.1

logging:
  appenders:
    - type: console
      time_zone: UTC
      log_format: "%d{yyyy-MM-dd HH:mm:ss.SSS} [%thread] %-5level %logger{36} - %msg%n"
  loggers:
    "com.graphhopper":
      level: INFO
    "com.graphhopper.resources.RouteResource":
      level: WARN
```

リクエストの追加カスタムモデル（Phase 2 の形）:

```json
{
  "priority": [
    { "if": "surface == GRAVEL || surface == DIRT || surface == GRASS || surface == SAND || surface == UNPAVED", "multiply_by": 0.5 },
    { "if": "smoothness == BAD || smoothness == VERY_BAD || smoothness == IMPASSABLE", "multiply_by": 0.3 },
    { "if": "track_type == GRADE4 || track_type == GRADE5", "multiply_by": 0.4 },
    { "if": "in_area0", "multiply_by": 0.35 }
  ],
  "areas": {
    "type": "FeatureCollection",
    "features": [
      {
        "type": "Feature",
        "id": "area0",
        "properties": {},
        "geometry": { "type": "Polygon", "coordinates": [[[139.70,35.66],[139.71,35.66],[139.71,35.67],[139.70,35.67],[139.70,35.66]]] }
      }
    ]
  }
}
```

`bike.json` の priority/speed は書かない。プロファイル側で適用され、リクエスト側とマージされる。

## 付録: 生の計測値

- `bench-none.json`: cold 1119.5ms, p50 107.7, p95 134.0, distance 13320.5m
- `bench-areas10.json`: cold 1509.0ms, p50 279.6, p95 492.6, distance 14084.7m
- `bench-areas50.json`: cold 2261.3ms, p50 758.0, p95 892.7, distance 14415.5m
- インポート: 82.97s, max RSS 5,352,112 KB, graph 328MB
- サーバー: 起動 2s, リクエスト前 RSS 684,064 KB, 50 エリア負荷後ピーク 1,428,368 KB

PBF・グラフ・jar・計測スクリプトはスパイク終了時に削除済み。この md だけを残す。
