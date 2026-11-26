# GraphHopper 本番運用（関東・非公開）

> **状態: 未構築。** この文書は、VPS を契約した後・サーバーを失った後に、コピペで同じ状態へ戻すための手順書である。VPS・DNS・Cloudflare Tunnel・Worker のシークレットはまだ作成していない（issue #38 は未完了のまま）。
>
> 数値はすべてスパイク実測（`docs/superpowers/specs/2026-11-01-router-spike-results.md`）。関東インポート **83 秒**、ピーク RSS **5.10 GiB**、グラフ **328 MB**、50 ポリゴン付き p95 **892.7 ms**、コールド **2261.3 ms**、起動 2 秒、定常 RSS 0.65 GiB。

## 0. 前提と構成

| 項目 | 決定 |
|---|---|
| ホスト | さくらのVPS 16GB（東京）。8 vCPU / 16GB / SSD 800GB、月額換算 **12,100 円**（年額 145,200 円。出典 <https://vps.sakura.ad.jp/specification/>） |
| Java | OpenJDK **21**（Ubuntu 24.04 の `openjdk-21-jre-headless`） |
| GraphHopper | **11.1**（`graphhopper-web-11.1.jar`） |
| OSM | Geofabrik `kanto-latest.osm.pbf`（スパイク時 500.9 MiB） |
| プロファイル | 同梱 `bike.json`。CH/LM は作らない（`profiles_ch: []` / `profiles_lm: []`）。柔軟経路のみ＝リクエストごとに `ch.disable=true` |
| 範囲 | **関東のみ**。全国は需要が測れてから |

経路の流れ:

```
Android アプリ ──POST /api/nav/route──▶ Cloudflare Worker
                                          │ Bearer トークン、90回/分/IP・3000回/日/IP
                                          ▼
                                 Cloudflare Tunnel（公開ホスト名）
                                          ▼
                                 Caddy :8080（Bearer 不一致は 401、ログ破棄）
                                          ▼
                                 GraphHopper 127.0.0.1:8989（admin :8990）
```

**なぜ Caddy を挟むか**: Tunnel のホスト名自体は公開される。GraphHopper 11.1 に認証は無いので、`Authorization: Bearer` を検査する層が要る。検査しない構成にすると URL を知った誰でも 50 ポリゴンの重い経路を投げられる。スパイクでも Caddy を前段に置いて `output discard` でログを捨てている（スパイク §3）。

## 1. ホストの準備

```sh
# root
apt update && apt install -y openjdk-21-jre-headless caddy curl ca-certificates
# cloudflared は Cloudflare の apt リポジトリから（https://pkg.cloudflare.com/）
# メール通知用: msmtp-mta か mailutils + 既存の SMTP アカウント（§9）

useradd --system --create-home --home-dir /opt/graphhopper --shell /usr/sbin/nologin gh
install -d /opt/graphhopper/bin                       # root 所有: 実行する側と同じ所有者にしない
install -d -o gh -g gh /opt/graphhopper/{graph,pbf,logs}
install -d -o root -g gh -m 0750 /etc/graphhopper

curl -fsSL -o /opt/graphhopper/graphhopper-web-11.1.jar \
  https://repo1.maven.org/maven2/com/graphhopper/graphhopper-web/11.1/graphhopper-web-11.1.jar
chown gh:gh /opt/graphhopper/graphhopper-web-11.1.jar
```

## 2. `/etc/graphhopper/config.yml`

```yaml
graphhopper:
  datareader.file: /opt/graphhopper/pbf/kanto-latest.osm.pbf
  graph.location: /opt/graphhopper/graph/graph-current   # シンボリックリンク。§8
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
    appenders: []          # アクセスログなし（URL に座標が載る。設計書 §9.1）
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
    # RouteResource は 1 リクエストごとに POST /route・IP・UA・距離を INFO で出す。
    # 座標は出ないが、リクエスト単位の記録を残さないため WARN に落とす（設計書 §9.1）。
    "com.graphhopper.resources.RouteResource":
      level: WARN
```

