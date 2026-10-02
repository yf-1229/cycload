# Cycload — Agent Guide

## Dev

```sh
npm install        # install dependencies
cp .env.example .env  # optional; app works without it (localStorage demo mode)
npm run dev        # Vite dev server
npm run build      # production build → dist/
npm run preview    # preview production build
```

Tests use Node.js `node:test` (`npm test` runs `node --test`), including Worker and library tests. No lint or typecheck scripts are configured.

## Key Config

- `vite.config.js` sets `base: '/cycload/'` — needed for GitHub Pages. Dev server uses this too.
- All env vars must be prefixed `VITE_` to be exposed to client code.
- Without `VITE_API_ENDPOINT`, the app runs in **demo mode** using localStorage only (hCaptcha skipped). A banner is shown.
- `VITE_API_ENDPOINT` points to the Cloudflare Worker URL (e.g., `https://cycload-api.xxx.workers.dev`).
- Optional manually drawn route Google Maps display: `VITE_GOOGLE_MAPS_API_KEY` enables the on-demand background map. Without it, drawing and GPX export still work and the button explains the feature is unavailable. Google displays the user's ordered waypoint polyline with start/end pins; it does not calculate a route or provide turn-by-turn navigation.
- For production, enable billing and the Maps JavaScript API in Google Cloud. Restrict the browser key by HTTP referrer to the GitHub Pages domain and dev localhost origins, and restrict API access to Maps JavaScript API. The key is public in the client build; do not treat it as a server secret.

## Architecture

