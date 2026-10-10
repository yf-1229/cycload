# ペイント式道路選択 — 設計仕様

- 日付: 2026-10-10
- 対象: 道路報告・ルート作成の選択ツール作り直し
- 方式: A（なぞりを間引いて waypoint 化し既存 OSRM route に流す）— 承認済み

## 1. 目的・成功基準

- ユーザーは選択したい道路の上をアバウトにペンで一筆書きし、その線に沿って道路吸着した区間・ルートを確定できる。
- 成功: アバウトな一筆でも狙った道路が選ばれ、現行の点ポチポチより早く・失敗しにくい。
- 非目的: なぞり線のそのまま保存、OSRM match 新設、キーボード配置の新規対応（製品判断待ちのため対象外）。

## 2. 制約（既存踏襲）

- 道路報告: 500点・連続1km・合計10km（`distance.js`＋`routeLimits.js`、Workerと同一 enforcement）。
- ルート: 50点・連続1km（`canAddRoutePoint`/`canRemoveRoutePoint`）。
- ルーター: FOSSGIS OSRM bicycle（`routing.js` 1秒スロットル、Worker `/api/route` プロキシ優先、90回/分/IP、LRU 16件、直線フォールバック、RangeError=ユーザー側問題のみ）。
- モバイル: 44pxターゲット、16pxフィールド、既存 live-region 構成（`role=status` 分離）を崩さない。
- テーマ・シェル・無効ボタンの既存 CSS ルールを変えない。

## 3. 検討した方式

- A（採用）: なぞり→間引き→waypoint→既存 `fetchBicycleRoute`。変更最小、制限・キャッシュ・フォールバック再利用。分岐・Uターンで誤吸着の可能性あり。
- B（不採用）: 各点を `nearest` で吸着して結ぶ。形状忠実だが N リクエストで遅く、429・1秒枠を消費する。
- C（不採用）: OSRM `match` で軌跡マッチング。最も正確だが Worker 新規 API・timestamps 合成・新レート管理が必要で重い。

## 4. 設計

### §1 操作・UI（承認済み）

- `road`/`route` モード中にペン／消しゴム切替を追加。既定はペン。
- ペイント中は片手ドラッグ無効（Leaflet `dragging: false`）、二本指ピンチ・PCホイール維持。コンテナ `touch-action: none`。
- 一本指／左ボタンの press→move→up を1ストロークとし、`requestAnimationFrame`＋最小距離（約5m/5px）で raw 点列化。二本指検出時は開始しない／キャンセル。
- PC 無移動クリックは従来の単点追加として扱い後方互換を保つ。
- 表示二層: raw は細い半透明生線、吸着後は既存色太線（道路 `#087f5b`／ルート `#2563eb` 破線）。計算中は既存 StatusHint 再利用。
- ヒント: coarse「一本指でなぞると道路に吸着します。二本指で移動・拡大できます。」、fine はマウス向け。ペイント中は長押しヒントを出さない。
- Undo はストローク単位。

### §2 データフロー・吸着（承認済み）

- 新規 `src/lib/paintStroke.js`（DOM 非依存）: raw→waypoint 化（距離ベース間引き＋既存 `decimateToPlannerPoints`/`limitPathPoints` 再利用）、消しゴム処理、分割処理。
- `canAddRoadPoint`/`canAddRoutePoint` で検証、NG 時は既存日本語注意を出す。
- waypoint 列を既存 `fetchBicycleRoute` へ（400ms デバウンス・Abort・LRU・フォールバック・RangeError→too-long）。2点時別ルート提案は既存のまま。
- `MapView` に `PaintHandler` 追加（収集・raw 描画のみ）、`App` は rawStroke state を持ち既存 `updateRoadRoute`/`updatePlannerRoute` 再利用。確定で1リクエストのみ、中間は要求しない。

### §3 消しゴム・制限・エラー（承認済み）

- 消しゴム軌跡の半径約20px相当（ズーム換算で m 化）以内の raw 点を削除。分断時は最長連続区間を残して再 waypoint 化→再スナップ（1リクエスト）。全消し時は idle。
- 長すぎる一筆は拒否せず確定時に既存注意＋生線残置。長い一筆専用一文のみ追加: 「なぞりが長すぎます。短く区切ってください。」
- 障害時は既存踏襲（429/オフライン→直線フォールバック＋直線表示 Hint）。
- 移行期は「タップで置く／なぞる」切替を残し従来操作を殺さない。

### §4 テスト・a11y・移行（承認済み）

- 単体（`node:test`）: 間引き・消しゴム分断・最長区間・制限検証。throttle・cache リセット作法を踏襲。
- 結合: 別ルート提案・GPX・共有・集約・管理画面は不変を既存テスト＋手動確認。
- a11y: ペイントはポインタ専用、代替タップ配置を残す。新規 live-region・フォーカストラップなし。
- 適用は道路・ルート同時。`press.js` 長押しはタップモードに残しペンモードでは無効化。

## 5. 変更ファイル見込み

- 新規: `src/lib/paintStroke.js`、テスト `test/paintStroke.test.js`（命名は既存則に合わせる）。
- 変更: `src/components/MapView.jsx`（PaintHandler・描画層・dragging 切替）、`src/App.jsx`（rawStroke・ツール切替・ヒント・Undo 単位）、`src/index.css`（ツール UI・生線、44px・トークン維持）、`src/components/RoutePlanner.jsx`（文言・Undo 表現の整合）。

## 6. 自己レビュー

- プレースホルダなし。要件の両義性: 消しゴム半径は「約20px相当→m換算」と明示、分割時は「最長区間残し」と明示、長文一筆は「拒否せず確定時注意」と明示。
- 既存制限・スロットル・キャッシュ・フォールバックと矛盾なし。a11y 既存方針（キーボード配置は製品判断待ち）と整合。
- 単一実装計画に収まる粒度。
