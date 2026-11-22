# Cycload Android (KMP)

Android先行のナビゲーションアプリ。設計は
`docs/superpowers/specs/2026-11-01-android-navigation-design.md`（2026-11-03以降の
方向転換: Webプランナーで作ったルートを `cycload://route?points=…` / `?route=`
リンクで受けてナビする）に従う。

## 構成

```
android/
├── shared/          KMPモジュール（commonMain: nav-core ＋共通データ）
│                    androidTarget / jvm / iosArm64 / iosSimulatorArm64
│                    jvm は nav-core の JVM 単体テスト用（:shared:jvmTest）
└── composeApp/      Androidアプリ（Compose ＋ MapLibre）
```

- `shared/commonMain/kotlin/jp/cycload/navcore/` — ナビ制御の純Kotlin部分
  （吸着・バンド案内・逸脱・再ルート要求・到着・経路差し替え）。設計書 §6 を実装。
  壁時計は読まず、fixのタイムスタンプのみで駆動するので合成トレースで
  そのままテストできる。`NavCore.replaceRoute()` は再ルート後の差し替えで、
  `along` を0に戻し案内バンドを再び鳴らせるようにする（戻さないと新しい経路の
  200m案内が古いバンドキーで抑制される）。
- `Cadence.kt` — §7.2の位置取得間隔（移動中1Hz/HIGH_ACCURACY、停車30秒後は
  5秒/BALANCED）と、画面オフ中の通知更新1分間引きの判定。どちらも電池の判断で
  案内の判断ではないため、案内ロジックと同じくJVMでテストする。
- `Guidance.kt` — 音声文と、通知/HUD用の1行（`navNotice`）。文言をここに置くのは
  テストで固定するため。GraphHopperの日本語ロケール資源には依存しない。
- `RouteLink` はWebの `?route=` リンクと同じ `points=lat,lng;…` 形式を1つの
  デコーダで扱う。50点・1km間隔のゲートもWeb側（`src/lib/routeShare.js`）と同一。
- `DestinationLink` は `geo:` とGoogleマップのリンクから座標だけを読む。地点名は
  解決しない（v1にジオコーディングはない）。短縮URL（`maps.app.goo.gl`）は
  ネットワーク解決が必要なので拒否する。
- `RouteGeoJson` はMapLibreへ渡すGeoJSONを組み立てる。GeoJSONは `[lng, lat]`、
  それ以外は全部 `GeoPoint(lat, lng)` なので、取り違えをテストで固定している。
- `NavRoute.fromNavJson` は `POST /api/nav/route` の応答（paths[0] +
  applied_report_ids）を解析する。points_encoded=false 固定。

### composeApp

- `MainActivity` — 地図・経路プレビュー・権限・共有リンクの入口（Phase 3）。
  状態は `NavSession`（`StateFlow`）だけを購読し、位置の正はサービスに置く（§6.5）。
- `MapController` — MapLibreのオーバーレイ（経路線＝インク＋白casing、目的地＝
  ember、長押し候補、現在地）。スタイル読込前に設定された内容は保持して、
  スタイル読込時にまとめて反映する（`MapView` は最初の数フレームでスタイルを
  持たず、その間のsource/layer操作は例外も出さずに無視されるため）。
- `NavService` — 前景サービス。FusedLocationのfixを `NavCore` に流し、案内・
  逸脱・再ルート・到着を再生する（Phase 4）。画面オフでも動き、描画はしない。
  ルートは `RouteStore`（アプリ内ファイル）に保存するので、`START_STICKY` の
  再生成でも案内が続く。
- `NavVoice` — `TextToSpeech(ja-JP)`。日本語音声が無い端末ではビープ＋振動に
  フォールバックし、UIに「音声なし」を出す（黙って無音にしない）。
- `HereTracker` — 走行していない間の現在地（地図の現在地ドット、初期カメラ、
  長押し目的地の出発点）。走行中はサービスが位置の持ち主なので止める。

## ビルド

Gradle wrapper の JAR はコミットしていない。初回に一度:

```sh
cd android
gradle wrapper --gradle-version 8.9   # または Android Studio に開かせる
./gradlew :shared:jvmTest            # nav-core の JVM テスト
./gradlew :composeApp:assembleDebug   # APK
```

要件: JDK 17+（`jlink` を含む完全なJDK。JREだけだと `androidJdkImage` の変換で
落ちる）、Android SDK 35。iOSは `iosArm64` / `iosSimulatorArm64` ターゲットを
宣言済み（macOSホストでないとビルドできない）。

`android/local.properties` に `sdk.dir=…` を置く（gitignore済み）。

### 設定（ビルド時）

| プロパティ | 既定値 | 用途 |
|---|---|---|
| `cycloadApiEndpoint` | `https://cycload.branchead.com` | `POST /api/nav/route` の宛先 |
| `cycloadMapStyleUrl` | `https://tiles.openfreemap.org/styles/liberty` | MapLibreのベクタースタイル |

```sh
./gradlew :composeApp:assembleDebug -PcycloadApiEndpoint=https://staging.example
```

地図タイルは自前/ホステッドのベクタータイルのみ（OSM公式タイルはアプリ利用不可、
設計書 §2）。スタイルの帰属表示はMapLibreのattribution controlがそのまま出す。
地図データ © OpenStreetMap contributors（ODbL）、経路は自前GraphHopper（Apache-2.0）。

## フェーズの状況

- Phase 0: Web整理 — 済（のち2026-11-08の方向修正でプランナーは復元）
- Phase 1: GraphHopperスパイク（VPS・関東OSM抽出で応答・メモリ実測）— **未**
- Phase 2: Worker `/api/nav/route` — 済（`node --test worker/`）
- Phase 3: MapLibre地図・経路プレビュー — **済**（地図、現在地、長押し目的地、
  `geo:`/Googleマップ共有、経路線、距離/目安/考慮した報告N件、走行開始）
- Phase 4: ナビ制御 — **済**（nav-core、前景サービス、TTS、画面オフ、逸脱・
  再ルート・到着、通知の間引き）
- Phase 5: 個人回避リスト（端末内）・報告オーバーレイ — **未**
- Phase 6: 電池測定（§7.1）、OEM対策 — **未**

## 検証済み / 未検証

済み（この環境で実行）:

```sh
cd android
gradle :shared:jvmTest              # nav-core + 新規ヘルパーのJVMテスト
gradle :composeApp:assembleDebug     # APK
gradle :composeApp:lintDebug         # 0 errors
```

未検証（実機が要る。数値を名乗らない）:

- 実際のGPSでの吸着・案内タイミング、実機の日本語TTS音声の有無
- 画面オフ1時間の電池消費（§7.1）と、OEMのバックグラウンド制限
- 実際のタイル配信での描画品質、経路線の見え方
- Play Console の前景サービス用途申告

## 未実装の細部（設計書にあって未着手）

- 個人回避リスト（`PersonalAvoidStore.sections()` は空のまま、Phase 5）
- 走行中の報告オーバーレイと「経路上に残った報告 M件」表示（Phase 5）
- タップでの全体表示/追従の切り替えは「全体表示」ボタンのみ
- サービス停止の検知と電池最適化の除外設定案内（§2、§7.3）
- 一時停止（位置取得10秒間隔・地図描画停止、§6.4）
