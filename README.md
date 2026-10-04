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
| 🖊️ ルート作成 | 通りたい道に沿ってポイントを追加・ドラッグ・削除し、自転車ルーターで道路に沿った線に補正してGPX保存。出発・到着の2点では「別ルートも見る（2案）」で大通り優先／裏道優先／おすすめを好みで比較でき、Cycloadの走りにくさ報告との重なりと大通り率（番号付き道路の割合）を表示 |
| 🚲 自転車レーン参照（テスト） | 凡例からONにすると狭い範囲だけOSMの自転車レーン・専用道をティール色で参考表示。投稿データとは別レイヤー（DB保存なし、出典表示あり）。ズーム14以上・狭域のみ |
| 🧮 走りにくさの集約 | 快適〜通れないの5段階と、段差・砂利・急坂などの理由を表示 |
| 🧭 Google Maps 表示（任意） | 手動で描いた線を同じ形状で Google Maps に表示。別の経路計算やナビゲーションは行いません |
| 🤖 Jev意味解析 | 文章のある投稿時に道路状況の意味的な特徴量をWorkers AIで一度だけ解析し、D1へキャッシュ |
| ♡ 役に立った | 便利情報を1端末/IPにつき1回評価。評価数に応じて地図上の印を大きく表示 |
| 🚩 通報・管理 | 虚偽情報を通報し、`/cycload/admin/` で公開維持・非表示・削除 |
| 🎨 マップ中心のUI | 初めてでも迷わない案内と、スマホ向けの投稿導線 |
| 🔒 投稿の迷惑対策 | API利用時は道路・便利情報の投稿時に hCaptcha をサーバー検証 |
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
Google Maps 表示は `VITE_GOOGLE_MAPS_API_KEY` を設定した場合のみ利用できます。未設定でも手動ルートの作成とGPX保存は動作し、Google Maps ボタンを押すと利用できない旨が案内されます。地図は利用者が表示をリクエストしたときだけ読み込まれ、手動で指定したポイントを結ぶ線を表示します。別途の経路計算やターンバイターンのナビゲーションは行いません。

本番で使う場合は [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトの課金を有効にし、**Maps JavaScript API** を有効化してAPIキーを作成してください。キーにはウェブサイトの HTTP リファラー制限（`https://yf-1229.github.io` と開発時の `http://localhost:5173` など）と、API 制限（**Maps JavaScript API** のみ）を設定してください。ブラウザ用キーはクライアントに公開されるため、ソース管理上の秘密として扱うのではなく、必ずこの制限を設定してください。詳細は [Google Maps JavaScript API の設定](https://developers.google.com/maps/documentation/javascript/get-api-key) と [API キーのセキュリティ対策](https://developers.google.com/maps/api-security-best-practices) を参照してください。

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
# hCaptcha sitekey。フロントエンドの VITE_HCAPTCHA_SITE_KEY と同じ値
wrangler secret put IP_HASH_SECRET
# HMAC専用の十分に長いランダム値を入力
wrangler secret put ADMIN_TOKEN
# /cycload/admin/ で使う管理者トークンを入力
```

`[ai]` binding は設定済みです。Jev解析に追加のAPIキーやnpmパッケージは不要です。Workers AIを含めてローカル確認する場合は `worker/` で `wrangler dev --remote` を使ってください。

### 7. 環境変数の設定

`.env` ファイルを作成:

```env
VITE_API_ENDPOINT=https://cycload-api.xxx.workers.dev
VITE_HCAPTCHA_SITE_KEY=your-hcaptcha-site-key
# 任意: 別タイルプロバイダへ差し替える場合
VITE_TILE_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png
# 任意: 経路結果の Google Maps 表示を有効にする（未設定でも動作）
VITE_GOOGLE_MAPS_API_KEY=your-google-maps-javascript-api-key
```

### 8. フロントエンドのビルド & デプロイ

```bash
cd ..
npm run build
git push    # GitHub Actions で自動デプロイ
```

GitHub Actions のビルド時には以下のシークレットを **Settings > Secrets and variables > Actions** に登録してください:

- `VITE_HCAPTCHA_SITE_KEY`（Secrets）
- `VITE_API_ENDPOINT`（Variables）
- `VITE_TILE_URL`（Variables・任意）
- `VITE_GOOGLE_MAPS_API_KEY`（Variables・任意。Google Maps 表示を有効にするときのみ設定。未設定でもデプロイ可能）

hCaptcha Dashboard のサイト設定では、公開するGitHub PagesドメインをDomain Allowlistへ登録してください。

既存データの生IPを消去する `00005_privacy_and_rate_limits.sql` を含むため、Workerデプロイ前に必ずremote migrationを適用してください。Workerデプロイ時には、10分を超えた道路投稿用HMACを削除するCron Triggerも設定されます。

---

## GitHub Pages へのデプロイ

1. リポジトリの **Settings > Pages** で Source を **GitHub Actions** に設定
2. `main` ブランチへの push で自動デプロイされます

> Cloudflare Worker を設定しない場合でも GitHub Pages のデモモード（localStorage）で動作します。

---

## 使い方

### 道路を投稿

1. 地図を開く（東京を初期表示）
2. 右下の **道路を投稿** ボタンをタップ
3. 報告したい区間の**始点**をクリックし、必要なら中間点も追加
4. **終点**を決めたら **この区間で決定** を押す
5. **走りにくさ**と**気になる理由**を選択
6. API利用時は hCaptcha 認証を完了して **投稿する**（デモモードでは認証なし）
7. 地図に未確認情報として表示され、別の利用者が確認すると確認済みになります

### ルートを作る

1. **ルートを描く** を押し、通りたい道のポイントを地図上で順番に選びます。点は自転車ルーターで道路に沿った線に補正されます。曲がり角にも点を置くと意図どおりになります。
2. 番号付きマーカーをドラッグして位置を調整するか、一覧から不要な点を削除します。最後の点を戻す・すべて消す操作もできます。
3. 出発・到着の2点だけ置いた場合は、好み（おすすめ／大通り優先／裏道・静か優先）を選んで **別ルートも見る（2案）** を押すと、1回の検索で2案を取得して距離・大通り率・Cycload報告との重なり理由つきで比較できます。**この線で表示** で地図の線を切り替えます。「通れない」報告と重なる案は好みに関わらず後順位にします。
4. 2点以上指定したら **ルートを完成** を押します。通行規制は現地で確認してください。
5. 必要ならGPXを保存し、**編集を続ける** からポイントを調整します。Google Maps表示は任意です。

---

## ライセンス

MIT
