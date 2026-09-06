# 🚲 Cycload – 自転車通行困難マップ

自転車が通りにくい道を写真・位置情報・通りにくい度（1〜10）付きで誰でも投稿できる Web アプリです。
投稿されたデータは OpenStreetMap 上に色付きの線やマーカーで表示されます。

**デモページ（GitHub Pages）**: https://yf-1229.github.io/cycload/

---

## 機能

| 機能 | 詳細 |
|------|------|
| 📍 道路の報告 | 地図上で始点・終点に加えて中間点も選択し、道路形状に沿った線とマーカーを投稿 |
| 🗺️ OpenStreetMap 表示 | Leaflet + OSM タイルを使ったインタラクティブマップ |
| 🧮 難易度の平均化 | 同一区間の報告は平均値を表示。最近平均との差が大きい場合は過去分を使用しない |
| ♡ 役に立った | 便利情報を1端末/IPにつき1回評価。評価数に応じて地図上の印を大きく表示 |
| 🚩 通報・管理 | 虚偽情報を通報し、`/cycload/admin/` で公開維持・非表示・削除 |
| 🎨 モノクロテーマ | UI 全体を白黒配色に統一 |
| 🔒 投稿制限 | hCaptcha ウィジェット認証 + Cloudflare Workers 経由のサーバー検証 |
| 🧠 写真の事前判定 | 写真が道路風景かを判定する API のベースを用意（任意設定） |

---

## 技術スタック

- **フロントエンド**: React 18 + Vite
- **地図**: react-leaflet / Leaflet + OpenStreetMap
- **道路データ**: Overpass API（公開エンドポイント）
- **バックエンド**: Cloudflare Workers + D1 + R2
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
wrangler d1 create cycload-db
```

出力された `database_id` を `worker/wrangler.toml` に記載してください。

### 4. D1 マイグレーション実行

```bash
wrangler d1 migrations apply cycload-db
```

### 5. R2 バケット作成

```bash
wrangler r2 bucket create cycload-photos
```

### 6. Worker のデプロイ

```bash
wrangler deploy
```

出力された Worker URL（例: `https://cycload-api.xxx.workers.dev`）を控えておきます。

### 7. hCaptcha シークレットの設定

```bash
wrangler secret put HCAPTCHA_SECRET
# プロンプトが表示されるので secret key を入力
wrangler secret put ADMIN_TOKEN
# /cycload/admin/ で使う管理者トークンを入力
```

### 8. 環境変数の設定

`.env` ファイルを作成:

```env
VITE_API_ENDPOINT=https://cycload-api.xxx.workers.dev
VITE_HCAPTCHA_SITE_KEY=your-hcaptcha-site-key
```

### 9. フロントエンドのビルド & デプロイ

```bash
npm run build
git push    # GitHub Actions で自動デプロイ
```

GitHub Actions のビルド時には以下のシークレットを **Settings > Secrets and variables > Actions** に登録してください:

- `VITE_HCAPTCHA_SITE_KEY`
- `VITE_PHOTO_CHECK_ENDPOINT`（任意）

`VITE_API_ENDPOINT` は GitHub Actions のシークレットには不要です（本番ドメイン固定のため直接コードに書くか、Actions の env で設定します）。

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
5. 写真を選択（任意）し、**通りにくい度**（1〜10）を設定
6. hCaptcha ウィジェットで認証
7. **投稿する** を押す
8. 地図に道路形状の線とマーカーが追加されます

---

## ライセンス

MIT
