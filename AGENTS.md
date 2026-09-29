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
- **Geometry reads** (`src/lib/roadGeometry.js`): `getRoadPoints()` is called for every report on every render, so it returns the stored array untouched when every coordinate is already a finite number instead of copying it twice. Only malformed or string-typed geometry is rebuilt.
- **src/lib/roadGeometry.js**: Also normalizes `road_geometry` (plain array or `{ points, usage_label }`) and drops any point that is not a finite lat/lng pair, because Leaflet throws on NaN and silently reads `null` as latitude 0. The `usage_label: "unused"` branch is currently unused — no code writes that value; the old-report discard happens client-side instead.
- **src/lib/bicycleRouting.js**: Snaps selected waypoints to an OpenStreetMap **bicycle router** (`routing.openstreetmap.de` OSRM), not Overpass. `src/lib/routing.js` holds the throttled fetch and its 15s deadline; without it a stalled public router leaves the route actions permanently disabled. `RangeError` is reserved for problems with the *user's* waypoints — a sparse or over-long reply from the router returns `null` so the caller falls back to a straight line instead of blaming the user.
- **Road report limits** (`src/lib/distance.js`, enforced identically in the client and the Worker): at most 500 points, at most 1 km between consecutive points, and at most 10 km total. The per-point rule alone bounds nothing in aggregate — 500 points 1 km apart is 499 km of "road" on a shared map. The route planner has no total cap, only a point cap: drawing a long route is legitimate, storing one is not.
- **Route planning requests** (`src/lib/routeLimits.js`, `src/App.jsx`): every waypoint costs one request to the shared public router, so adding a point is gated by `canAddRoutePoint()` (1km spacing, 50-point cap) and the routing effect is debounced by 400ms, aborting any request still in flight when the shape changes again. The public router accepts up to ~500 coordinates and times out beyond that, so an uncapped planner would spend the rest of the session waiting on failures. Road reports use `canAddRoadPoint()`, which adds the 10km total cap.
- **src/App.jsx / src/components/RoutePlanner.jsx / src/components/MapView.jsx**: Route editing connects the user's ordered waypoints and snaps them to the bicycle router; if the router is unavailable the app falls back to straight lines and says so. Points can be dragged, deleted, undone, and exported as GPX. Road reports go through the same router to get their stored geometry.
- **Accessibility**: Leaflet only makes `Marker` keyboard-interactive, so MapView attaches `tabindex`/`role`/`aria-label` to each report's path via the layer's `add` event. ReportModal traps focus and closes on Escape, matching GoogleRouteMap.
- 投稿・確認はCloudflareが判定する接続元の国コードが日本（`request.cf.country === 'JP'`）の場合のみ受け付ける。「現在地」は地図を移動するためブラウザ内で使うが、位置情報は投稿・確認資格の証明には送信・利用しない。資格判定は接続元IPの国コードで行う。

## Leaflet + Vite Quirk

MapView.jsx imports marker-icon.png / marker-shadow.png directly and patches `L.Icon.Default` because Vite's asset handling breaks Leaflet's default icon URLs. This is the standard workaround.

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
| POST | `/api/reports` | Create a road or information report (JP request country required; hCaptcha verified server-side) |
| POST | `/api/reports/:id/confirm` | Confirm a report; eligibility is based on JP request country, not proximity to report coordinates |
| POST | `/api/reports/:id/flags` | Queue a public report for moderation |
| POST | `/api/reports/:id/helpful` | Register a helpful vote on an information report |
| GET | `/api/admin/flags` | Queued flags with report details and the stored Jev analysis (max 200) |
| POST | `/api/admin/reports/:id/moderate` | `keep` / `hide` / `delete` a report |

All mutating rate limits are enforced inside a single conditional `INSERT ... SELECT ... WHERE (SELECT COUNT(*) ...) < N`, and D1 runs `DB.batch()` as a transaction, so concurrent requests cannot exceed a cap.

CORS never returns a wildcard: `corsHeaders()` echoes the request `Origin` only when it is in `ALLOWED_ORIGINS` (comma-separated Worker secret) or the default list (`https://yf-1229.github.io`, `http://localhost:5173`, `http://127.0.0.1:5173`). Set the secret before deploying the API somewhere else.

Deploy: `wrangler deploy`, set `HCAPTCHA_SECRET`, `HCAPTCHA_SITE_KEY`, `IP_HASH_SECRET`, `ADMIN_TOKEN`, and `ALLOWED_ORIGINS` with `wrangler secret put`.

## GitHub Pages

- Active workflow: `.github/workflows/deploy.yml` — builds with `npm ci && npm run build` and deploys `dist/` via `actions/deploy-pages`.
- Build-time env: `VITE_HCAPTCHA_SITE_KEY` (Actions Secret), `VITE_API_ENDPOINT` (Actions Variable), and optional `VITE_TILE_URL` / `VITE_GOOGLE_MAPS_API_KEY` (Actions Variables).
- `.github/workflows/jekyll-gh-pages.yml` is an auto-generated template, not in use.

## Database (D1 / SQLite)

The `reports` table stores report coordinates, difficulty, geometry, moderation fields, an ephemeral rate-limit identifier, and timestamps. `report_confirmations` stores distinct HMAC confirmer identifiers for 30 days. `road_geometry` is stored as a JSON string and parsed by the Worker on read. `report_analysis` caches Jev answers per report and is read only by the admin flag queue.

The `*/10 * * * *` cron expires every rate-limit identity. `report_confirmations.created_at` is indexed (`00012`) because the cron deletes on it and the earlier indexes lead with `report_id`/`confirmer_id`, which planned as a full table scan. `helpful_votes.voter_ip` is `NOT NULL` and part of its primary key, so the cron overwrites it with a random value rather than nulling it.
