# Cycload Android (KMP)

Android先行のナビゲーションアプリ。設計は
`docs/superpowers/specs/2026-11-01-android-navigation-design.md` に従う。

v1の経路は2つの入口から受ける（設計書 §4.1）。アプリ内は地図長押し→「ここへ」で
`POST /api/nav/route` を呼び、外部はWebの `?route=` / `cycload://route?points=…`
の点列をそのまま使う（再計算しない）。合流点はプレビュー画面で、そこに
「経路の出所: アプリで計算 / Web から受け取り」を1行出す。

## 構成

```
android/
├── shared/          KMPモジュール（commonMain: nav-core ＋共通データ）
│                    androidTarget / jvm / iosArm64 / iosSimulatorArm64
│                    jvm は nav-core の JVM 単体テスト用（:shared:jvmTest）
└── composeApp/      Androidアプリ（Compose ＋ MapLibre）
```

- `shared/commonMain/kotlin/jp/cycload/navcore/` — ナビ制御の純Kotlin部分
  （吸着・バンド案内・逸脱・再ルート要求・到着）。設計書 §6 を実装。
  壁時計は読まず、fixのタイムスタンプのみで駆動するので合成トレースで
  そのままテストできる。
- `RouteLink` はWebの `?route=` リンクと同じ `points=lat,lng;…` 形式を１つの
  デコーダで扱う。50点・1km間隔のゲートもWeb側（`src/lib/routeShare.js`）と同一。
  受け取った点列は権威で、アプリは再計算しない（設計書 §4.1）。
- `NavRoute.fromNavJson` は `POST /api/nav/route` の応答（paths[0] +
  applied_report_ids）を解析する。points_encoded=false 固定。

## ビルド

このリポジトリには Gradle wrapper の JAR をコミットしていない。初回に一度:

```sh
cd android
gradle wrapper --gradle-version 8.9   # または Android Studio に開かせる
./gradlew :shared:jvmTest             # nav-core の JVM テスト
./gradlew :composeApp:assembleDebug    # APK
```

要件: JDK 17+、Android SDK 35。iOSは `iosArm64` / `iosSimulatorArm64` ターゲットを
宣言済み（macOSホストでないとビルドできない）。

## 実装状況（設計書 §12）

v1 = Phase 3 + 4（プレビューから案内・逸脱・再ルート・到着まで）。Phase 5・6はv1.1。

- Phase 3: MapLibre＋OpenFreeMapの地図、現在地、地図長押し→「ここへ」、
  `POST /api/nav/route` のプレビュー（経路線・距離・目安時間・経路の出所）、
  `?route=` / `cycload://route?points=` の外部リンクは再計算せず同じプレビューへ
  直行、`geo:` / Googleマップ共有は目的地入力として受ける。
- Phase 4: `NavService` 前景サービス（`foregroundServiceType="location"`）。
  - FusedLocation: 移動中 1Hz `HIGH_ACCURACY`、30秒停車後 5秒 `BALANCED`、
    一時停止中 10秒（`LocationPacing`、JVMテスト付き）。
  - `NavCore` の `NavEvent` を処理: 曲がり角 200m/60m/15m、逸脱 5秒、
    再ルート 15秒後・15秒間隔・5分3回、`Retry-After` 尊重、到着 25m。
  - TTS ja-JP（1曲がり角3回、64字チャンク、`AudioManager` ダッキング）。
    日本語音声が無い端末はビープ＋振動にフォールバック。
  - 画面オフ: Compose/MapView の描画は止まり、通知は1分毎に次の曲がり角＋残距離。
    到着で通知を消し、位置取得とサービスを停止する。
  - 逸脱時に再ルートが失敗しても経路は保持し、バナーに次の再試行までの秒数を出す。
  - 外部リンク由来の経路は点列を権威とし、再ルート時は残りの点列を `vias` として送る。
- v1.1 Phase 5: 個人回避リスト（端末内）・報告オーバーレイ・考慮件数表示
- v1.1 Phase 6: 電池測定（§7.1、実測前に省電力を名乗らない）