- **src/lib/storage.js**: Unified data layer. Calls Cloudflare Worker when `VITE_API_ENDPOINT` is set, otherwise reads/writes localStorage (key `cycload_reports`). Exports `isApiConfigured`. All requests carry a 15s `AbortSignal.timeout`, and error bodies are parsed defensively so a non-JSON (HTML) response still surfaces a Japanese message.
- **src/lib/reportAggregation.js**: Groups road reports whose geometry cells overlap, computes averages, and keeps `recent_average` so a fresh report that diverges strongly is still shown in the popup. `roadCells()` is memoized in a `WeakMap` together with the segment's bounding box, and `roadsOverlap()` rejects disjoint boxes before touching the cell sets — without that, a 200-report viewport of 10km/500-point roads blocks the main thread for 1.7s on every map pan, because the pairwise scan is O(n²). Both are required: memoization alone still cost 1.7s, the box test alone leaves the per-report geometry walk.
- **Map movement cost** (`src/lib/debounce.js`, `src/App.jsx`): a scroll-wheel zoom or a momentum drag ends several times in quick succession, and every `moveend` would otherwise be its own request plus a full re-aggregation. `handleBoundsChange` runs through a 250ms debouncer, so one pan is one request. Stale responses were already discarded by the `requestId` guard, but the requests still went out.
- **src/lib/roadGeometry.js**: Normalizes `road_geometry` (plain array or `{ points, usage_label }`) and drops any point that is not a finite lat/lng pair, because Leaflet throws on NaN and silently reads `null` as latitude 0. `getRoadPoints()` is called for every report on every render, so it returns the stored array untouched when every coordinate is already a finite number instead of copying it twice; only malformed or string-typed geometry is rebuilt. The `usage_label: "unused"` branch is currently unused — no code writes that value; the old-report discard happens client-side instead.
- **src/lib/bicycleRouting.js**: Snaps selected waypoints to an OpenStreetMap **bicycle router** (`routing.openstreetmap.de` OSRM). `VITE_ROUTER_URL` selects direct OSRM, `VITE_API_ENDPOINT` selects the Worker proxy, and neither set keeps the public OSRM demo fallback. The Worker proxy is the default when an API endpoint exists because it solves browser CORS and cross-user rate limiting, while its upstream can be swapped without a client rebuild. A direct self-hosted OSRM needs a CORS-enabled reverse proxy because `osrm-routed` emits no CORS headers. The proxy accepts at most 500 coordinates, matching `MAX_ROAD_POINTS`; road reports are not client-side point-count-capped because `canAddRoadPoint()` only bounds spacing and the 10km total. `src/lib/routing.js` holds the throttled fetch and its 15s deadline; without it a stalled public router leaves the route actions permanently disabled. Its `resetRouteThrottle()` releases the pending 1s slot for tests only — the pacing itself is production behavior, but the slot is module state, so a test file that routes must clear it in `beforeEach` alongside any cache reset or every test spends its predecessor's remaining second (that leak alone put `npm test` at 15s). `RangeError` is reserved for problems with the *user's* waypoints — a sparse or over-long reply from the router returns `null` so the caller falls back to a straight line instead of blaming the user. Resolved routes are memoized in a bounded LRU (16 entries, roughly 0.7 MB at the 500-point ceiling, keyed on the exact coordinates string) because the same waypoint set comes back constantly: undo, deleting a point and putting it back, dragging a point back where it was. Each repeat used to spend a full network round trip on a byte-identical answer and, more to the point, a slot of the Worker's 90 requests per minute per IP — the 429 that budget answers with is exactly what degrades the route into a silent straight line. The lookup sits above `routing.js`, so a hit costs neither the network nor the 1s pacing slot, and every hit is deep-copied, outer array and inner `[lat, lng]` pairs alike, because `App.jsx` puts the result into React state while the GPX and Google Maps code also read it: one shared instance a caller mutates would corrupt the answer for everyone after it. Only resolved answers are cached, `null` included, since the router already refused to draw those coordinates and asking again spends budget to reach the same straight line; a thrown 429, offline, or non-OK failure never is, so the next attempt can still succeed.
- **Road report limits** (`src/lib/distance.js`, enforced identically in the client and the Worker): at most 500 points, at most 1 km between consecutive points, and at most 10 km total. The per-point rule alone bounds nothing in aggregate — 500 points 1 km apart is 499 km of "road" on a shared map. The route planner has no total cap, only a point cap: drawing a long route is legitimate, storing one is not.
- **Route planning requests** (`src/lib/routeLimits.js`, `src/App.jsx`): every waypoint costs one request to the shared public router, so adding a point is gated by `canAddRoutePoint()` (1km spacing, 50-point cap) and the routing effect is debounced by 400ms, aborting any request still in flight when the shape changes again. The public router accepts up to ~500 coordinates and times out beyond that, so an uncapped planner would spend the rest of the session waiting on failures. Road reports use `canAddRoadPoint()`, which adds the 10km total cap. Every route list the user can reach must stay within 1km between consecutive points: `canRemoveRoutePoint()` refuses a deletion that would join neighbours beyond the cap, and `canAddRoutePoint()` scans the full list because appending cannot repair a gap already in it. This keeps the route finishable; the 1km message can stay as-is because spacing refusals reject only the attempted action, leaving the user free to make the edit another way.
- **src/App.jsx / src/components/RoutePlanner.jsx / src/components/MapView.jsx**: Route editing connects the user's ordered waypoints and snaps them to the bicycle router; if the router is unavailable the app falls back to straight lines and says so. Points can be dragged, deleted, undone, and exported as GPX. On mobile, `.intro-card` and `.route-planner` keep a 64px left gutter, `calc(100% - 74px)` width, and a 45% height cap (46% below 360px, further limited by available safe-area height) so Leaflet controls remain usable and the heading stays readable: a sheet covered the route, markers, and zoom control on a 375x667 phone, while raising `.leaflet-top` instead covered the heading. At default zoom 13, the 1km spacing cap is roughly 64 screen pixels, so the planner is used at close range on small screens. Road reports go through the same router to get their stored geometry.
- **Theme and app shell** (`src/index.css`, `src/App.jsx`, `src/Admin.jsx`): The dark token block must stay a single, low-specificity `.dark` class so either page can opt in; keep every token value identical if changing its selector, because moving it off `.app-layout` was selector-only, not a palette decision. No more-specific rule currently sets these custom properties; one would now override `.dark` where it did not before, so do not introduce one. Both pages read and write `cycload_theme`: the saved preference wins, and `prefers-color-scheme` is consulted only before a choice exists. The app shell uses `height: 100vh` followed by `height: 100dvh` as a fallback; percentage height let the map extend behind mobile browser chrome or left a dead gap, and dialogs already use `dvh`.
- **Disabled buttons** (`src/index.css`): Keep the muted-surface/readable-token-text rule at the end of the file. The previous `opacity: .5` treatment drove the primary CTA label to roughly 2.4:1 contrast; the replacement preserves readable text. Its `button:disabled:not(:enabled)` selector (and hover variant) deliberately uses semantically redundant `:not(:enabled)` for specificity: it beats two-class component rules such as `.instruction-btn.primary` and `.map-action.primary`, whereas plain `button:disabled` loses and leaves those buttons looking enabled.
- **Accessibility**: Leaflet only makes `Marker` keyboard-interactive, so MapView attaches `tabindex`/`role`/`aria-label` to each report's path via the layer's `add` event. The road-mode instruction text in `src/App.jsx` is its own `role="status" aria-live="polite"` region; do not make the whole `.instruction-overlay` live, because that would re-announce its action buttons on every state change. Route planner status hints are likewise separate regions, not a live sheet. A live region must exist before its content changes or the announcement is lost; never create one region per popup or map-overlay item, since a 200-report viewport could create hundreds. The main app's first focusable element is the fixed-position skip link; `href="#map-workspace"` alone only scrolls, so `<main className="map-wrap">` needs its id and `tabIndex={-1}` to receive programmatic focus, and the fixed link must not become a flex child of the app column. ReportModal traps focus and closes on Escape, matching GoogleRouteMap; it restores focus to `returnFocusRef` (the map action button that opened it) when the former active element is gone. The overlay containing the opener is unmounted in the same commit that mounts the modal, so the effect sees `document.body` as active; treat body as “nothing was focused” rather than restoring to it, since body is always connected. In ReportModal, the custom difficulty `role="radiogroup"` carries `aria-required`, and the reason select uses native `required`; these programmatic semantics complement, rather than replace, the app's Japanese validation messages. Keyboard activation of a report's SVG path opens its popup. The suspected race—focus moving before Leaflet attaches the popup DOM—was measured and is not real: focus lands on Leaflet's popup close button, so do not add deferred or event-based focus handling without reproducing the problem first.
- **App notices** (`src/App.jsx`): The three app errors that replaced `window.alert`—geolocation unavailable, geolocation denied, and GPX generation failure—set `alertMessage` in the existing anchored `.map-notice` slot. Its `role="alert"` is deliberate because users must notice these errors, unlike the polite success toast; it replaces the load-error notice in the same slot so the two never stack, and auto-dismisses. The current-location control stays enabled while a fix is pending: native `disabled` would remove it from the tab order and change its screen-reader announcement. Instead, its handler guards repeat requests, `aria-busy`/`aria-disabled` expose pending state, and the visible label changes; clear the state on success, permission denial, timeout, unavailable geolocation, and synchronous throw. The `try/finally` around the map call is essential so a thrown map operation cannot leave the control stuck. Do not reintroduce `window.alert` or `window.confirm` for app errors; `window.confirm` remains appropriate before destructive admin actions in `src/Admin.jsx`.
- **Admin loading state** (`src/Admin.jsx`): The `loaded` flag is set only after a successful fetch, distinguishing “not loaded” from “loaded and empty”; the same empty-state sentence for both would tell the operator nothing about whether their action worked. Keep the fetch error announced with `role="alert"`.
- 投稿・確認はCloudflareが判定する接続元の国コードが日本（`request.cf.country === 'JP'`）の場合のみ受け付ける。「現在地」は地図を移動するためブラウザ内で使うが、位置情報は投稿・確認資格の証明には送信・利用しない。資格判定は接続元IPの国コードで行う。