- `graph.encoded_values` は **smoothness / surface / track_type / road_class を必ず含める**。Worker は設計書 §5.3 の快適さルール（surface 0.5 / smoothness 0.3 / track_type 0.4）をリクエストのカスタムモデルとして送り、この encoded value がインポートされていないと GraphHopper がそのルールを 400 で拒否する。
- `custom_model_files: [bike.json]` はプロファイル側。**Worker は追加ルールだけを送る**（プロファイルのルールを写すと二重適用になり、スパイクの未舗装ケースで 786m → 1,395m に変わった）。
- インポートは RAM_STORE。ディスクはグラフの保存とシンボリックリンクだけに使う。

## 3. 関東 PBF の取得とインポート

```sh
curl -fsSL -o /opt/graphhopper/pbf/kanto-latest.osm.pbf \
  https://download.geofabrik.de/asia/japan/kanto-latest.osm.pbf
# 破損検知（Geofabrik は .md5 を併設）
curl -fsSL https://download.geofabrik.de/asia/japan/kanto-latest.osm.pbf.md5 \
  | awk '{print $1"  /opt/graphhopper/pbf/kanto-latest.osm.pbf"}' | md5sum -c -

install -d -o gh -g gh /opt/graphhopper/graph/graph-kanto-$(date -u +%Y%m%d)
ln -sfn /opt/graphhopper/graph/graph-kanto-$(date -u +%Y%m%d) /opt/graphhopper/graph/graph-current

nice -n 10 runuser -u gh -- java -Xmx10g -XX:MaxMetaspaceSize=512m \
  -jar /opt/graphhopper/graphhopper-web-11.1.jar import /etc/graphhopper/config.yml
```

グラフはサービスと同じ `gh` 所有で作る（root で作ると週次更新と所有者が食い違う）。

期待値（スパイク実測、同一構成ではないため目安）: **83 秒 / ピーク RSS 5.10 GiB / グラフ 328 MB / swap 0**。16GB に他プロセスがあっても、ピーク 5.1GiB は 1/3 以下なので `-Xmx10g` で足りる（スパイクは空き 7.6GiB で `-Xmx9g` を使用）。週次更新中も同じ余裕が要る: 稼働中サーバー 1.4GiB + インポート 5.1GiB。

## 4. systemd

`/etc/graphhopper/graphhopper.env`:

```sh
JAVA_OPTS=-Xmx10g -XX:MaxMetaspaceSize=512m
```

`/etc/systemd/system/graphhopper.service` はこのリポジトリの `docs/ops/graphhopper.service` をそのまま置く。

```sh
install -m 0644 docs/ops/graphhopper.service /etc/systemd/system/graphhopper.service
install -m 0755 docs/ops/graphhopper-warmup.sh /opt/graphhopper/bin/graphhopper-warmup.sh
systemctl daemon-reload
systemctl enable --now graphhopper
curl -fsS http://127.0.0.1:8990/health && echo OK
```

## 5. 非公開化（Tunnel + Bearer）

トークンを 1 本作り、3 か所（Caddy・Worker の secret・記録）だけに置く。APK には入れない。

```sh
openssl rand -hex 32            # → GH_TOKEN として使う
```

### 5.1 Caddy（Bearer 検査・ログ破棄）

`/etc/caddy/gh.env`（root:root 0600）:

```sh
GH_TOKEN=<openssl rand -hex 32 の出力>
```

`/etc/systemd/system/caddy.service.d/gh-token.conf`:

```ini
[Service]
EnvironmentFile=/etc/caddy/gh.env
```

`/etc/caddy/Caddyfile`:

```caddyfile
:8080 {
	log {
		output discard
	}
	@unauthorized not header Authorization "Bearer {$GH_TOKEN}"
	respond @unauthorized 401
	reverse_proxy 127.0.0.1:8989
}
```

`{$GH_TOKEN}` は Caddy が設定を読む時点で環境変数から展開される。`systemctl daemon-reload && systemctl restart caddy`。

### 5.2 Cloudflare Tunnel

```sh
cloudflared tunnel create cycload-gh        # → <TUNNEL_ID>.json が /root/.cloudflared/ に出る
install -d -m 0700 /etc/cloudflared
install -m 0600 /root/.cloudflared/<TUNNEL_ID>.json /etc/cloudflared/<TUNNEL_ID>.json
install -m 0644 docs/ops/cloudflared-config.yml /etc/cloudflared/config.yml
$EDITOR /etc/cloudflared/config.yml          # tunnel: に TUNNEL_ID を書く
cloudflared tunnel route dns cycload-gh gh.branchead.com
cloudflared service install && systemctl enable --now cloudflared
```

