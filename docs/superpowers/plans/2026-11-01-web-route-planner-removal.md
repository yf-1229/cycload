# Webルート作成の削除 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Webアプリからルート作成機能を削除し、報告・地図・下見に機能を絞る。ナビはAndroidアプリが持つ。

**Architecture:** `mode === 'route'` の分岐とルート専用モジュールを削除する。道路報告が使う `bicycleRouting.js`（`fetchBicycleRoute` / `snapPointToRoad`）と `paintStroke.js` は残す。共有URL・GPX・代替案比較・ペース推定はルート専用なので一緒に消す。

**Tech Stack:** React 18 + Vite + Leaflet。テストは `node --test`。WorkerはCloudflare Workers + D1。

**Spec:** `docs/superpowers/specs/2026-11-01-android-navigation-design.md`（§10）

## Global Constraints

- 依存パッケージを追加しない。
- 道路報告の制限値（1km間隔・500点・合計10km）と既存の日本語文言を変えない。
- タップ対象は44px以上を維持する。
- 各タスクの最後に `npm test` が通ること。UI変更を含むタスクは `npm run build` も通すこと。
- 共有済みの `?route=` リンクは、**エラーにせず無視する**（地図が普通に開く）。
- ルート専用と報告用が共有しているもの（`roadsOverlap()`、`distance.js`、`CycleReferenceLayer`）は消さない。

## Review Focus

- 共有済みの `?route=` リンクで白画面にならないか（無視して地図が出る）。
- 残ったUIがルート専用CSSクラスを使っていないか（`.route-text-button` は参照レイヤーの再試行ボタンが使っている）。
- 360px幅で操作バーが3ボタンになってもラベルが切れないか。
- ペン／消しゴムでの道路報告が従来どおり動くか（`strokeToWaypoints` の引数変更後）。
- 初回表示の案内カードからルート導線を消したあと、投稿への導線が残っているか。

---

### Task 1: アプリ本体からルートモードを外す

**Files:**
- Modify: `src/App.jsx`
- Modify: `src/components/MapView.jsx`

**Interfaces:**
- Consumes: `strokeToWaypoints(points)`（第2引数を渡さない。Task 2でシグネチャを縮める）、`canAddRoadPoint`, `isRoadReportTooLong`, `fetchBicycleRoute`, `snapPointToRoad`
- Produces: `mode` は `'road' | 'information' | null`。`MapView` は `routePoints`/`routeLine`/`routeComplete`/`onMoveRoutePoint` を受け取らない。

- [ ] **Step 1: `src/App.jsx` のimportを整理する**

削除: `RoutePlanner`、`fetchBicycleRouteCandidates`、`rankCandidates`、`routeToGpx`、`buildShareUrl`、`decodeRouteParam`、`copyTextToClipboard`、`shareRoute`、`canAddRoutePoint`、`canRemoveRoutePoint`、`distanceLabel`、`pathDistanceMeters`、`MAX_POINT_INTERVAL_METERS`、`distanceMeters`。

残す: `fetchBicycleRoute`、`snapPointToRoad`、`canAddRoadPoint`、`isRoadReportTooLong`、`createDebouncer`。

- [ ] **Step 2: ルート専用の定数とstateを削除する**

- `ROUTE_PLANNER_DEBOUNCE_MS`、`ROUTE_SPACING_NOTICE`、`routeRemoveNotice` を削除。
- state: `plannerRoute`, `plannerRouteStatus`, `plannerPoints`, `routeComplete`, `plannerPreference`, `plannerAlternatives`, `alternativesStatus`, `plannerNotice` を削除。
- ref: `plannerRouteRequest`, `plannerRoadAbort`, `alternativesRequest`, `alternativesAbort` を削除。
- `displayedRoute` と `manualRoute` の `useMemo` を削除。

- [ ] **Step 3: `?route=` の読み込みeffectを削除する**

`// Shared route links (?route=lat,lng;...)` で始まる `useEffect`（現行 App.jsx 144–158行）を丸ごと削除する。リンクは無視される（`URLSearchParams` を読まないので例外も出ない）。

- [ ] **Step 4: ルート専用の関数を削除する**