## Routing Operations

The public upstream is the FOSSGIS OSRM bicycle server, currently OSRM v5.27.1, with data refreshed roughly every two days. Its published policy is one request per second and requires a valid User-Agent; this is why `src/lib/routing.js` paces requests per tab at 1 second. Keep that pacing.

**Self-hosting must use FOSSGIS `cbf-routing-profiles`' bike profile, not stock `osrm-backend` `profiles/bicycle.lua`.** The stock profile is a measured quality regression: its `tracktype_speeds` table is empty (so rough tracks get no speed penalty) and its speed table is much coarser. The FOSSGIS profile filters grade1–3 and makes grade4/5 unroutable. The cbf profile is BSD-licensed.

Routing is elevation-blind: neither the FOSSGIS nor stock OSRM bicycle profile uses incline, gradient, or slope, so routes ignore hills despite the app's “steep grade” concept. Valhalla is the only evaluated engine with real hill awareness; adopting it is a large change because its JSON API needs a translation layer and its public demo caps at 10 locations, below the planner's 50-waypoint limit. It is not a URL swap. BRouter was measured and rejected: its client-side graph tiles are 95.7 MiB for one tile and 546 MiB for Japan.

## Leaflet + Vite Quirk

MapView.jsx imports marker-icon.png / marker-shadow.png directly and patches `L.Icon.Default` because Vite's asset handling breaks Leaflet's default icon URLs. This is the standard workaround.