実機・エミュレータのシステムイメージが無い環境のため、実機3条件と電池測定は
未実施。手順は `docs/android-navigation-device-testing.md`。Play 申告文は
`docs/android-play-location-declaration.md`。ビルドは `:shared:jvmTest` と
`:composeApp:assembleDebug` まで通る。

## 地図タイル（OpenFreeMap）

`composeApp` は MapLibre のスタイルに OpenFreeMap 公開インスタンス
（`https://tiles.openfreemap.org/styles/liberty`）を使う。OSM 公式タイルは
OSM Foundation の Tile Usage Policy で先読み・オフライン利用が禁止されているため、
そのホスト名はコードにもテストにも登場しない。Web 版（Leaflet + OSM ラスター）は
別 Issue の担当で、このアプリの変更は Web の地図実装を含まない。

- **商用可否**: OpenFreeMap は登録・API キー不要で、商用利用も可（公開インスタンス）。
- **attribution**: 地図上に `© OpenStreetMap contributors (ODbL) · OpenFreeMap` を
  常時表示する（`CycloadMap` の Compose オーバーレイ）。データは OSM、ライセンスは ODbL。
  MapLibre 標準の attribution も有効にしてある。
- **利用条件**: 1回のダウンロードは 3,000 タイルまたは 50MB まで、同時接続は 4 本まで、
  アプリ固有の User-Agent を送る。実装は `TilePrefetch`（`shared`）の定数と
  `TilePrefetcher` / `ByteBudget` で強制し、超過時は内部ログ
  （`adb logcat -s CycloadTilePrefetch`）だけに残す。ユーザーには出さない。
- **スタイルの差し替え**: Worker の `GET /api/health` が
  `features.map_style_url` を返す。アプリは起動時にこれを読み、成功すればその URL を、
  失敗すれば同梱のデフォルトを使う。`wrangler secret put` ではなく Worker の
  環境変数 `MAP_STYLE_URL` で切り替える（APK 更新不要）。

### 自己ホスト PMTiles への切り替え

OpenFreeMap の週次 planet 配布（PMTiles）から日本だけを切り出して自前配信する場合は、
(1) `.pmtiles` を R2 に置き、z/x/y の `.pbf` として配れる形（HTTP のタイルテンプレート
`https://…/{z}/{x}/{y}.pbf`）にするか、PMTiles を読む小さなタイルサーバを立てる
— MapLibre Android は `pmtiles://` を標準では解釈しないため、スタイルは HTTP の
タイルテンプレートを指す必要がある。(2) そのタイル URL を `sources` に持つ MapLibre
スタイル JSON を R2 か静的ホスティングに置く。(3) Worker の `MAP_STYLE_URL` をその
スタイル URL に変更する。アプリ側の変更は不要で、次の `/api/health` 取得から新しい
提供元になる。保存量は数 GB 程度、配信は Cloudflare 経由なのでエグレスは実質無料だが、
ビルドと更新の運用が増えるため、公開インスタンスで待ち時間・表示品質に問題が出た場合の
フォールバックとする（Issue #28 の決定）。

### 実機計測の手順（未実施）

このリポジトリの環境には端末もエミュレータのシステムイメージもないため、実機計測は
**未実施**。計測する場合は次を使う。

1. 初回表示時間: アプリを強制停止し `adb shell pm clear jp.cycload.navapp` で
   キャッシュも消してから、`adb shell am start -W -a android.intent.action.VIEW -d
   "cycload://route?points=…"` の `TotalTime` を読む。画面の初回フレームは
   `adb shell screenrecord --time-limit 10 /sdcard/first.mp4` を 60fps で撮り、
   起動フレームからタイル描画フレームまでを数える。
2. キャッシュヒット率: デバッグビルドの `CycloadHttp` はリクエストごとに
   `hit` / `network` を `adb logcat -s CycloadHttp` に出す。走行前に
   `TilePrefetcher` の完了ログ（`CycloadTilePrefetch`）で取得枚数とバイト数を確認し、
   その後の走行ログの `hit` 件数を `hit / (hit + network)` で求める。
3. 走行中の再取得回数: 同じログの `network` 件数を区間ごとに数える。
