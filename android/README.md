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
  （吸着・バンド案内・逸脱・再ルート要求・到着）。設計書 §6 を実装。
  壁時計は読まず、fixのタイムスタンプのみで駆動するので合成トレースで
  そのままテストできる。
- `RouteLink` はWebの `?route=` リンクと同じ `points=lat,lng;…` 形式を１つの
  デコーダで扱う。50点・1km間隔のゲートもWeb側（`src/lib/routeShare.js`）と同一。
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

- Phase 1: GraphHopperスパイク（VPS・関東OSM抽出で応答・メモリ実測）
- Phase 3: MapLibreベクタータイル地図・経路プレビュー描画
- Phase 4: NavService の位置取得/TTS/画面オフ案内（`NavService.kt` の TODO）
- Phase 5: 個人回避リスト（端末内）・報告オーバーレイ・考慮件数表示
- Phase 6: 電池測定（§7.1、実測前に省電力を名乗らない）

`NavService` / `MainActivity` / `RouteClient` は骨格であり、この状態での実機動作は
想定していない。Worker側（`worker/index.js` の `POST /api/nav/route`）と
`worker/navModel.js` は `node --test worker/` で検証済み。