`build.assetsInlineLimit` is 0 because Vite's 4 KiB default inlined the Leaflet marker PNGs into JavaScript and the leaflet layer PNGs into CSS as base64. PNG bytes do not gzip, and inlining makes those bytes parse-blocking inside the main chunk; setting the limit to 0 emits them as real files instead. This is safe today because the app never renders a default `L.Icon.Default` marker, so the PNGs are emitted but never fetched. If a default Leaflet marker is ever rendered, its PNG becomes a second round trip instead of an inline data URI, giving one frame of a missing marker.

## hCaptcha Flow

1. Client: `@hcaptcha/react-hcaptcha` in ReportModal.jsx obtains a token for both road and information submissions.
2. Client sends report data and `hcaptcha_token` as multipart `POST /api/reports` to the Cloudflare Worker.
3. Worker (`worker/index.js`) verifies the token with `api.hcaptcha.com/siteverify` using `HCAPTCHA_SECRET`; `HCAPTCHA_SITE_KEY` is also required by the Worker.
4. On success, Worker creates the report in D1.

Demo mode (no `VITE_API_ENDPOINT`): hCaptcha is skipped entirely, data saved to localStorage.

## Cloudflare Worker

- **worker/index.js**: Single Worker handling API routes. Report submissions accept metadata and hCaptcha token; photo uploads are not supported.
- **worker/wrangler.toml**: Config with the D1 binding.
- **worker/migrations/**: D1 schema migrations.

Routes:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/reports` | List reports (D1), filtered by map bounds with cursor pagination |
| GET | `/api/route` | Proxy bicycle route requests to the configured OSRM upstream |
| POST | `/api/reports` | Create a road or information report (JP request country required; hCaptcha verified server-side) |
| POST | `/api/reports/:id/confirm` | Confirm a report; eligibility is based on JP request country, not proximity to report coordinates |
| POST | `/api/reports/:id/flags` | Queue a public report for moderation |
| POST | `/api/reports/:id/helpful` | Register a helpful vote on an information report |
| GET | `/api/admin/flags` | Queued flags with report details and the stored Jev analysis (max 200) |
| POST | `/api/admin/reports/:id/moderate` | `keep` / `hide` / `delete` a report |

All mutating rate limits are enforced inside a single conditional `INSERT ... SELECT ... WHERE (SELECT COUNT(*) ...) < N`, and D1 runs `DB.batch()` as a transaction, so concurrent requests cannot exceed a cap.

CORS never returns a wildcard: `corsHeaders()` echoes the request `Origin` only when it is in `ALLOWED_ORIGINS` (comma-separated Worker secret) or the default list (`https://yf-1229.github.io`, `http://localhost:5173`, `http://127.0.0.1:5173`). Set the secret before deploying the API somewhere else.

Deploy: `wrangler deploy`, set `HCAPTCHA_SECRET`, `HCAPTCHA_SITE_KEY`, `IP_HASH_SECRET`, `ADMIN_TOKEN`, and `ALLOWED_ORIGINS` with `wrangler secret put`. `ROUTER_URL` is optional; set it only to move routing to a self-hosted instance.

## GitHub Pages

- Active workflow: `.github/workflows/deploy.yml` — builds with `npm ci && npm run build` and deploys `dist/` via `actions/deploy-pages`.
- Build-time env: `VITE_HCAPTCHA_SITE_KEY` (Actions Secret), `VITE_API_ENDPOINT` (Actions Variable), and optional `VITE_TILE_URL` / `VITE_GOOGLE_MAPS_API_KEY` (Actions Variables).
- `.github/workflows/jekyll-gh-pages.yml` is an auto-generated template, not in use.

## Database (D1 / SQLite)

The `reports` table stores report coordinates, difficulty, geometry, moderation fields, an ephemeral rate-limit identifier, and timestamps. `report_confirmations` stores distinct HMAC confirmer identifiers for 30 days. `road_geometry` is stored as a JSON string and parsed by the Worker on read. `report_analysis` caches Jev answers per report and is read only by the admin flag queue.

The `*/10 * * * *` cron expires every rate-limit identity. `report_confirmations.created_at` is indexed (`00012`) because the cron deletes on it and the earlier indexes lead with `report_id`/`confirmer_id`, which planned as a full table scan. `helpful_votes.voter_ip` is `NOT NULL` and part of its primary key, so the cron overwrites it with a random value rather than nulling it.
