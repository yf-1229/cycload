# Web作成ルート → アプリナビの統合 — 2026-11-08の方向修正

- 日付: 2026-11-08
- 位置づけ: `2026-11-01-android-navigation-design.md` の §10（Webルート作成の廃止）と
  §14の「ルート作成機能は削除し、ナビはアプリ単体とする」を **撤回する**。IOS/Androidの
  差し替えではなく、役割分担の変更。

## 決定

1. ルート作成はWebが持つ。PC（クリックで設置・ドラッグで修正）、モバイル
   （長押し設置、ペンでなぞる）の両対応を維持する。PR #9 で削除したプランナー一式は
   revertで復元済み。
2. ナビはAndroid KMPアプリが持つ（設計書 §6 の方式）。作成済みルートでのナビを
   最重要とするため、`POST /api/nav/route` は経由地点（最大48件）
   を受け付ける。Webの `?route=` 共有リンクと `cycload://route` スキームの両方が
   アプリの入口になる。ペイロード書式は web の `points=lat,lng;…` に統一。
3. 報告ペナルティ（§5.1–5.3）は Worker 側組み立てのまま変わらない。
   `applied_report_ids` で 考慮した報告 N件 を出す方針もそのまま。
4. アプリをKMP構成にする（純Kotlin nav-core を commonMain に置き、JVMで
   単体テスト、iOSターゲットは宣言だけ先に用意）。

## 実装されたもの（2026-11-08時点、このリポジトリで検証済み）

| 範囲 | 内容 | 検証 |
|---|---|---|
| Worker | `POST /api/nav/route`: from/to/vias + personal_avoid、D1 から報告ペナルティ組み立て、GraphHopperプロキシ、90/分＋3000/日 | `node --test worker/` (全197テスト) |
| Worker 純関数 | `worker/navModel.js`: 難易度×確信度の係数、1km分割、12mバッファ、クラスタ化、50ポリゴン上限 | 同上 |
| Web | プランナー復元（作成・好み・別ルート・GPX・ペース・共有）＋ 完成画面に「経路上の報告」集約と`アプリでナビ`ボタン | `npm test` / `npm run build` |
| Android KMP | `android/`: shared(nav-core + commonTest) / composeApp骨格 | **未コンパイル**（この環境にSDKなし） |

## 未実装（設計書 §12 のフェーズ構成を踏襲）

- Phase 1: GraphHopperスパイク（VPS・関東OSM抽出、応答・メモリ・品質の実測）。
  **この結果でバッファ半径・モデル定数を見直す。**
- Phase 3: composeAppの地図（MapLibre ベクタータイル）とプレビューUI。
- Phase 4: NavService 位置取得・TTS・画面オフ案内・逸脱再ルートの実装。
- Phase 5: 個人回避リスト（端末内）、報告オーバーレイ、考慮/残留件数表示。
- Phase 6: 電池測定（§7.1）。実測前に省電力を名乗らない。

## 変えないもの

- 報告データモデル、3確認・30日の確認切れ、投稿・確認の国内限定。
- 「避けた件数」を主張しない（考慮した報告／経路上に残った報告だけを出す）。
- OSRM公開ルータの1要求/秒ペースと、Webプランナーの `GET /api/route` 利用。