`docs/ops/cloudflared-config.yml` の ingress は `http://127.0.0.1:8080`（Caddy）だけを指す。**GraphHopper の 8989 を直接指さない** — Bearer 検査を飛ばす穴になる。

### 5.3 Worker の向き先

```sh
cd worker
wrangler secret put NAV_ROUTER_URL     # https://gh.branchead.com
wrangler secret put NAV_ROUTER_TOKEN   # 上と同じ GH_TOKEN
```

`NAV_ROUTER_URL` はリクエストごとに `${NAV_ROUTER_URL}/route` として使われる（末尾スラッシュ可）。未設定なら `/api/nav/route` は 503 を返し、他の全ルートは動き続ける。

### 5.4 確認

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://gh.branchead.com/route \
  -H 'Content-Type: application/json' -d '{}'                        # 401（Bearer なし）
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://gh.branchead.com/route \
  -H "Authorization: Bearer $GH_TOKEN" -H 'Content-Type: application/json' \
  -d '{"points":[[139.767125,35.681236],[139.728,35.588]],"profile":"bike","ch.disable":true,"points_encoded":false}'
                                                                      # 200
```

Worker 経由:

```sh
curl -s -X POST https://cycload.branchead.com/api/nav/route \
  -H 'Content-Type: application/json' \
  -d '{"from":[35.681236,139.767125],"to":[35.588,139.728],"profile":"bike"}' | head -c 200
```

## 6. ログに座標を残さない（設計書 §9.1）

| 場所 | 設定 | 何を防ぐか |
|---|---|---|
| GraphHopper アクセスログ | `server.request_log.appenders: []` | `/route` の URL に載る座標 |
| GraphHopper リクエスト要約 | `com.graphhopper.resources.RouteResource: WARN` | `POST /route` ごとの IP/UA/距離（`appenders: []` だけでは消えなかった） |
| Caddy | `log { output discard }` | リバースプロキシ側のアクセスログ |
| Worker | 既存: URL・body を出さない。失敗時も `message` / `error_name` / `upstreamStatus` のみ | Cloudflare のログ |

検証（スパイク §3 と同じ方法。既知の座標で 1 回投げてから探す）:

```sh
curl -s -o /dev/null -X POST http://127.0.0.1:8080/route \
  -H "Authorization: Bearer $GH_TOKEN" -H 'Content-Type: application/json' \
  -d '{"points":[[139.7654321,35.6876543],[139.766,35.688]],"profile":"bike","ch.disable":true,"points_encoded":false}'
journalctl -u graphhopper --since '-5 min' | grep -c '139\.765432' || true   # 0 が正
journalctl -u caddy --since '-5 min'       | grep -c '139\.765432' || true   # 0 が正
```

## 7. 暖機

コールド **2261.3 ms** は p95 判定（1.5 秒）を超える。JVM/JIT と最初の探索のコストなので、起動直後に代表経路を流す。`ExecStartPost` から `graphhopper-warmup.sh` を呼ぶ（unit に設定済み、`-` 付きなので暖機失敗でサービスは落ちない）。

- 待機: `/health`（8990）が返るまで最大 60 秒。
- 流す経路: 東京駅→大森 13.3km（スパイク §4 と同じ）、国道沿い（笹塚→烏山）、河川敷（砧公園付近）。スパイク §5 の品質ケースと同じ座標。
- 出力: 各リクエストの HTTP ステータスと所要 ms。ウォーム後は 100〜900 ms 台に収まる（50 ポリゴン負荷時 p95 892.7 ms）。

## 8. 週次更新（ダウンタイム約 2 秒）

```sh
install -m 0755 docs/ops/graphhopper-update.sh /opt/graphhopper/bin/graphhopper-update.sh
```

`docs/ops/graphhopper-update.sh` がやること:

1. `flock` で多重起動を防ぐ。
2. 空きディスクを確認（旧グラフ + 新グラフ + PBF で約 1.5GB 必要）。
3. 新しい PBF を `.tmp` に落とし、`.md5` で検証してから置き換える。
4. **稼働中のグラフには触らず**、`graph-kanto-<日付>` へインポート（83 秒、ピーク 5.10 GiB）。
5. 新グラフを別ポート（18989/18990）で一時起動し、`/health` と既知経路 1 本で検証。
6. `graph-current` シンボリックリンクを `mv -T` で原子的に差し替え、`systemctl restart graphhopper`。
7. 再起動後 `/health` を待つ。失敗したら旧グラフへ戻して再起動し、非 0 で終了する。
8. 古いグラフを 2 世代残して削除。

timer（`/etc/systemd/system/graphhopper-update.timer`）:

```ini
[Unit]
Description=Weekly kanto OSM re-import

