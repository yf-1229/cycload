# Phase 1 MapLibre試作 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 既存機能に触れない独立試作ページでMapLibre＋無料タイルの地形強調地図を表示し比較可能にする。

**Architecture:** 既存の複数エントリ構成（`index.html`＋`admin/index.html`）に`trial/index.html`を追加し、`maplibre-gl`は試作チャンクに分離する。表示範囲のみ`cycload_map_view`で共有し、投稿・ルート・参照レイヤーには触れない。

**Tech Stack:** Vite（複数エントリ）、maplibre-gl、無料公開ベクタタイル。

**Spec:** `docs/superpowers/specs/2026-10-10-phase1-trial-design.md`

## Global Constraints

- 既存機能（投稿・ルート・参照レイヤー・管理画面）に影響を与えない。
- 依存追加は `maplibre-gl` のみ。本体バンドルに含めず試作エントリ側だけで読む。
- 鍵不要の無料公開ベクタタイルを使用。取得元は実装時に1つへ絞り規約・帰属表示を確認する。
- OSM＋タイル提供元の帰属表示を常時表示しODbL条件を満たす。
- 自転車道（専用道・レーン・一般道）の識別を必須条件にする。
- 厳密ベンチマークは範囲外、数値は初回描画のおおよその時間程度。

## Review Focus

- WebGL非対応環境で試作ページが白紙にならず説明文が出ること（Task 2のフォールバック表示で確認）。
- タイル取得失敗・オフライン時にエラーメッセージが出ること（Task 2のエラー状態で確認）。
- `cycload_map_view`の破損値で既定表示（東京駅・ズーム13）に落ちること（Task 2の初期表示テストで確認）。
- 帰属表示が常に表示されること（Task 2の目視確認で確認）。
- 本体バンドルのサイズが試作前と変わらないこと（Task 3のビルド比較で確認）。

---

### Task 1: 試作エントリ骨格

**Files:**
- Create: `trial/index.html`, `src/trial-main.jsx`
- Modify: `vite.config.js`（rollup inputにtrial追加）、`package.json`（maplibre-gl追加）

**Interfaces:**
- Consumes: 既存`admin/index.html`の複数エントリ方式、既定表示（東京駅 `[35.6812, 139.7671]`・ズーム13）。
- Produces: `/cycload/trial/`で開く独立ページ、`window.__trialMap`なし（Task 2が所有する）。

- [ ] **Step 1: Add `maplibre-gl` dependency**

Run: `npm install maplibre-gl`
Expected: `package.json`に`maplibre-gl`が追加される。

- [ ] **Step 2: Create `trial/index.html` and `src/trial-main.jsx`**

`admin/index.html`の構成を踏襲し、root要素＋`../src/trial-main.jsx`読込の最小ページを作る。`trial-main.jsx`は「試作ページ」見出しと地図用divのみ描画する（地図初期化はTask 2）。

- [ ] **Step 3: Register the trial entry in `vite.config.js`**

`rollupOptions.input`に`trial: resolve('trial/index.html')`を追加する。

- [ ] **Step 4: Verify build**

Run: `npm run build`
Expected: 成功し`dist/trial/index.html`が出力される。

- [ ] **Step 5: Commit**

```bash
git add trial/index.html src/trial-main.jsx vite.config.js package.json package-lock.json
git commit -m "MapLibre試作の独立エントリ骨格を追加"
```

### Task 2: 試作地図の表示

**Files:**
- Create: `src/components/TrialMapView.jsx`
- Modify: `src/trial-main.jsx`（TrialMapViewの描画）

**Interfaces:**
- Consumes: Task 1の試作エントリ、`cycload_map_view`（JSON `{lat,lng,zoom}`、破損時は既定表示）。
- Produces: 地形強調スタイルの地図表示、帰属表示、WebGL非対応・タイル失敗時のメッセージ（Task 3が目視確認する）。

- [ ] **Step 1: Implement `TrialMapView` in `src/components/TrialMapView.jsx`**

無料公開ベクタタイル＋地形強調スタイルで地図を初期化する。初期表示は`cycload_map_view`（検証付き、破損時は東京駅・ズーム13）。OSM＋提供元の帰属表示を常時出す。操作系はパン・ズーム・現在地のみで44px以上の標的を保つ。WebGL非対応は`maplibregl.supported()`で判定し説明文を表示、タイル失敗は`error`イベントでメッセージを表示する。

- [ ] **Step 2: Wire into `src/trial-main.jsx`**

`TrialMapView`を描画する。既存`App.jsx`・`MapView.jsx`の変更なし。

- [ ] **Step 3: Verify build and existing suite**

Run: `npm test`
Expected: PASS（既存変更なしの回帰のみ）。

Run: `npm run build`
Expected: 成功。

- [ ] **Step 4: Commit**

```bash
git add src/components/TrialMapView.jsx src/trial-main.jsx
git commit -m "試作ページに地形強調のMapLibre地図を表示"
```

### Task 3: 比較確認と記録

**Files:**
- Modify: `docs/superpowers/specs/2026-10-10-phase1-trial-design.md`（比較結果の追記、判定のみ）

**Interfaces:**
- Consumes: Task 2の試作ページ。

- [ ] **Step 1: Run the comparison**

`npm run dev`で既存地図と試作を同一範囲で開き、道路の見やすさ・表示速度（初回のおおよその時間）・スマホ操作性を記録する。

- [ ] **Step 2: Record the verdict**

完了条件（既存に劣らない操作性＋自転車道識別）の合否だけをspec末尾に追記する。`npm run build`で本体バンドル（`dist/assets/index-*`）が試作前と同等であることを確認する。

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-10-10-phase1-trial-design.md
git commit -m "MapLibre試作の比較結果を記録"
```
