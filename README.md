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
| 🎨 モノクロテーマ | UI 全体を白黒配色に統一 |
| 🔒 投稿制限 | hCaptcha ウィジェット認証 + `hcaptcha.com/siteverify` によるサーバー検証 |
| 🧠 写真の事前判定 | 写真が道路風景かを判定する API のベースを用意（任意設定） |

---

## 技術スタック

- **フロントエンド**: React 18 + Vite
- **地図**: react-leaflet / Leaflet + OpenStreetMap
- **道路データ**: Overpass API（公開エンドポイント）
- **データベース / ストレージ**: [Supabase](https://supabase.com/)（オプション）
- **ホスティング**: GitHub Pages（GitHub Actions で自動デプロイ）

---

## ローカルで動かす

```bash
git clone https://github.com/yf-1229/cycload.git
cd cycload
npm install
cp .env.example .env   # Supabase を使う場合のみ編集
npm run dev
```

Supabase の環境変数を設定しない場合は **デモモード（localStorage）** で動作します。

---

## Supabase + hCaptcha のセットアップ（本番利用）

### 1. プロジェクト作成

[Supabase](https://supabase.com/) で無料プロジェクトを作成します。

### 2. テーブル作成

Supabase の **SQL Editor** で以下を実行してください。

```sql
-- レポートテーブル
CREATE TABLE reports (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lat          DECIMAL(10, 7) NOT NULL,
  lng          DECIMAL(10, 7) NOT NULL,
  start_lat    DECIMAL(10, 7) NOT NULL,
  start_lng    DECIMAL(10, 7) NOT NULL,
  end_lat      DECIMAL(10, 7) NOT NULL,
  end_lng      DECIMAL(10, 7) NOT NULL,
  difficulty   INT NOT NULL CHECK (difficulty >= 1 AND difficulty <= 10),
  photo_url    TEXT,
  road_geometry JSONB,
  ip_address   INET,
  created_at   TIMESTAMPTZ DEFAULT now()
);

-- 誰でも閲覧可
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "anyone can read" ON reports
  FOR SELECT USING (true);

-- 誰でも投稿可（hCaptchaはアプリ側でチェック）
CREATE POLICY "anyone can insert" ON reports
  FOR INSERT WITH CHECK (true);

-- 過去レポートの使用ラベル更新（任意）
CREATE POLICY "anyone can update labels" ON reports
  FOR UPDATE USING (true) WITH CHECK (true);
```

`road_geometry` は `[[lat, lng], ...]` の配列に加えて、`{ points: [...], usage_label: "unused" }` の形式も扱います。`usage_label` が `unused` の場合は集計に使いません。

### 3. ストレージバケットの作成

Supabase の **Storage** メニューで `photos` バケットを作成し、**Public** に設定してください。  
次に **Storage > Policies** で以下のポリシーを追加します。

```sql
-- photos バケット: 誰でもアップロード可（hCaptchaはアプリ側でチェック）
CREATE POLICY "anyone can upload" ON storage.objects
  FOR INSERT WITH CHECK (bucket_id = 'photos');

-- photos バケット: 誰でも閲覧可
CREATE POLICY "anyone can view" ON storage.objects
  FOR SELECT USING (bucket_id = 'photos');
```

### 4. hCaptcha の設定

1. [hCaptcha](https://www.hcaptcha.com/) で site key / secret key を作成
2. フロントエンド用の site key を `.env` に設定
3. secret key は **クライアントに置かず** Supabase Edge Function の環境変数に設定

Supabase CLI を使う場合:

```bash
supabase functions deploy verify-hcaptcha --public
supabase secrets set HCAPTCHA_SECRET=your-hcaptcha-secret
```

`--public` が必要な理由: フロントエンドは CORS のプリフライトを回避するため Authorization ヘッダを送らず、`Content-Type: text/plain` でリクエストします。そのため Supabase ゲートウェイで認証を求めないよう公開エンドポイントとしてデプロイします。

`supabase/functions/verify-hcaptcha/index.ts` は内部で `https://hcaptcha.com/siteverify` へ POST して検証します。

### 5. 環境変数の設定

`.env` ファイルを作成（ローカル開発用）:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
VITE_HCAPTCHA_SITE_KEY=your-hcaptcha-site-key
# 任意。未設定時は ${VITE_SUPABASE_URL}/functions/v1/verify-hcaptcha を使用
VITE_HCAPTCHA_VERIFY_ENDPOINT=
# 任意。写真の判定 API を使う場合に設定
VITE_PHOTO_CHECK_ENDPOINT=
```

---

## GitHub Pages へのデプロイ

1. リポジトリの **Settings > Pages** で Source を **GitHub Actions** に設定
2. **Settings > Secrets and variables > Actions** で以下のシークレットを登録:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `VITE_HCAPTCHA_SITE_KEY`
3. `main` ブランチへの push で自動デプロイされます

> Supabase を設定しない場合、GitHub Pages でもデモモード（localStorage）で動作します。

---

## 使い方

1. 地図を開く（東京を初期表示）
2. 右下の **＋** ボタンをタップ
3. 報告したい区間の**始点**をクリックし、必要なら中間点も追加
4. **終点**を決めたら **完了** を押す
5. 写真を選択（任意）し、**通りにくい度**（1〜10）を設定
6. hCaptcha ウィジェットで認証
7. **投稿する** を押す
8. 地図に道路形状の線とマーカーが追加されます

---

## ライセンス

MIT
