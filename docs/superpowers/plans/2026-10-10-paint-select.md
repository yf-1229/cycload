# ペイント式道路選択 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一筆書きのなぞりを道路吸着した区間・ルートに変えるペイント選択を道路報告とルート作成に入れる。

**Architecture:** なぞり raw 点列を `paintStroke.js` で waypoint 化し、既存 `fetchBicycleRoute`・デバウンス・Abort・LRU・フォールバックに流す。MapView は収集と raw 描画だけ、App は既存 `updateRoadRoute`/`updatePlannerRoute` を再利用する。

**Tech Stack:** React + react-leaflet (Leaflet 1.9.4), Vite, `node:test` (`npm test` = `node --test`)。

**Spec:** `docs/superpowers/specs/2026-10-10-paint-select-design.md`

## Global Constraints

- 道路報告は 500点・連続1km・合計10km (`MAX_ROAD_POINTS`, `MAX_POINT_INTERVAL_METERS`, `MAX_ROAD_REPORT_METERS`)、Worker と同一 enforcement。
- ルートは 50点・連続1km (`MAX_ROUTE_PLANNER_POINTS`)、`canAddRoutePoint`/`canRemoveRoutePoint` の判定を変えない。
- ルーターは 1秒スロットル (`src/lib/routing.js`)、Worker `/api/route` プロキシ優先、90回/分/IP、LRU 16件、失敗時は直線フォールバック、RangeError はユーザー側問題のみ。
- ストローク確定で1リクエストのみ、中間プレビューでは要求しない。既存 400ms デバウンス・Abort を再利用する。
- 操作は一本指=描画・二本指=移動、消しゴム分断時は最長連続区間を残す、タップ配置は併存し殺さない。
- 44pxターゲット以上、既存 live-region 構成 (`role=status` 分離) を崩さない、新規フォーカストラップなし。
- 文言は日本語、既存注意文を流用。長い一筆専用の一文のみ追加: 「なぞりが長すぎます。短く区切ってください。」

## Review Focus

- 無移動の単タップが従来通り単点追加になること (後方互換)。
- ストローク途中で二本指になったら描画を破棄し地図操作を優先すること。
- 上限超えの一筆が拒否ではなく確定時注意＋生線残置になること。
- 消しゴムで全消ししたら idle に戻り、次の描画ができること。
- 連続した描き直しで古いルート要求が新しい結果を上書きしないこと (Abort + requestId)。

---

### Task 1: `paintStroke.js` — 間引きと waypoint 化

**Files:**
- Create: `src/lib/paintStroke.js`
- Test: `src/lib/paintStroke.test.js`

**Interfaces:**
- Consumes: `distanceMeters`, `pathDistanceMeters`, `limitPathPoints` from `src/lib/distance.js`; `canAddRoadPoint`, `canAddRoutePoint` from `src/lib/routeLimits.js`; `decimateToPlannerPoints` from `src/lib/gpx.js`.
- Produces (used by Tasks 2–4, exact names):
  - `collectStrokePoint(prev: {lat,lng} | null, next: {lat,lng}, minMeters = 5) -> boolean`
  - `strokeToWaypoints(raw: Array<{lat,lng}>, kind: 'road' | 'route') -> { ok: true, waypoints: Array<{lat,lng}> } | { ok: false, reason: 'too-long' | 'too-many' | 'too-few' }`

- [ ] **Step 1: Write the failing test**

```js
// src/lib/paintStroke.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectStrokePoint, strokeToWaypoints } from './paintStroke.js'

test('5m未満の移動はrawに追加しない', () => {
  assert.equal(collectStrokePoint({ lat: 35, lng: 139 }, { lat: 35.00001, lng: 139 }), false)
  assert.equal(collectStrokePoint({ lat: 35, lng: 139 }, { lat: 35.001, lng: 139 }), true)
  assert.equal(collectStrokePoint(null, { lat: 35, lng: 139 }), true)
})

test('約2kmの直線なぞりはrouteでtoo-longになる', () => {
  const raw = [{ lat: 35, lng: 139 }, { lat: 35.018, lng: 139 }]
  assert.deepEqual(strokeToWaypoints(raw, 'route'), { ok: false, reason: 'too-long' })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/lib/paintStroke.test.js`
Expected: FAIL with "Cannot find module './paintStroke.js'".

- [ ] **Step 3: Implement `collectStrokePoint` and `strokeToWaypoints` in `src/lib/paintStroke.js`**