[Timer]
OnCalendar=Mon 04:30
Persistent=true
RandomizedDelaySec=30m

[Install]
WantedBy=timers.target
```

```ini
# /etc/systemd/system/graphhopper-update.service
[Unit]
Description=Weekly kanto OSM re-import

[Service]
Type=oneshot
# root: the restart and the symlink swap need it; the java import drops to gh
# inside the script with runuser, so graph files stay owned by gh.
ExecStart=/opt/graphhopper/bin/graphhopper-update.sh
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
```

`systemctl enable --now graphhopper-update.timer`。04:30 なのは日本時間の深夜で利用が薄いため（`OnCalendar` はホストのローカル時刻）。

## 9. 死活監視（外部サービス契約なし）

1 分毎に `/health` を叩き、失敗したら systemd の unit を失敗させ、`OnFailure` でメールを 1 通送る。メールは既存の SMTP アカウント（msmtp）を使う — 監視 SaaS の契約は増やさない。

```sh
install -m 0755 docs/ops/graphhopper-healthcheck.sh /opt/graphhopper/bin/graphhopper-healthcheck.sh
```

```ini
# /etc/systemd/system/graphhopper-healthcheck.service
[Unit]
Description=GraphHopper health probe
OnFailure=graphhopper-alert@%n.service

[Service]
Type=oneshot
ExecStart=/opt/graphhopper/bin/graphhopper-healthcheck.sh
```

```ini
# /etc/systemd/system/graphhopper-healthcheck.timer
[Unit]
Description=Probe GraphHopper every minute

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min

[Install]
WantedBy=timers.target
```

```ini
# /etc/systemd/system/graphhopper-alert@.service
[Unit]
Description=Mail a failure notice for %i

