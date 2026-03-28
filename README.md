# 🚲 Cycload – 自転車通行困難マップ

自転車が通りにくい道を写真・位置情報・通りにくい度（1〜10）付きで誰でも投稿できる Web アプリです。  
投稿されたデータは OpenStreetMap 上に色付きの線やマーカーで表示されます。

**デモページ（GitHub Pages）**: https://yf-1229.github.io/cycload/

---

## 機能

| 機能 | 詳細 |
|------|------|
| 📍 道路の報告 | 地図上をクリックして場所を選択、写真と通りにくい度を投稿 |
| 🗺️ OpenStreetMap 表示 | Leaflet + OSM タイルを使ったインタラクティブマップ |
| 🔴 道路ハイライト | Overpass API で最近傍の道路を取得し色付き線で描画（失敗時は丸マーカー） |
| 🎨 難易度カラー | 1–3 = 黄、4–6 = オレンジ、7–10 = 赤 |
| 💾 ストレージ | Supabase 未設定時は **localStorage** でデモ動作 |
| 👤 Googleログイン | Supabase Auth で Google SSO サインイン |
| 🔒 投稿制限 | 未ログインは閲覧のみ、ログインユーザーのみ投稿可能 |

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

## Supabase のセットアップ（本番利用）

### 1. プロジェクト作成

[Supabase](https://supabase.com/) で無料プロジェクトを作成します。

### 2. Auth（Google）設定

Supabase の **Authentication > Providers** で **Google** を有効化してください。  
Google Cloud Console で OAuth クライアントを作成し、Supabase の指示に従って
Client ID / Client Secret を設定します。  
リダイレクト URL には Supabase が表示する Callback URL を登録してください。

### 3. テーブル作成

Supabase の **SQL Editor** で以下を実行してください。

```sql
-- レポートテーブル
CREATE TABLE reports (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lat          DECIMAL(10, 7) NOT NULL,
  lng          DECIMAL(10, 7) NOT NULL,
  difficulty   INT NOT NULL CHECK (difficulty >= 1 AND difficulty <= 10),
  photo_url    TEXT,
  road_geometry JSONB,
  created_at   TIMESTAMPTZ DEFAULT now()
);

-- 誰でも閲覧可
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "anyone can read" ON reports
  FOR SELECT USING (true);

-- ログインユーザーのみ投稿可
CREATE POLICY "authenticated can insert" ON reports
  FOR INSERT TO authenticated WITH CHECK (true);
```

### 4. ストレージバケットの作成

Supabase の **Storage** メニューで `photos` バケットを作成し、**Public** に設定してください。  
次に **Storage > Policies** で以下のポリシーを追加します。

```sql
-- photos バケット: ログインユーザーのみアップロード可
CREATE POLICY "authenticated can upload" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (bucket_id = 'photos');

-- photos バケット: 誰でも閲覧可
CREATE POLICY "anyone can view" ON storage.objects
  FOR SELECT USING (bucket_id = 'photos');
```

### 5. 環境変数の設定

`.env` ファイルを作成（ローカル開発用）:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

---

## GitHub Pages へのデプロイ

1. リポジトリの **Settings > Pages** で Source を **GitHub Actions** に設定
2. **Settings > Secrets and variables > Actions** で以下のシークレットを登録:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
3. `main` ブランチへの push で自動デプロイされます

> Supabase を設定しない場合、GitHub Pages でもデモモード（localStorage）で動作します。

---

## 使い方

1. 地図を開く（東京を初期表示）
2. ヘッダー右上の **Googleでログイン** を押してサインイン（投稿時のみ必要）
3. 右下の **＋** ボタンをタップ
4. 報告したい道路をクリック（選択中の道路はグレー表示）
5. 写真を選択（任意）し、**通りにくい度**（1〜10）を設定
6. **投稿する** を押す
7. 地図に色付きの線 / マーカーが追加されます

---

## ライセンス

MIT