`collectStrokePoint` は `distanceMeters(prev, next) >= minMeters`（`prev` null は true）。`strokeToWaypoints` は: 不正点除去→隣接重複除去→`kind === 'route'` は `decimateToPlannerPoints` 互換の距離歩行で 50点化（総距離/49 が 1km 超なら `{ ok: false, reason: 'too-long' }`、実装は `gpx.js` の式を流用せず `decimateToPlannerPoints` に `[lat,lng]` 変換して委譲し例外を `too-long` に写像）→`kind === 'road'` は `limitPathPoints(raw, 500)` で 500点化→全隣接間隔を `canAddRoadPoint`/`canAddRoutePoint` 相当で走査し違反で `{ ok: false, reason: 'too-long' }`（50点超は `too-many`）→2点未満は `{ ok: false, reason: 'too-few' }`。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test src/lib/paintStroke.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/paintStroke.js src/lib/paintStroke.test.js
git commit -m "ペイントなぞりの間引きとwaypoint化を追加"
```

### Task 2: `paintStroke.js` — 消しゴム

**Files:**
- Modify: `src/lib/paintStroke.js`
- Test: `src/lib/paintStroke.test.js`

**Interfaces:**
- Consumes: Task 1 の `strokeToWaypoints`（再スナップ前検証に使うのは Task 4、ここでは純粋な点列操作のみ）。
- Produces:
  - `applyEraser(points: Array<{lat,lng}>, trail: Array<{lat,lng}>, radiusMeters: number) -> Array<{lat,lng}>`（最長連続区間、空も可）

- [ ] **Step 1: Write the failing test**

```js
test('消しゴムは半径内の点を抜き最長区間を残す', () => {
  const line = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ lat: 35 + i * 0.001, lng: 139 }))
  const rest = applyEraser(line, [{ lat: 35.004, lng: 139 }], 150)
  assert.ok(rest.length >= 4 && rest.length < 9)
})

