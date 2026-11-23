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

## 未実装（設計書 §12 のフェーズ）

v1 = Phase 3 + 4（案内まで）。Phase 5・6はv1.1。Phase 1 のスパイクは完了済みで、
結果は `docs/superpowers/specs/2026-11-01-router-spike-results.md`。

- Phase 3: MapLibre＋OpenFreeMapの地図、現在地、目的地指定、経路プレビュー
  （経路の出所の表示を含む）。外部リンクはプレビューへ直行。
- Phase 4: NavService の位置取得/TTS/画面オフ案内（`NavService.kt` の TODO）、
  逸脱・再ルートのUI
- v1.1 Phase 5: 個人回避リスト（端末内）・報告オーバーレイ・考慮件数表示
- v1.1 Phase 6: 電池測定（§7.1、実測前に省電力を名乗らない）

`NavService` / `MainActivity` / `RouteClient` は骨格であり、この状態での実機動作は
想定していない。Worker側（`worker/index.js` の `POST /api/nav/route`）と
`worker/navModel.js` は `node --test worker/` で検証済み。
