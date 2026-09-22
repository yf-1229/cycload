# 🚲 Cycload – 自転車通行困難マップ

自転車が通りにくい道を、走りにくさ（快適・注意・避けたい・押し歩き・通れない）と理由付きで共有できる Web アプリです。
投稿されたデータは OpenStreetMap 上に色付きの線やマーカーで表示されます。

**デモページ（GitHub Pages）**: https://yf-1229.github.io/cycload/

---

## 機能

| 機能 | 詳細 |
|------|------|
| 📍 道路の報告 | 地図上で始点・終点に加えて中間点も選択し、道路形状に沿った線とマーカーを投稿 |
| 🗺️ OpenStreetMap 表示 | Leaflet + OSM タイルを使ったインタラクティブマップ |
| 🧮 走りにくさの集約 | 快適〜通れないの5段階と、段差・砂利・急坂などの理由を表示 |
| 🤖 Jev意味解析 | 文章のある投稿時に道路状況の意味的な特徴量をWorkers AIで一度だけ解析し、D1へキャッシュ |
| ♡ 役に立った | 便利情報を1端末/IPにつき1回評価。評価数に応じて地図上の印を大きく表示 |
| 🚩 通報・管理 | 虚偽情報を通報し、`/cycload/admin/` で公開維持・非表示・削除 |
| 🎨 マップ中心のUI | 初めてでも迷わない案内と、スマホ向けの投稿導線 |
| 👤 アカウント | メール確認コードまたは Google でログインし、投稿履歴の確認・ログアウト・アカウント削除 |
| 🔒 登録制限 | メールでの新規登録時に hCaptcha をサーバー検証 |
| ✓ 利用者確認 | 日本国内から投稿・確認でき、3人の確認で確認済みに昇格 |

---

## 技術スタック

- **フロントエンド**: React 18 + Vite
- **地図**: react-leaflet / Leaflet + OpenStreetMap
- **道路データ**: Overpass API（公開エンドポイント）
- **バックエンド**: Cloudflare Workers + D1 + Workers AI（TypeSafe Jev）
- **ホスティング**: GitHub Pages（GitHub Actions で自動デプロイ）

---

## ローカルで動かす

```bash
git clone https://github.com/yf-1229/cycload.git
cd cycload
npm install
cp .env.example .env   # VITE_API_ENDPOINT は Worker デプロイ後に設定
npm run dev
```

`VITE_API_ENDPOINT` を設定しない場合は **デモモード（localStorage）** で動作します。hCaptcha 検証もスキップされます。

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

### 6. メール送信と Google ログインの設定

Cloudflare Dashboard の **Email Service > Email Sending** で送信ドメインを登録してください。Google Cloud Console では Web アプリの OAuth クライアントを作り、次の URL を承認済みリダイレクト URI に登録します。

```text
https://<Workerのホスト>/api/auth/google/callback
```

### 7. シークレットの設定

```bash
wrangler secret put HCAPTCHA_SECRET
# プロンプトが表示されるので secret key を入力
wrangler secret put HCAPTCHA_SITE_KEY
# GitHub Actions の VITE_HCAPTCHA_SITE_KEY と同じ sitekey を入力
wrangler secret put IP_HASH_SECRET
# HMAC専用の十分に長いランダム値を入力
wrangler secret put ADMIN_TOKEN
# /cycload/admin/ で使う管理者トークンを入力
wrangler secret put AUTH_SECRET
# セッション・確認コード用の十分に長いランダム値
wrangler secret put EMAIL_FROM
# Email Serviceで確認済みの送信元（例: noreply@example.com）
wrangler secret put GOOGLE_CLIENT_ID
wrangler secret put GOOGLE_CLIENT_SECRET
```

`worker/wrangler.toml` の `APP_URL` は公開先URLに合わせてください。

`[ai]` binding は設定済みです。Jev解析に追加のAPIキーやnpmパッケージは不要です。Workers AIを含めてローカル確認する場合は `worker/` で `wrangler dev --remote` を使ってください。

### 8. 環境変数の設定

`.env` ファイルを作成:

```env
VITE_API_ENDPOINT=https://cycload-api.xxx.workers.dev
VITE_HCAPTCHA_SITE_KEY=your-hcaptcha-site-key
# 任意: 別タイルプロバイダへ差し替える場合
VITE_TILE_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png
```

### 9. フロントエンドのビルド & デプロイ

```bash
cd ..
npm run build
git push    # GitHub Actions で自動デプロイ
```

GitHub Actions のビルド時には以下のシークレットを **Settings > Secrets and variables > Actions** に登録してください:

- `VITE_HCAPTCHA_SITE_KEY`（Secrets）
- `VITE_API_ENDPOINT`（Variables）
- `VITE_TILE_URL`（Variables・任意）

hCaptcha Dashboard のサイト設定では、公開するGitHub PagesドメインをDomain Allowlistへ登録してください。

既存データの生IPを消去する `00005_privacy_and_rate_limits.sql` を含むため、Workerデプロイ前に必ずremote migrationを適用してください。Workerデプロイ時には、10分を超えた道路投稿用HMACを削除するCron Triggerも設定されます。

---

## GitHub Pages へのデプロイ

1. リポジトリの **Settings > Pages** で Source を **GitHub Actions** に設定
2. `main` ブランチへの push で自動デプロイされます

> Cloudflare Worker を設定しない場合でも GitHub Pages のデモモード（localStorage）で動作します。

---

## 使い方

1. 地図を開く（東京を初期表示）
2. 右下の **道路を報告** ボタンをタップ
3. 報告したい区間の**始点**をクリックし、必要なら中間点も追加
4. **終点**を決めたら **完了** を押す
5. 未ログインの場合はメールまたは Google でログイン
6. **走りにくさ**と**気になる理由**を選択
7. **投稿する** を押す
8. 地図に未確認情報として表示され、別の2人が確認すると確認済みになります

---

## ライセンス

MIT