test('全消しは空配列になる', () => {
  const line = [{ lat: 35, lng: 139 }, { lat: 35.001, lng: 139 }]
  assert.deepEqual(applyEraser(line, line, 200), [])
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/lib/paintStroke.test.js`
Expected: FAIL with "applyEraser is not a function".

- [ ] **Step 3: Implement `applyEraser(points, trail, radiusMeters)` in `src/lib/paintStroke.js`**

各点と trail 全点の `distanceMeters` が `radiusMeters` 以内なら除去マークし、残りの最長連続 run を返す（同長は先勝ち）。`trail` 空・`radiusMeters` 非正は元の配列のコピーを返す。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test src/lib/paintStroke.test.js`
Expected: PASS.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: 全 PASS（既存 throttle・cache リセット作法に影響しないこと）。

- [ ] **Step 6: Commit**

```bash
git add src/lib/paintStroke.js src/lib/paintStroke.test.js
git commit -m "ペイント消しゴムの分断と最長区間残しを追加"
```

### Task 3: MapView — PaintHandler と描画層

**Files:**
- Modify: `src/components/MapView.jsx`

**Interfaces:**
- Consumes: Task 1–2 の `collectStrokePoint`（収集間引きのみ、waypoint 化は App 側）。
- Produces (props, exact names — Task 4 が使う):
  - `paintMode: 'pen' | 'eraser' | null`（null = 従来タップ配置）
  - `rawStroke: Array<{lat,lng}>`、`onPaintStroke(points, isFinal: boolean)`、`onPaintErase({ trail, radiusMeters })`（半径は MapView 側で 20px→m 換算済み）
  - 描画中は `MapContainer` の `dragging={false}`（他は既存通り）、`touch-action: none` は描画コンテナ要素に限定

- [ ] **Step 1: Implement `PaintHandler` in `src/components/MapView.jsx`**

既存 `ClickHandler` と同位置に `PaintHandler({ active, onStroke, onErase })` を追加: `active` が falsy なら何もしない。`map.getContainer()` に `pointerdown/move/up/cancel` を登録し、単一ポインタ（`event.isPrimary` かつ押下中ボタン数 1）のみ追跡、二本目の `pointerdown` で破棄（`onStroke([], false)` で破棄通知）。`pointermove` は `requestAnimationFrame` で束ね、`collectStrokePoint(last, latlng)` が true のものだけ `onStroke(next, false)`。`pointerup` で `onStroke(done, true)`。消しゴムは確定時に 20px 相当をズームから m 換算した `radiusMeters` と共に `onPaintErase({ trail, radiusMeters })` を呼ぶ。既存 `ClickHandler` は `paintMode != null` の間は発火させない（`active={isAddingMode && paintMode == null}`）。

- [ ] **Step 2: Render raw stroke and toggle dragging**

`rawStroke.length > 1` のとき既存色より細い半透明 Polyline（`color="#087f5b" weight={3} opacity={0.6}`、route モード時は `#2563eb`）を描く。`MapContainer` に `dragging={!(paintMode != null)}` を渡す（pinch/scroll は変更なし）。

- [ ] **Step 3: Verify build and tests**

Run: `npm test`
Expected: PASS（MapView に単体テストなし、回帰のみ）。

Run: `npm run build`
Expected: 成功。

- [ ] **Step 4: Commit**

```bash
git add src/components/MapView.jsx
git commit -m "ペイント描画ハンドラと生線プレビューを追加"
```

### Task 4: App — ツール切替・確定・Undo

**Files:**
- Modify: `src/App.jsx`

**Interfaces:**
- Consumes: Task 1 の `strokeToWaypoints`、Task 2 の `applyEraser`、Task 3 の props、既存 `updateRoadRoute`/`updatePlannerRoute`、`handleMapClick`、`ROUTE_SPACING_NOTICE`。
- Produces: なし（終端。Task 5 は文言・CSS のみ）。

- [ ] **Step 1: Add `paintMode` + `rawStroke` state and stroke finalize**

`paintMode`（`null` 初期＝従来タップ）と `rawStroke` を追加。`onPaintStroke(points, isFinal)` は `setRawStroke(points)` し、`isFinal` でのみ: ペンなら `strokeToWaypoints(points, mode === 'route' ? 'route' : 'road')` → `!ok` なら生線残置＋既存注意（`too-long` は道路「なぞりが長すぎます。短く区切ってください。」／ルート `ROUTE_SPACING_NOTICE`、`too-many` は上限文言）→`ok` なら road は `setSelectedPoints(waypoints); updateRoadRoute(waypoints)`、route は `setPlannerPoints(waypoints)`（既存 400ms effect が要求する）し `setRawStroke([])`。消しゴム確定（`onPaintErase`）は `applyEraser(rawOrSelected, trail, radiusM)` →空なら idle（`setRawStroke([])` のみ）→非空なら上と同じ確定パスへ。

- [ ] **Step 2: Keep tap placement and disable long-press in paint mode**

`ClickHandler` 側の gating（Task 3）と合わせ、`handleMapClick` の先頭で `paintMode != null` なら return。`press.js` の長押しはタップモード専用のままにし、ペンモードでは呼ばない（分岐のみ、press.js 自体は変更なし）。Undo はストローク単位: road は `handleUndoLastPoint` のまま（waypoint 置換なので実質ストローク単位）、route は `undoRoutePoint` のまま＋確定直後は alternatives 破棄（既存通り）。

- [ ] **Step 3: Verify eraser radius handoff**

Task 3 の `onPaintErase({ trail, radiusMeters })` が 20px→m 換算済みであることを確認し、App は換算せずそのまま `applyEraser(points, trail, radiusMeters)` に渡す。

- [ ] **Step 4: Verify**

Run: `npm test`
Expected: PASS。

Run: `npm run build`
Expected: 成功。

- [ ] **Step 5: Commit**

```bash
git add src/App.jsx src/components/MapView.jsx
git commit -m "ペイント確定と消しゴム再スナップを配線"
```

### Task 5: 文言・CSS・最終確認

**Files:**
- Modify: `src/index.css`, `src/components/RoutePlanner.jsx`, `src/App.jsx`（ヒント文言のみ）

**Interfaces:**
- Consumes: Task 3–4 の UI（ツール切替ボタンの class 名は本タスクで確定）。

- [ ] **Step 1: Add tool toggle styles and hint copy**

`.paint-tools`（44px以上のボタン、既存 `.instruction-btn` を流用し新規定義を増やさない）と `.paint-raw-line` は使わず Polyline props のままにする。ヒント: road モードで `paintMode != null` かつ coarse のとき「一本指でなぞると道路に吸着します。二本指で移動・拡大できます。」、fine は「ドラッグでなぞると道路に吸着します。」。既存 `instructionText` の分岐に追加し、長押し文言は `paintMode == null` のときのみ。

- [ ] **Step 2: Run full verification**

Run: `npm test`
Expected: PASS。

Run: `npm run build`
Expected: 成功。手動確認: 道路・ルート各1回ずつ一筆→吸着→消しゴム→Undo→確定。

- [ ] **Step 3: Commit**

```bash
git add src/index.css src/components/RoutePlanner.jsx src/App.jsx
git commit -m "ペイント切替UIとヒント文言を追加"
```
