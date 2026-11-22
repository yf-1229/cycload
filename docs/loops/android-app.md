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
