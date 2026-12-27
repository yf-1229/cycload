# 🚲 Cycload – サイクリスト向け自転車通行困難マップ

サイクリスト向けに、自転車が通りにくい道を走りにくさ（快適・注意・避けたい・押し歩き・通れない）と理由付きで共有できる Web アプリです。
投稿されたデータは OpenStreetMap 上に色付きの線やマーカーで表示されます。

**公開ページ（Cloudflare Workers）**: https://cycload.branchead.com/

---

## 機能

| 機能 | 詳細 |
|------|------|
| 📍 道路の報告 | 地図上で始点・終点に加えて中間点も選択し、道路形状に沿った線とマーカーを投稿 |
| 🗺️ OpenStreetMap 表示 | MapLibre GL JS + OpenFreeMap のベクター地図（出典: © OpenStreetMap contributors） |
| 🖊️ ルート作成 | 通りたい道に沿ってポイントを追加・ドラッグ・削除し、自転車ルーターで道路に沿った線に補正してGPX保存。出発・到着の2点では「別ルートも見る（2案）」で大通り優先／裏道優先／おすすめを好みで比較でき、Cycloadの走りにくさ報告との重なりと大通り率（番号付き道路の割合）を表示。完成画面には経路上に残っている報告の内訳も出ます |
| 📲 Androidナビ（開発中） | Webで作ったルートを「アプリでナビ」でAndroidアプリに渡し、報告を避けた経路で音声案内します（`android/`、`POST /api/nav/route`）。実機リリースは設計書のフェーズ3以降 |
| 🚲 自転車レーン参照（開発中 β） | 凡例 →「詳しく」→「開発中」でONにすると狭い範囲だけOSMの自転車レーン・専用道を参考表示。投稿データとは別レイヤー（DB保存なし、出典表示あり）。ズーム14以上・狭域のみ |
| 🧮 走りにくさの集約 | 快適〜通れないの5段階と、段差・砂利・急坂などの理由を表示 |
| 🕓 鮮度・カバレッジ | ポップアップに「最終確認: ○日前」を表示（確認は30日で失効）。凡例 →「詳しく」→「開発中」の「通報カバレッジ」で、読み込み済みの通報がある約1.1km角のセルを濃淡で確認できます |
| 🤖 Jev意味解析 | 文章のある投稿時に道路状況の意味的な特徴量をWorkers AIで一度だけ解析し、D1へキャッシュ |
| ♡ 役に立った | 便利情報を1端末/IPにつき1回評価。評価数に応じて地図上の印を大きく表示 |
| 🚩 通報・管理 | 虚偽情報を通報し、`/admin/` で公開維持・非表示・削除 |
| 🎨 マップ中心のUI | 初めてでも迷わない案内と、スマホ向けの投稿導線 |
| 🔒 投稿の迷惑対策 | API利用時は道路・便利情報の投稿時に hCaptcha をサーバー検証 |
| ✓ 利用者確認 | 日本国内から投稿・確認でき、3人の確認で確認済みに昇格 |

---

## 技術スタック

