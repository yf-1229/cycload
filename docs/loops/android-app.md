# Loop: finish the Android app (`android/`)

The loop this file describes is the one a session runs when it is asked to keep
working on the Android app until `android/README.md`'s phase table has nothing
left that this environment can do.

| Element | Fill in |
| --- | --- |
| **Trigger** | A session is asked to continue the Android app work to completion (2026-11-22: "LOOPを回し続けて…実装を続けて"). One iteration = one in-scope item from `android/README.md` フェーズの状況 / 未実装の細部, implemented and gated. |
| **Scope** — paths, branch | `android/shared`, `android/composeApp`, `android/*.gradle.kts`, `android/gradle/libs.versions.toml`, `android/README.md`, `docs/`. Branch `yf-1229/nightly`. No web (`src/`, `worker/`) changes: this loop is the app only. |
| **Permission** — automatic vs. human approval | Automatic: read, edit the paths above, run the gate, `git commit` locally. Human approval: `git push`, `wrangler deploy`, new dependencies outside the existing version catalog, and anything that needs a device (Phase 6) or a VPS (Phase 1). |
| **Verification gate** — expected result, exact command | `cd android && gradle :shared:jvmTest :composeApp:assembleDebug :composeApp:lintDebug` → `BUILD SUCCESSFUL`, all JVM tests pass, lint `0 errors`. If a web file was touched (it should not be), also `npm test` at the repo root → 0 failures. Gradle needs `JAVA_HOME` pointing at a full JDK (one with `jlink`) and `android/local.properties` with `sdk.dir`. |
| **Budget** — wall time, iterations, tool calls | 6 iterations, ~2h wall clock, ~200 tool calls in this session. |
| **Stop / escalation** | Stop when no in-scope item remains; on budget exhaustion; when the same failure repeats three times; when the item needs a device, an emulator with a system image, a VPS or a deployed Worker (Phase 1, Phase 6, Play Console, `NAV_ROUTER_URL`); or when the scope turns out to be ambiguous (a product decision, e.g. keyboard waypoint placement on the web). On those, record the state below and report instead of inventing a workaround. |
| **Reporting** — where the result and log go | This file's run log, `android/README.md` フェーズの状況, and the session's final answer. Commits are local; pushing is a human step. |

## Run log

### Run 1 — 2026-11-22

Starting state: Phase 3 (map + route preview) and Phase 4 (foreground service,
TTS, screen-off, reroute, arrival) landed in `976d730`, gated green. Remaining
in scope: Phase 5 (personal avoid list, report overlay, 考慮/残り counts) and the
細部 listed in `android/README.md`. Out of scope by stop condition: Phase 1
(GraphHopper VPS spike), Phase 6 (battery measurement), Play Console.

### Run 2 — 2026-11-22

Item: Phase 5 — report overlay, 考慮/経路上に残った counts, personal avoid list.
Done: `shared/navcore` gained `RoadReport`/`ReportJson` (both `road_geometry`
shapes, bad points dropped), the `reportsOnRoute()` corridor test (30m, ported
from `src/lib/routeSuggest.js`), `PersonalAvoid` with its codec, decimation and
the 100×20 caps, and `ReportGeoJson` (per-difficulty collections carrying `id`).
The app gained `ReportClient` (bbox, 350ms debounce, first page), per-difficulty
MapLibre layers with tap-to-select, a report card whose この道を避ける /
通行止めにする write `personal_avoid.json`, the 経路上に残った報告 line with one
避けきれませんでした, and a route re-fetch when the list changes.
Gate: green (then 40 tests). Commit `6b842ce`.

### Run 3 — 2026-11-22

Item: the 細部 list — pause, follow toggle, guidance-stopped detection, and the
§5.5 highlight of what stayed on the line.
Done: `pausedLocationPolicy()` (10s) and `isGuidanceStale()` (30s) in `shared`
with tests; `NavService` ACTION_PAUSE/ACTION_RESUME (a fix cannot undo the pause);
`NavSession` gains `paused` + `lastFixAt`; the HUD pauses/resumes, a background
tap toggles 全体表示/追従 (§8), 全体表示 stops following so the camera does not
snap back, and a 30s fix gap shows 案内が止まっています with the battery-optimisation
setting. Remaining 押し歩き/通れない reports on the line are highlighted in their
own colour at 28% opacity (no sixth colour).
Gate: green — 42 JVM tests, assembleDebug, lint 0 errors.

### Run 4 — 2026-11-22 — stopped

Docs updated (`android/README.md` phase table + わかっている制限, `AGENTS.md`).
Final gate: `:shared:jvmTest` 42/42, `:composeApp:assembleDebug` BUILD SUCCESSFUL,
`:composeApp:lintDebug` 0 errors (27 warnings, all dependency-version notices).
`npm test` was last run in the Phase 3/4 session at 247 passing; no web file was
touched by this loop.

Stopped on the stop condition, not on budget: every remaining item needs
something this environment does not have —

- **Phase 1** (GraphHopper spike: response time, memory, buffer radius): needs a
  VPS, a Kanto OSM extract and `NAV_ROUTER_URL`. `POST /api/nav/route` answers
  503 without it, so the app's route fetch cannot be exercised end to end here.
- **Phase 6** (battery §7.1, OEM behaviour): needs two physical phones. Until
  measured, no 省電力 claim.
- **Play Console** foreground-service declaration, and a device/emulator pass for
  GPS, the Japanese TTS voice, tap targets on thin report lines, and the map's
  look. A system image could be downloaded but the network here is ~0.4 MB/s, so
  the 1.5GB image plus an AVD was abandoned rather than faked.

Resuming: start with the Phase 6 measurement if a device appears; otherwise the
next code-shaped item is report pagination (`next_cursor` is fetched but unused),
which matters only in viewports holding more than 200 reports.