`updatePlannerRoute`、`mode !== 'route'` のリセットeffect、`fetchPlannerAlternatives`、`changePlannerPreference`、代替案の再採点effect、`selectPlannerAlternative`、`startRoutePlanner`、`resetRoutePlanner`、`closeRoutePlanner`、`undoRoutePoint`、`removeRoutePoint`、`moveRoutePoint`、`finishRoute`、`resumeRoute`、`downloadRoute`、`shareTargetUrl`、`handleCopyLink`、`handleShare`、`importRoutePoints` を削除する。

`resetSelection()` からは planner 関連の abort／state リセットだけを消し、`mode`・`selectedPoints`・`roadGeometry`・`routeStatus`・`paintMode`・`rawStroke` のリセットは残す。

- [ ] **Step 5: 地図クリックとペン確定を道路・情報だけにする**

`handleMapClick` から `if (mode === 'route') { ... }` ブロックを削除する。`finalizePaintStroke(waypoints)` は `setSelectedPoints(waypoints); updateRoadRoute(waypoints); setRawStroke([])` のみにする。`onPaintStroke` は `strokeToWaypoints(points)` を呼び、`too-many`/`too-long` は道路報告の文言だけにする。`onPaintErase` は `selectedPoints` だけを対象にする。

- [ ] **Step 6: JSXを更新する**

- `MapView` に渡す `routePoints`/`routeLine`/`routeComplete`/`onMoveRoutePoint` と `paintColor` を削除。`isAddingMode={Boolean(mode)}`。
- `mode === 'route' && <RoutePlanner .../>` を削除。
- キャンセルボタンは `onClick={resetSelection}` のみ。
- 操作バーの「ルートを描く」ボタンを削除し、道路投稿ボタンを `className="map-action primary"` にする（refは残す）。
- 案内カードの本文を「サイクリスト向けに、道路の情報を地図で確認し、走りにくい道を投稿できます。」に変え、`intro-primary` を `onClick={() => dismissIntro('road')}`・ラベル「道路を投稿」に、`intro-secondary` を「地図を見る」にする。
- `dismissIntro(nextMode)` から `nextMode === 'route'` の分岐を削除。

- [ ] **Step 7: `src/components/MapView.jsx` からルート描画を削除する**

- 引数から `routePoints`/`routeLine`/`routeComplete`/`onMoveRoutePoint`/`paintColor` を削除。
- `routePath`、`routeIcons`、ルートの `Polyline` 2本、ルートの `Marker` 列を削除。
- `rawStrokeColor` は `'#087f5b'` 固定にする。
- `Marker` を react-leaflet のimportから外す（`L` は `PaintHandler` と `Icon.Default` で使うので残す）。

- [ ] **Step 8: ビルドと既存テストを確認する**

Run: `npm test && npm run build`
Expected: どちらも成功。ルート専用モジュールはまだ残っていて未使用なだけ。

- [ ] **Step 9: 手動で確認する**

`npm run dev` で、(1) 道路投稿：タップで2点→決定→投稿、(2) ペンでなぞって吸着、(3) 場所投稿、(4) `?route=35.68,139.76;35.69,139.70` を付けても地図が普通に開く、を確認する。

- [ ] **Step 10: コミット**

```bash
git add src/App.jsx src/components/MapView.jsx
git commit -m "feat: remove route planner from the web app"
```

---

### Task 2: ルート専用モジュールを削除し、共有モジュールを削る

**Files:**
- Delete: `src/components/RoutePlanner.jsx`, `src/lib/routeScoring.js`, `src/lib/routeScoring.test.js`, `src/lib/routeShare.js`, `src/lib/routeShare.test.js`, `src/lib/share.js`, `src/lib/share.test.js`, `src/lib/pace.js`, `src/lib/pace.test.js`, `src/lib/gpx.js`, `src/lib/gpx.test.js`
- Modify: `src/lib/routeLimits.js`, `src/lib/routeLimits.test.js`, `src/lib/distance.js`, `src/lib/paintStroke.js`, `src/lib/paintStroke.test.js`, `src/lib/bicycleRouting.js`, `src/lib/bicycleRouting.test.js`