[Service]
Type=oneshot
ExecStart=/bin/bash -c 'systemctl --no-pager --lines=30 status %i | mail -s "[cycload] %i failed on $(hostname)" ops@example.com'
```

`mail` は `msmtp-mta` 等で `/etc/msmtprc` を設定しておく。手元で 1 回 `echo test | mail -s test ops@example.com` を通してから timer を有効にする。

**落ちたときアプリ側で何が起きるか**: Worker は GraphHopper に届かない（タイムアウト・401・5xx・未設定のいずれでも）と **503 + `Retry-After: 15`** を返す。アプリは経路を保持したまま「ルートに戻ってください」の案内を続け、次の再試行（15 秒間隔・5 分間に 3 回まで）で自動再開する（設計書 §6.3）。経路は消えない。Worker は上流のエラー本文をそのまま返さない（座標が載り得るため）。

## 10. 復旧手順

| 症状 | 対応 |
|---|---|
| サービスが落ちている | `systemctl status graphhopper` → `journalctl -u graphhopper -n 100` → `systemctl restart graphhopper`。`/health` が返らなければ同じ表の「グラフ破損・インポート失敗」へ |
| グラフ破損・インポート失敗 | `ls -l /opt/graphhopper/graph/` で 1 つ前の `graph-kanto-<日付>` を確認 → `ln -sfn <旧> /opt/graphhopper/graph/graph-current.tmp && mv -T /opt/graphhopper/graph/graph-current.tmp /opt/graphhopper/graph/graph-current && systemctl restart graphhopper` |
| ディスク不足 | `du -sh /opt/graphhopper/graph/*` → 最古の `graph-kanto-*` を削除。必要なら PBF を消す（次回ダウンロード可） |
| トンネル経由で 401 | Caddy の `GH_TOKEN` と Worker の `NAV_ROUTER_TOKEN` の不一致。`grep GH_TOKEN /etc/caddy/gh.env`（root）と `wrangler secret list` を突き合わせ、片方を直して `systemctl restart caddy` |
| トンネル経由で 502/530 | `systemctl status cloudflared`、`journalctl -u cloudflared -n 50`。Tunnel の credentials と DNS ルートを確認 |
| 応答が遅い（>1.5s） | 暖機が走ったか（`journalctl -u graphhopper -g graphhopper-warmup`）、並行リクエストが重なっていないか。スパイクは逐次 20 回のみで並列は未測定 |
| ホスト全損 | この文書の §1〜§5 を新しい VPS で上から実行。PBF からインポートし直せば同じ状態に戻る（グラフのバックアップは不要） |

## 11. 検証チェックリスト

```sh
# 1. 起動とヘルス
systemctl is-active graphhopper caddy cloudflared
curl -fsS http://127.0.0.1:8990/health

# 2. Bearer（401 / 200）
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:8080/route \
  -H 'Content-Type: application/json' -d '{}'
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:8080/route \
  -H "Authorization: Bearer $GH_TOKEN" -H 'Content-Type: application/json' \
  -d '{"points":[[139.767125,35.681236],[139.728,35.588]],"profile":"bike","ch.disable":true,"points_encoded":false}'

# 3. 代表経路の所要時間（20 回、p95 は 19 番目）
for i in $(seq 20); do
  curl -s -o /dev/null -w '%{time_total}\n' -X POST http://127.0.0.1:8080/route \
    -H "Authorization: Bearer $GH_TOKEN" -H 'Content-Type: application/json' \
    -d '{"points":[[139.767125,35.681236],[139.728,35.588]],"profile":"bike","ch.disable":true,"points_encoded":false,"instructions":true}'
done | sort -n | sed -n '19p'      # 1.5 秒未満であること（スパイク p95 0.89 秒）
```

Worker 側の 4 分岐はテストで固定済み（`worker/index.test.js`: 未設定 503 / 上流 401・5xx / タイムアウト / `Retry-After`）。

## 12. 費用の記録と 3000 回/日/IP の按分

契約したら実額をここに書く（未契約のあいだは空欄のまま）。

| 項目 | 月額 | 根拠 / 実測日 |
|---|---|---|
| さくらのVPS 16GB 東京 | （記入） 円 | 公開価格は 12,100 円/月換算（年額 145,200 円） |
| ドメイン / DNS | 既存 | branchead.com の既存ゾーン |
| Cloudflare Tunnel | 0 円 | 無料枠 |
| 監視メール | 0 円 | 既存 SMTP |
| **合計** | **（記入） 円/月** | |

按分メモ:

- 上限は `route_requests` / `nav_daily_requests` により **IP あたり 3000 回/日**（＋90 回/分）。N 個の IP が上限まで使うと最大 `3000 × N` 回/日。
- スパイクの 50 ポリゴン付き 13.3km 経路は p95 **892.7 ms**（逐次）。1 日 3000 回は平均 **0.035 回/秒**、ピークを 10 倍見ても 0.35 回/秒で、8 vCPU の 1 台に余裕がある（**並列スループットは未測定**。混雑したらここを測る）。
- 費用を 1 リクエストに割ると: `月額 ÷ 30 ÷ 3000` ≒ **12,100 ÷ 90,000 = 0.134 円**（1 IP が日次上限を使い切った場合の上限単価）。実際の利用が少ないほど 1 回あたりは高くつくので、判断は「月額そのもの」で行い、この単価は「1 IP あたりの上限コスト」として記録する。
- 上限を緩める前に見るもの: 日次 3000 回に達した IP の数（`nav_daily_requests` を日付で数える）。達していなければ上限は効いていない。

## 13. やらないこと / 未決

- **全国グラフ**は未測定（関東 500.9 MiB でピーク 5.1 GiB。全国 2.58GB は 16GB に収まらない可能性がある）。関東のみで開始する。
- **並列リクエスト**は未測定（スパイクは逐次 20 回）。必要になったら同時 10 本で p95 を測る。
- **VPS 実機の挙動**（CPU 性能・ディスク IO・ネットワーク）は未測定。VPS 上で §11 を再実行して数値を置き換える。
- TLS は Tunnel が終端する。GraphHopper / Caddy は平文の loopback のみ。
- 関東の外の座標は経路が出ない（グラフ外）。アプリは失敗として扱い、経路を保持する。