- **フロントエンド**: React 18 + TypeScript + Vite（`strict`、`npm run typecheck` でフロント/Worker両方を検査）
- **地図**: MapLibre GL JS + OpenFreeMap（スタイルURLは `/api/health` の `features.map_style_url`）
- **道路データ**: Overpass API（公開エンドポイント）
- **バックエンド**: Cloudflare Workers（TypeScript）+ D1 + Workers AI（TypeSafe Jev）
- **ホスティング**: Cloudflare Workers（静的アセット、カスタムドメイン `cycload.branchead.com`。デプロイは手動 — GitHub Actions での自動デプロイは廃止済み）
- **Androidナビ（開発中）**: Kotlin Multiplatform（`android/`）。ナビ中核は純Kotlin。ナビ経路は `POST /api/nav/route` の既定モード（OSRM alternatives + サーバー側スコアリング）で取得
- **GraphHopper（任意モード・未構築）**: `POST /api/nav/route` は既定で OSRM（`NAV_ROUTER_MODE=osrm`）を使い、`NAV_ROUTER_MODE=graphhopper`（またはリクエストの `?router=graphhopper`）で非公開の GraphHopper を任意に選択できる。本番 GraphHopper は未構築（[#38](https://github.com/yf-1229/cycload/issues/38)）。任意モード用の手順書は `docs/ops/graphhopper.md`

---

## ローカルで動かす

```bash
git clone https://github.com/yf-1229/cycload.git
cd cycload
npm install
npm run dev        # .env は任意（上書き用）。無い場合は開発サーバーもデモモード
```

`.env` は任意です。開発サーバー（`npm run dev`）で `VITE_API_ENDPOINT` を設定しない場合は **デモモード（localStorage）** で動作し、hCaptcha 検証もスキップされます。本番ビルド（`npm run build`）では未設定時に `https://cycload.branchead.com`（Worker と同一オリジン）がデフォルトになるため、`.env` 無しでも本番デプロイできます。`VITE_API_ENDPOINT=demo` を設定すると、本番ビルドでも強制的にデモモードになります。hCaptcha のサイトキーはビルド時変数ではなく、Worker の `/api/health`（`features.hcaptcha_site_key`）から実行時に取得します。
---

## Cloudflare バックエンドのセットアップ（本番利用）

### 1. Cloudflare アカウント作成

[Cloudflare](https://dash.cloudflare.com/sign-up) で無料アカウントを作成します。

### 2. Wrangler のインストール

```bash
npm install -g wrangler
wrangler login
```

### 3. D1 データベース作成

```bash
cd worker
wrangler d1 create cycload-db
```

出力された `database_id` を `worker/wrangler.toml` に記載してください。

### 4. D1 マイグレーション実行

```bash
wrangler d1 migrations list cycload-db --remote
wrangler d1 migrations apply cycload-db --remote
```

### 5. Worker のデプロイ

```bash
wrangler deploy --dry-run
wrangler deploy
```

出力された Worker URL（例: `https://cycload-api.xxx.workers.dev`）を控えておきます。

### 6. シークレットの設定

```bash
wrangler secret put HCAPTCHA_SECRET
# hCaptcha secret key
wrangler secret put HCAPTCHA_SITE_KEY
# hCaptcha sitekey（公開値）。フロントエンドは /api/health の features.hcaptcha_site_key として実行時に取得する（ビルド時の VITE_HCAPTCHA_SITE_KEY があればそれを優先）
wrangler secret put IP_HASH_SECRET
# HMAC専用の十分に長いランダム値を入力
wrangler secret put ADMIN_SESSION_SECRET
# 管理セッションCookieとログインコードのハッシュに使うHMAC鍵。ローテーションで全セッション失効
wrangler secret put ADMIN_EMAIL
# /admin/ に入れる唯一のメールアドレス。複数指定はカンマ区切り
wrangler secret put RESEND_API_KEY
# ログインコードの送信に使うResendのAPIキー
wrangler secret put MAIL_FROM
# Resendで検証済みの送信元。例: no-reply@branchead.com
wrangler secret put ALLOWED_ORIGINS
# カンマ区切りの許可Origin。例: https://cycload.branchead.com,http://localhost:5173
```

管理画面のログインは、`ADMIN_EMAIL` 宛に届く6桁のワンタイムコードです（共有の管理者トークンも
外部ログインも使いません）。`/admin/login` でコードを送信し、10分以内に入力すると8時間の
セッションCookieが発行されます。コードは1回だけ有効で、5回間違えるとそのコードは失効します。
未ログインで `/admin` を開くと403です。コードの送信には Resend（`api.resend.com`）を使うので、
送信ドメインの検証と `MAIL_FROM` の設定が必要です。

`[ai]` binding は設定済みです。Jev解析に追加のAPIキーやnpmパッケージは不要です。Workers AIを含めてローカル確認する場合は `worker/` で `wrangler dev --remote` を使ってください。

### 7. ビルド時の環境変数（任意）

`.env` は必須ではありません（上書き用）。`cp .env.example .env` でコピーしてから編集してください。無くてもビルド・デプロイできます:

- `VITE_API_ENDPOINT` — 未設定の本番ビルドは `https://cycload.branchead.com` をデフォルトとします。`demo` に設定するとデモモード（localStorage のみ・hCaptcha スキップ）を強制できます。開発サーバーでは未設定時はデモモードです。
- `VITE_HCAPTCHA_SITE_KEY` — 設定不要です。サイトキーは Worker の `/api/health` が返す `features.hcaptcha_site_key` から実行時に取得します（設定した場合のみビルド時の値が優先されます）。
- `VITE_ROUTER_URL` や AdSense 関連の変数は `.env.example` を参照してください。

地図スタイルの取得元はビルド時の環境変数ではなく Worker の `/api/health` が返す
`features.map_style_url` です（既定: OpenFreeMap `liberty`）。提供元を変えるときは
Worker の `MAP_STYLE_URL` を更新し、フロントの再ビルドは不要です。

### 8. ビルド & デプロイ

フロントエンドと API は単一の Worker（`cycload-api`）でホストされます。`/api/*`（と `/admin/*`）は Worker コード、
それ以外は `dist/` の静的アセットとして配信されます。クライアント側ルーターは無いため、未知のパスには
`not_found_handling = "404-page"` によりブランドの 404 ページ（`public/404.html`）が実際の 404 ステータスで返ります
（SPA フォールバックはありません）。

```bash
cd ..
npm run build
cd worker
wrangler deploy
```

hCaptcha Dashboard のサイト設定では、公開するドメイン `https://cycload.branchead.com` をDomain Allowlistへ登録してください。

既存データの生IPを消去する `00005_privacy_and_rate_limits.sql` を含むため、Workerデプロイ前に必ずremote migrationを適用してください。Workerデプロイ時には、10分を超えた道路投稿用HMACを削除するCron Triggerも設定されます。

---

## Cloudflare Workers へのデプロイ

フロントエンド（`dist/`）と API はどちらも単一の Worker `cycload-api` としてホストされ、カスタムドメイン `cycload.branchead.com` が接続されます（`worker/wrangler.toml` で定義）。

1. Cloudflare アカウントに `branchead.com` ゾーンを追加済みであること
2. `npm run build` 後に `worker/` で `wrangler deploy`（GitHub Actions での自動デプロイは廃止済み）

> 本番ビルドは `VITE_API_ENDPOINT` 未設定でも `https://cycload.branchead.com` をデフォルトで使うため、`.env` 無しでデプロイできます。デモモード（localStorage のみ）で動かしたい場合は `VITE_API_ENDPOINT=demo` を設定してください（開発サーバーは未設定時デモモード）。

---

## 使い方（利用者向け）

地図の操作手順は [docs/usage.md](docs/usage.md) にまとめています（道路・場所の投稿、投稿の確認、
ルート作成とGPX/共有、地図の凡例、うまく動かないとき、お問い合わせ先）。
このREADMEは開発・運用手順です。

---

## ライセンス

MIT

ブランド利用の認証方針: https://github.com/yf-1229/branchead/blob/main/series/AUTH.md
