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
- `RouteGeoJson` はMapLibreへ渡すGeoJSONを組み立てる（経路線・点・レポート）。
  GeoJSONは `[lng, lat]`、それ以外は全部 `GeoPoint(lat, lng)` なので、取り違えを
  テストで固定している。レポートのfeatureは `id` を持つ: タップで
  `queryRenderedFeatures` から報告を特定するため。
- `Reports.kt` は `GET /api/reports` の応答（`road_geometry` は配列または
  `{ points }`）を読む。壊れた座標は捨てる（NaNはLeafletなら例外、MapLibreなら
  ジオメトリ全体の消失）。
- `ReportCorridor.kt` は「引いた線の上に報告があるか」を30mの回廊で判定する
  （`src/lib/routeSuggest.js` の移植）。地図の集約が使うセル一致テストでは、
  8.3kmの斜めの線に重ねた報告が false になった実測があるため、用途を分けている。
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
- `ReportClient` / `MapController` の報告レイヤ — 表示範囲の報告をbboxで取得し、
  難易度ごとの色で描く（表示専用。経路のペナルティはWorkerがD1から組み立てる）。
  線をタップすると報告カードが開き、「この道を避ける」「通行止めにする」で
  `PersonalAvoidStore`（端末内JSON、100区間×20点）に登録する。登録すると
  `personal_avoid` が変わるので経路を取り直す。
- プレビューは「考慮した報告 N件」と「経路上に残った報告 M件」を出し、押し歩き以上が
  残っていれば「避けきれませんでした」を1回だけ添える。残った区間は同じ難易度色の
  半透明ハイライトで地図上に示す（6色目を足さない）。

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
  （VPSとナビ用ルーターが要る。この環境では実施できない）
- Phase 2: Worker `/api/nav/route` — 済（`node --test worker/`）
- Phase 3: MapLibre地図・経路プレビュー — **済**（地図、現在地、長押し目的地、
  `geo:`/Googleマップ共有、経路線、距離/目安/考慮した報告N件、走行開始）
- Phase 4: ナビ制御 — **済**（nav-core、前景サービス、TTS、画面オフ、逸脱・
  再ルート・到着、通知の間引き、一時停止、停止検知）
- Phase 5: 回避と表示 — **済**（報告オーバーレイ、タップで報告カード、
  個人回避リスト（端末内・最大100区間×20点）、考慮/経路上に残った件数、
  残った押し歩き以上のハイライト）
- Phase 6: 電池測定（§7.1）、OEM対策 — **未**（実機2台が必要。測るまで
  「省電力」を名乗らない）

## 検証済み / 未検証

済み（この環境で実行）:

```sh
cd android
gradle :shared:jvmTest              # nav-core + ヘルパーのJVMテスト（42件）
gradle :composeApp:assembleDebug     # APK
gradle :composeApp:lintDebug         # 0 errors
```

（JAVA_HOME は `jlink` を含むJDKを指すこと。）

未検証（実機が要る。数値を名乗らない）:

- 実際のGPSでの吸着・案内タイミング、実機の日本語TTS音声の有無
- 画面オフ1時間の電池消費（§7.1）と、OEMのバックグラウンド制限
- 実際のタイル配信での描画品質、経路線・報告レイヤの見え方
- 報告のタップ判定（44dp未満の細い線をどこまで拾えるか）
- Play Console の前景サービス用途申告

## わかっている制限（実装済みの範囲で、意図的に残しているもの）

- 報告は最初の1ページ（200件）だけ描く。`next_cursor` は使っていないので、
  200件を超える範囲では一部の報告が出ない（プレビューの件数も同じ範囲）。
- 一時停止は位置取得を10秒間隔に落とし、地図の追従を止める。Composeの描画自体は
  止めていない（画面オフでは描画されないため実害がない）。
- 到着・停止・通知の「停止」の3経路以外でサービスが落ちた場合、案内は復帰しない。
  30秒fixが無ければ「案内が止まっています」を出して電池最適化の設定へ誘導するまで。
- 回避リストは端末内のみで、Webや他端末とは同期しない（§14-5）。削除は
  回避リストダイアログから。
- 音声はOSの日本語TTSのみ。無い端末はビープ＋振動＋「音声なし」表示。
- 報告の投稿・確認はアプリに無い（Webのまま、§1 非目的）。
- ルートの新規作成はアプリに無い（Webのプランナー。§10/§14の2026-11-08改訂）。
