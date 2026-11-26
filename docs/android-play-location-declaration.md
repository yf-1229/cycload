# Android — Play Console 申告文（位置情報・前景サービス）

設計仕様 `docs/superpowers/specs/2026-11-01-android-navigation-design.md` §2 の
文言をそのまま使う。コードではなく、Play Console の申告欄へ貼る文書。

## 前景サービスの用途（Foreground service / location）

> ナビゲーション中の継続案内のため、画面オフでも位置情報を取得します。取得は走行開始から到着までで、終了後は停止します。バックグラウンドの位置情報（`ACCESS_BACKGROUND_LOCATION`）は要求しません。

- `foregroundServiceType`: `location`（`AndroidManifest.xml` の `NavService`）
- 権限: `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION` / `FOREGROUND_SERVICE` /
  `FOREGROUND_SERVICE_LOCATION` / `POST_NOTIFICATIONS`
- `ACCESS_BACKGROUND_LOCATION` は宣言しない。位置取得は利用者が「走行開始」を
  押したあとだけ開始し、到着・中止で停止する。
- 画面オフ中も案内を続けるため、電池最適化からの除外を設定画面で案内する（§7.3）。
  除外は任意で、拒否してもナビゲーション自体は動作する。

## Data safety（位置情報）

- 送信: 走行開始時の経路計算（`POST /api/nav/route` の出発地・目的地・経由地）と、
  共有リンクから受け取った経路の表示に限る。アプリは報告データを保持しない。
- 保存: 経路リクエストの座標は Worker / D1 に保存しない（`route_requests` は
  ハッシュ化した接続元と時刻のみ）。端末内にも走行軌跡は保存しない。
- 第三者提供: なし（地図タイルの取得先 OpenFreeMap へのタイル要求を除く）。
- アカウント: なし。個人回避リスト（v1.1）は端末内のみで、Worker に保存しない。

## 申請時のチェック

- [ ] 位置情報の利用目的が「ナビゲーション中の継続案内」で説明されている
- [ ] `ACCESS_BACKGROUND_LOCATION` を要求していない
- [ ] 画面オフでも案内する理由が前景サービスの用途として説明されている
- [ ] Data safety で位置情報を「収集する・共有しない・保存しない」と申告する
- [ ] 電池最適化の除外を必須にしていない（案内のみ）