**Interfaces:**
- Produces: `strokeToWaypoints(raw)`（1引数）、`routeLimits.js` は `canAddRoadPoint` と `isRoadReportTooLong` のみ、`bicycleRouting.js` は `fetchBicycleRoute` / `snapPointToRoad` / `clearBicycleRouteCache` のみ。

- [ ] **Step 1: `src/lib/routeLimits.js` を道路報告だけにする**

`canAddRoutePoint`、`canRemoveRoutePoint`、`distanceLabel` を削除する。残すのは `canAddRoadPoint`、`isRoadReportTooLong`。未使用になるimport（`MAX_ROUTE_PLANNER_POINTS` など）も削除する。

- [ ] **Step 2: `src/lib/routeLimits.test.js` を道路報告のテストだけにする**

ルートの追加・削除間隔のテストを削除し、`canAddRoadPoint` の1km間隔と `isRoadReportTooLong` の10km上限のテストだけを残す。`MAX_ROUTE_PLANNER_POINTS` のimportも削除する。

- [ ] **Step 3: `src/lib/distance.js` から `MAX_ROUTE_PLANNER_POINTS` を削除する**

参照がなくなっていることを `grep -rn MAX_ROUTE_PLANNER_POINTS src worker` で確認してから削除する。

- [ ] **Step 4: `src/lib/paintStroke.js` を道路報告専用にする**

`strokeToWaypoints(raw, kind)` → `strokeToWaypoints(raw)`。`kind === 'route'` の分岐と `decimateToPlannerPoints`／`MAX_ROUTE_PLANNER_POINTS` のimportを削除する。`limitPathPoints(cleaned, 500)` と1km間隔の検証は残す。`too-many` は返さなくなるので、`src/lib/paintStroke.test.js` のルート関連ケースを削除し、`too-many` の期待値と未使用importも消す。

- [ ] **Step 5: `src/lib/bicycleRouting.js` から代替案取得を削除する**

`fetchBicycleRouteCandidates`（および代替案専用のコメント）を削除する。`reduceRoutePoints` は `fetchBicycleRoute` が使うので残す。`src/lib/bicycleRouting.test.js` の候補取得テストを削除する。

- [ ] **Step 6: ルート専用ファイルを削除する**

ここまでで参照がなくなっている。削除する:

```bash
git rm src/components/RoutePlanner.jsx \
  src/lib/routeScoring.js src/lib/routeScoring.test.js \
  src/lib/routeShare.js src/lib/routeShare.test.js \
  src/lib/share.js src/lib/share.test.js \
  src/lib/pace.js src/lib/pace.test.js \
  src/lib/gpx.js src/lib/gpx.test.js
```

- [ ] **Step 7: テストとビルドを確認する**

Run: `npm test && npm run build`
Expected: すべて成功。`grep -rn "routeScoring\|routeShare\|gpx\|pace.js" src` が空。

- [ ] **Step 8: コミット**


```bash
git add -A src/lib src/components
git commit -m "refactor: delete route-only web modules"
```

---

### Task 3: Workerの使われなくなったルートパラメータを削除する

**Files:**
- Modify: `worker/index.js`（`/api/route` ハンドラ）
- Modify: `worker/index.test.js`

**Interfaces:**
- Produces: `GET /api/route` は `coordinates` のみ受け付ける。上流URLは常に `overview=full&geometries=geojson&steps=false`。

- [ ] **Step 1: `worker/index.js` の `alternatives`/`steps` 解析を削除する**

`wantAlternatives` / `wantSteps` とその検証、上流URLの条件分岐を削除し、URLを固定文字列にする。関連コメントも、ルート作成が消えたことに合わせて短くする。

- [ ] **Step 2: `worker/index.test.js` の該当テストを削除する**

`alternatives and steps are forwarded opt-in ...` と `invalid alternatives and steps values ...` を削除する。既定URLを検証している既存テストはそのまま通ることを確認する。

- [ ] **Step 3: テストを実行する**

Run: `npm test`
Expected: PASS。

- [ ] **Step 4: コミット**

