# AdSense 広告枠（ホーム/トップページ・手動配置）

藤原（運営）側の作業手順と、コード側の実装メモ。コードは「ID を設定すれば有効化できる」状態で入っており、未設定時は自社プロモーション（PR）枠にフォールバックする。

##コード側の現状（実装済み）

- **配置**: 公開トップ/ホーム（`src/App.tsx`、`/` と `/en/` の両方）のみ。地図キャンバスへのオーバーレイは禁止のため、地図の**下にある専用ストリップ**（`.home-ads`、`src/index.css`）に最大2枠（`VITE_ADSENSE_SLOT_HOME_1` / `VITE_ADSENSE_SLOT_HOME_2`）を通常フローで配置。投稿フォーム・タスクシート・検索シート表示中は非表示で、シート内に広告は出ない。ログイン/登録/エラー画面にはコンポーネント自体が存在しない（admin/trial は別エントリ）。
- **手動配置のみ**: 自動広告（Auto ads）・アンカー広告・全画面広告は使わない。`adsbygoogle.js` の URL に `enable_page_level_ads` 等は一切付けない（`src/lib/adsense.ts` の `buildAdsenseScriptUrl` を参照）。
- **ラベル**: 枠の直上に小さく「広告」のみ表示（ステマ規制対応、i18n キー `ads.label`）。PR 枠は「PR」（`ads.pr`）。それ以外の煽り文句なし。
- **遅延読み込み**: AdSense スクリプト（`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=…`）は IntersectionObserver で枠が画面に近づいてから1回だけ読み込み、`adsbygoogle.push({})` する（`src/components/AdSlot.tsx`）。初期表示はブロックしない。publisher ID が未設定・不正な場合はスクリプトを一切読み込まない。
- **フォールバック**: publisher ID または slot ID が未設定・形式不正なら、その枠は「PR」表示付きの自社プロモ枠（jouhou.branchead.com / oyster.branchead.com / branchead.com へのリンク）を出す。壊れた `ins` タグは出さない（`src/lib/adsense.ts` の `resolveHomeAdSlots` が null を返す）。
- **レイアウトシフト防止**: 枠コンテナは `min-height` を事前予約（モバイル 100px / 幅768px以上 250px）。広告未読込・失敗・PR フォールバック時も同じ高さを保つ。
- **ダークモード**: 枠コンテナはテーマCSS変数（`--surface-container-low` / `--surface-container` / `--outline` / `--on-surface-variant`）に連動。固定の白背景なし。
- **検証ロジックのテスト**: `src/lib/adsense.test.ts`（publisher/slot の形式チェック、フォールバック判定、スクリプトURL、PRリンク先）を `node --test` で実行。

## 藤原の作業手順

1. **AdSense に申し込む**（アカウント作成 → サイト `https://cycload.branchead.com/` を追加 →審査に出す）。
2. 審査通過後、**publisher ID**（`ca-pub-` + 16桁。AdSense の「アカウント」→「アカウント情報」で確認）と、**手動広告ユニットの slot ID**（数字。ホーム用に2枠作成）を控える。
3. **環境変数をビルド環境に設定する**（`VITE_` はビルド時に埋め込まれる。ローカルなら `.env`、デプロイ/CI ならその環境の環境変数/シークレット）:
   ```
   VITE_ADSENSE_PUBLISHER_ID=ca-pub-XXXXXXXXXXXXXXXX
   VITE_ADSENSE_SLOT_HOME_1=XXXXXXXXXX
   VITE_ADSENSE_SLOT_HOME_2=XXXXXXXXXX
   ```
   例は `.env.example` に記載。`npm run build` してデプロイする（`wrangler deploy` は人間が行う）。
4. **ads.txt をサイトのルートに置く**: `public/ads.txt`（配信時に `https://cycload.branchead.com/ads.txt` になる）に、実際の publisher ID で exactly 1行だけ書く:
   ```
   google.com, pub-XXXXXXXXXXXXXXXX, DIRECT, f08c47fec0942fa0
   ```
   **ダミーの ads.txt は置かない・コミットしない**（誤ったIDの ads.txt は審査落ち・広告停止の原因になる）。`pub-` の行は実IDに置き換えること。
5. **自動広告（Auto ads）は OFF のままにする**。本実装は手動配置のみで、アンカー広告・全画面広告も使わない。AdSense 側の「自動広告」設定を有効にしないこと。
6. **カテゴリブロックを推奨**: サイトの趣旨（自転車・交通安全）に合わない広告カテゴリを AdSense の「ブランドセーフティ/ブロック管理」でブロックする。

## プライバシーポリシー

`public/privacy.html` に「広告について（第三者によるCookieの利用）」節を追記済み。Google による Cookie 等の利用、パーソナライズド広告、無効化方法として Google 広告設定（https://adssettings.google.com）と https://policies.google.com/technologies/ads へのリンクを記載している。

## CSP（Content Security Policy）

現状、本サイトには CSP ヘッダ / `<meta http-equiv="Content-Security-Policy">` が**存在しない**（Worker・HTML・wrangler.toml を確認済み）。よって今回は CSP の変更は不要で、緩める変更も行っていない。

将来 CSP を導入する場合の方針（ここに記録するだけで、今は変更しない）:

- 広告ページ（公開トップ/ホーム）に限り、最小限のドメインだけ許可する: `script-src` に `pagead2.googlesyndication.com`、広告 iframe・リクエスト用に `*.googlesyndication.com` / `googleads.g.doubleclick.net` 等（`frame-src`/`child-src`/`connect-src`）。
- アプリ/業務画面（admin 等）の厳格さは維持し、広告関連ドメインは公開ページに만出す。ページ別CSPが難しい場合は無理に緩めない。
- `https:` 全許可や `unsafe-eval` のような広い許可は禁止。

## 参考:コードの主な変更点

- `src/lib/adsense.ts` — publisher/slot の形式検証とフォールバック判定、スクリプトURL生成（純粋関数、テスト付き）
- `src/lib/adsense.test.ts` — 上記のユニットテスト
- `src/components/AdSlot.tsx` — 広告枠コンポーネント（遅延読込 + PRフォールバック + 「広告」/「PR」ラベル）
- `src/App.tsx` — ホーム地図の下の専用ストリップに最大2枠を配置
- `src/index.css` — `.home-ads` / `.ad-slot` / `.ad-box` のスタイル（テーマ変数連動・min-height予約）
- `src/lib/i18n.ts` — `ads.*` 文言（ja/en）
- `src/lib/types.ts` — `BuildEnv` に `VITE_ADSENSE_*` を追記
- `.env.example` — 環境変数の説明
- `public/privacy.html` — 第三者Cookie・パーソナライズド広告の追記
- `docs/feature-log.md` — 機能ログ追記
