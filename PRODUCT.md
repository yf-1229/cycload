# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

Web app (`cycload.branchead.com`, primary and shipped) and the Android KMP navigation app (`android/`, pre-release) are co-equal first-class surfaces. Design work touching either must consult the matching native reference before visual decisions.

## Users

Cyclists in Japan, in two equally weighted situations:

- **Daily urban riding** — commuting and errands on streets they already know. The job is picking a street that is actually passable today: not a 段差, a 砂利 stretch, a 通行止め, or a forced 押し歩き.
- **Planned leisure rides** — longer rides and touring, planned before going out. The job is building a route and knowing in advance where it will be uncomfortable.

Nobody is required to register, and contributions come from riders who happen to be on a road right now.

## Product Purpose

Cycload is a shared map of how hard roads are to ride. Riders contribute 走りにくさ (快適・注意・避けたい・押し歩き・通れない) with reasons, drawn along the real road geometry; anyone can read the same map, draw a bicycle route, and hand that route to the Android app for voice navigation.

Success is **trustworthy coverage**: a rider's own area has reports, the reports are recent, and they are believable — because coverage density and the 3-confirmation model with 30-day expiry are what make the map worth opening. Raw contribution count alone is not success.

## Positioning

Every road judgment is a crowd-sourced, confirmation-backed claim about ridability, drawn as geometry the rider can act on — not a rating, not a photo wall, and not a proprietary traffic score. Three independent confirmations promote a report; a confirmation expires after 30 days, so the map cannot quietly present a two-year-old closure as current. No account is needed, and no personal location trail is used to decide who may contribute. A neighbouring map product cannot truthfully copy this because it would have to give up accounts and permanent hazard records to do so.

## Operating Context

- Used on a phone, outdoors, one-handed, and briefly, at the moment of riding or standing beside a road; also used at a desk while planning a route.
- Reports must survive being judged against what the rider sees: 現地の標識・路面表示 always outrank the map, and the product says so.
- Posting and confirming are accepted only from Japan (Cloudflare `request.cf.country === 'JP'`). Reading the map is not restricted.
- The route loop crosses surfaces: draw on the web (`?route=` share link or `cycload://route` handoff, ≤50 points, ≤1km spacing), then navigate in the Android app with Japanese voice guidance; the received point list is authoritative and the app does not recompute it.
- Moderation is a human task in `/admin/`: flags are reviewed and kept, hidden, or deleted by a person; AI analysis is advisory only.
- Operators run everything on Cloudflare (Worker + D1 + Workers AI), deploy manually, and use `npm test` as the gate.

## Capabilities and Constraints

Confirmed behaviour (details and rationale live in `AGENTS.md`):

- **Road reports** — 5-level 走りにくさ plus reasons (段差・砂利・急坂・工事・通行止めなど), geometry snapped to the bicycle router; ≤500 points, ≤1km between points, ≤10km total.
- **Information reports** — places such as 駐輪場, snapped to the nearest road; helpful votes.
- **Verification** — 3 independent confirmations promote a report; confirmations expire after 30 days; `last_confirmed_at` is the newest confirmation inside the cutoff and renders as nothing when expired, never 「0日前」.
- **Aggregation** — overlapping road geometry is grouped with averages, and a strongly divergent fresh report stays visible as `recent_average`.
- **Freshness and coverage** — age labels (今日／n日前／nか月前／n年前); an optional ~1.1km coverage grid over already-loaded reports. A colourless cell means unreported **or not yet loaded**, never "surveyed and clear".
- **Route planning** — bicycle routing, ≤50 waypoints with ≤1km spacing, drag/delete/undo, alternates (おすすめ／大通り優先／裏道優先), a 通りにくい report corridor check, detour proposals, GPX import/export, `?route=` sharing, and the last three routes kept on-device only.
- **Navigation handoff** — `cycload://route?points=…` opens the Android app; nav-core does windowed snapping, 200/60/15m guidance bands, 5s off-route detection with capped rerouting, 25m arrival, and route selection that avoids reports server-side.
- **Reference layer (beta, default off)** — OSM cycleways and Tokyo open data as a separate attributed layer, never written to reports and never mixed into aggregation.
- **Abuse controls** — hCaptcha server-side verification when the API is used, origin-gated mutations, per-/64 and per-IP HMAC buckets purged by cron, report-scoped dedupe tokens, no permanent personal identifiers.
- **No photos.** Photo upload was removed along with R2; do not reintroduce upload surfaces.
- **No accounts and no server-side geolocation.** 現在地 moves the map in the browser; location is never sent as proof of posting or confirming eligibility.
- **Language** — Japanese is the default UI, with an English entry at `/en/`; Android mirrors this through `values/` and `values-en/`. Navigation voice guidance stays ja-JP.

Open or undecided facts:

- Production GraphHopper is not built yet (issue #38); OSRM is the default navigation engine.
- The Android app has no Play listing, so the app-link surfaces say it is 準備中; release phases are per the design spec.
- Keyboard-only waypoint placement on the map is a known, deliberate limitation. Whether to support it is an open product decision, not a bug to patch.

## Brand Commitments

- Name: **Cycload**. Part of the **branchead** family alongside branchead.com and mask, which share one set of design tokens and self-hosted Geist/Geist Mono fonts; the favicon doubles as the in-app brand mark (ink rounded square, paper route, one ember destination dot).
- There is no accent colour beyond the ember logo mark, and map data colours encode ridability rather than brand.
- Tone: plain, specific Japanese that states what a feature does and what it cannot promise — e.g. colourless areas mean unreported or unloaded, and a detour proposal is not a clearance guarantee. No safety claims, no inflated certainty.
- Terms, privacy, and a contact address for feedback are public, and deletion requests have an in-product route.

## Evidence on Hand

- Shipped product: `https://cycload.branchead.com/` (Cloudflare Worker `cycload-api` serving `dist/` and `/api/*`).
- Rider-facing how-to: `docs/usage.md`. Moderation policy: `MODERATION.md`. Operational and architectural truth: `AGENTS.md`.
- Real screenshots at 390 and 1365 widths in `docs/images/issue-17/`, `docs/pr/`, `docs/screenshots/`.
- Design specs: `docs/superpowers/specs/2026-11-08-web-route-nav-integration.md`, `2026-11-01-android-navigation-design.md`.
- Absent: no testimonials, no usage metrics, no press, no user research artefacts in the repository. Do not invent any.

## Product Principles

1. **Trust is earned per report.** Confirmation count, confirmation recency, and visible provenance decide what the map claims; a single voice never closes a road.
2. **Anonymous is a precondition, not a feature.** Registration, permanent hazard records tied to a person, and location-as-credential are all out of scope.
3. **The map is the workspace.** Reading, posting, and planning happen over the map; a contributed report costs a few taps and no form-filling ceremony.
4. **Humans judge, automation advises.** Jev and routing scores inform; they never hide, delete, or promise safety on their own.
5. **Say exactly what the data means.** Unreported is not clear, a route is not a guarantee, and an expired confirmation is silence rather than 「0日前」.

## Accessibility & Inclusion

- Web targets WCAG-minded practice: 44px minimum interactive targets, visible field boundaries, text/divider strengthening under `prefers-contrast: more`, reduced-motion support, focus trapping and restoration in dialogs, and keyboard reachability of every report through transparent overlay buttons over the MapLibre canvas.
- Known gap, deliberate and unresolved: route and road waypoints can only be placed or moved with a pointer, so both primary flows are incomplete without one.
- Native target: Android TalkBack semantics and system text scaling on the Compose surfaces, with ja-JP guidance speech.