```bash
git add worker/index.js worker/index.test.js
git commit -m "refactor: drop unused route params from the worker proxy"
```

---

### Task 4: CSSを整理し、モバイルの操作バーを直す

**Files:**
- Modify: `src/index.css`
- Modify: `src/App.jsx`（`.route-text-button` の参照レイヤー再試行ボタンのクラス名）

**Interfaces:**
- Produces: `.text-button`（旧 `.route-text-button` の見た目）。`.route-*` は存在しない。

- [ ] **Step 1: 残っている利用箇所を確認する**

Run: `grep -rn "route-" src --include=*.jsx --include=*.js`
Expected: `App.jsx` の参照レイヤー再試行ボタン（`className="route-text-button"`）だけが残る。ほかは削除対象。

- [ ] **Step 2: 汎用ボタンを改名する**

`src/App.jsx` の再試行ボタンを `className="text-button"` にし、`src/index.css` の `.route-text-button` ルールを `.text-button` に改名する（`:hover` も含む）。

- [ ] **Step 3: ルート専用CSSを削除する**

削除対象: `.route-point-marker` 系、`.route-planner`（共有セレクタからは `.route-planner` の記述だけを外す）、`.route-step`、`.route-compact-hint`、`.route-stats`、`.route-point-*`、`.route-edit-actions`、`.route-confidence`、`.route-primary`、`.route-download`、`.route-preference*`、`.route-secondary`、`.route-collapsible`、`.route-pace*`、`.route-file-input`、`.route-alternatives`、`.route-alternative*`、`.route-recommended`。

`@media` 内の `.route-planner` ルール（現行 485–528行の該当行）も削除する。

- [ ] **Step 4: 操作バーの列数を合わせる**

`@media (max-width: 600px)` と `(max-width: 360px)` の `.map-actions` を `grid-template-columns: repeat(3, minmax(0, 1fr))` にする（現在地・場所投稿・道路投稿の3つ）。

- [ ] **Step 5: 幅ごとに確認する**

`npm run build` 後、360×640・375×667・デスクトップで、操作バーの3ラベルが折り返し・切れず、地図の凡例と重ならないことを確認する。重なる場合は `grid-template-columns` を `repeat(2, ...)` に戻し、現在地を2列にまたがらせる。

- [ ] **Step 6: コミット**

```bash
git add src/index.css src/App.jsx
git commit -m "style: remove route planner styles and fix the action bar"
```

---

### Task 5: ドキュメントを更新し、最終確認する

**Files:**
- Modify: `README.md`
- Modify: `AGENTS.md`

**Interfaces:**
- Produces: ルート作成・GPX・共有リンク・代替案の記述がないドキュメント。

- [ ] **Step 1: READMEを更新する**

機能表から「ルート作成」の行を削除し、技術スタックや使い方に残るルート・GPXの記述を削除する。ナビはAndroidアプリで提供する予定であることを1行追記する。

- [ ] **Step 2: AGENTS.mdを更新する**

- 「Route planning requests」（`routeLimits` の説明）からルートの制限を削除し、道路報告の制限だけにする。
- `App.jsx`/`MapView.jsx` の説明からルート作成・ポイントのドラッグ・GPX・`?route=` を削除する。
- 「Route sharing and GPX import」の段落を削除する。
- 「Route auto-proposal」の段落を削除する。
- アクセシビリティの段落にある「route and road points」を「road points」に直す。
- ペンとタップの説明は残す。

- [ ] **Step 3: 最終確認する**

Run: `npm test && npm run build && grep -rn "ルートを描く\|GPX\|route=" src README.md`
Expected: テストとビルドが成功。grepは空（`src` にルート導線が残っていない）。

- [ ] **Step 4: コミット**

```bash
git add README.md AGENTS.md
git commit -m "docs: describe the web app without the route planner"
```

---

## 完了条件

- 道路報告（タップ／ペン／消しゴム）と場所投稿が従来どおり動く。
- ルート作成・GPX・共有リンク・代替案比較・ペース推定のコードと文言が残っていない。
- `?route=` 付きURLで白画面にならない。
- 360px幅で操作バーが崩れない。
- `npm test` と `npm run build` が成功する。
