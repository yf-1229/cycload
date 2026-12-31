# hCaptcha 運用チェックリスト（投稿のボット対策）

> **状態: 本番稼働中の機能の運用手順書。** シークレットの値はこの文書に書かない・推測しない。値の確認は必ず Cloudflare Dashboard または `wrangler secret list`（名前のみ表示）で行うこと。

Cycload の投稿（道路・便利情報の `POST /api/reports`、およびリアクション `POST /api/reactions` の段階的認証）は hCaptcha で保護される。サイトキー（公開値）は Worker の `GET /api/health` から実行時に配信され、シークレット（非公開）は Worker のみが使う。**どちらかが未設定だと投稿は fail-closed（投稿を止める）で動き、キャプチャをスキップすることはない。**

## 0. 関連する環境変数 / シークレット

| 名前 | 種類 | 設定方法 | 使われる場所 |
|---|---|---|---|
| `HCAPTCHA_SITE_KEY` | Worker シークレット（公開値） | `wrangler secret put HCAPTCHA_SITE_KEY` | `/api/health` の `features.hcaptcha_site_key` として配信。フロントエンドのウィジェットと Worker の siteverify 両方で使用 |
| `HCAPTCHA_SECRET` | Worker シークレット（非公開） | `wrangler secret put HCAPTCHA_SECRET` | Worker が `https://api.hcaptcha.com/siteverify` を呼ぶときの `secret` パラメータのみ |
| `VITE_HCAPTCHA_SITE_KEY` | ビルド時変数（任意・通常は不要） | `.env`（`.env.example` 参照） | 設定されている場合のみ、`/api/health` より優先されるビルド時上書き |

設定先の参考: `worker/wrangler.toml` のコメント（`wrangler secret put` 一覧）。hCaptcha Dashboard 側では、公開ドメイン `https://cycload.branchead.com` を Domain Allowlist に登録すること（README のデプロイ手順参照）。

## 1. 設定確認の手順

1. **シークレットが登録されているか**: `wrangler secret list` を実行し、`HCAPTCHA_SECRET` と `HCAPTCHA_SITE_KEY` の両方の**名前**が一覧にあることを確認する（値は表示・記録しない）。片方だけあっても投稿は 503 で拒否される。
2. **本番の health がサイトキーを配信しているか**:
   ```sh
   curl -s https://cycload.branchead.com/api/health | jq .features.hcaptcha_site_key
   ```
   - 文字列（サイトキー）が返れば正常。
   - `null` が返る場合、Worker に `HCAPTCHA_SITE_KEY` が設定されていない（`worker/index.ts` は未設定時に明示的に `null` を返す）。このとき本番では投稿が fail-closed で止まる（下記 3.）。
3. **再設定する場合**: hCaptcha Dashboard で新しいキーペアを発行し、`wrangler secret put HCAPTCHA_SITE_KEY` / `wrangler secret put HCAPTCHA_SECRET` を両方実行してからデプロイ（`wrangler deploy`）する。サイトキーは実行時配信なのでフロントエンドの再ビルドは不要。ローテーション時は site key / secret の対応が取れていることを Dashboard で確認する。

## 2. /api/health での確認方法（早見）

```sh
curl -s https://cycload.branchead.com/api/health | jq '{ok, features}'
```

- `ok: true` かつ `features.hcaptcha_site_key` が非 null 文字列 → クライアントはこのキーでウィジェットを表示する。
- `features.hcaptcha_site_key` が `null` → 「未設定」を意味する（フィールド自体は省略されない）。クライアントは `getHcaptchaSiteKey()`（`src/lib/storage.ts`）で `null` を受け取り、fail-closed になる。
- `features.map_style_url` も同じ health に載る（ベースマップのリモート設定）。hCaptcha とは独立。

## 3. 未設定時の挙動（fail-closed）

- **クライアント** (`src/components/ReportModal.tsx`):サイトキーが取得できない（health が null、または取得失敗）場合、ウィジェットの代わりに「キーがない」旨のメッセージ（`form.captchaMissing`）を表示し、送信時にもサイトキー absent ならエラー（`form.captchaNoKey`）で投稿を中断する。キャプチャのスキップは起きない。
- **Worker** (`worker/index.ts`): `POST /api/reports` は `HCAPTCHA_SECRET` または `HCAPTCHA_SITE_KEY` が未設定なら **503** `hCaptcha設定が不足しています` を返す。トークン検証に失敗すれば **400**、siteverify に接続できなければ **502**。
- **リアクション** (`POST /api/reactions`): 直近10分の新規リアクションが **10件** (`REACTION_CAPTCHA_THRESHOLD`) 以上のときだけトークンを要求する段階的認証。その閾値に達した状態でシークレット未設定なら **503**、トークン absent なら **428** (`captcha_required: true`)。閾値未満ではキャプチャなしで投稿できる。
- 以上から、本番で `/api/health` の `hcaptcha_site_key` が `null` の間は、道路・便利情報の投稿はクライアント側で止まり（サーバーにも届かない）、サーバー側も 503 で二重に拒否する。

## 4. デモモードとの違い

- **デモモード** (`VITE_API_ENDPOINT=demo`、または開発サーバーで `VITE_API_ENDPOINT` 未設定): API エンドポイントそのものが無効なので、hCaptcha は最初からスキップされ、投稿は localStorage のみに保存される（バナー表示あり）。サイトキー不要で、投稿は成功する。これは意図的なローカル動作であり、「本番でキーが null」とは別物。
- **本番でキー未設定**: API は有効だがサイトキーが無いため、fail-closed で投稿できない（3.）。「デモモードだから投稿できない」のではなく「本番の設定不備で投稿できない」状態。
- 判別方法: デモモードでは画面にデモモードのバナーが出る。本番でバナーが無く投稿できない場合は 3. の未設定を疑う。

## 5. 定期確認チェックリスト

- [ ] `wrangler secret list` に `HCAPTCHA_SECRET` / `HCAPTCHA_SITE_KEY` の両方がある
- [ ] `curl -s https://cycload.branchead.com/api/health | jq .features.hcaptcha_site_key` が非 null の文字列を返す
- [ ] hCaptcha Dashboard の Domain Allowlist に `https://cycload.branchead.com` がある
- [ ] （任意）テスト投稿を試し、503/「サイトキーが未設定」系のエラーが出ないことを確認する
- [ ] `VITE_HCAPTCHA_SITE_KEY` は通常未設定のままにする（設定してある場合は /api/health より優先されることを把握する）
