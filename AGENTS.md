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

- **src/lib/storage.js**: Unified data layer. Calls Cloudflare Worker when `VITE_API_ENDPOINT` is set, otherwise reads/writes localStorage (key `cycload_reports`). Exports `isApiConfigured`.
- **src/lib/reportAggregation.js**: Groups reports by rounded start/end coords, computes averages, marks old reports as "unused" when recent avg differs by ≥3.
- **src/lib/roadGeometry.js**: Normalizes `road_geometry` column (plain array or `{ points, usage_label }`). `usage_label: "unused"` excludes a report from aggregation.
- **src/lib/overpass.js**: Queries Overpass API for road geometry near a lat/lng point.
- **src/App.jsx / src/components/RoutePlanner.jsx / src/components/MapView.jsx**: Manual route editing connects user-selected points in order without an external route request; points can be dragged, deleted, undone, and exported as GPX. This is separate from road-report geometry snapping, which still calls the bicycle router.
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
| GET | `/api/reports` | List all reports (D1) |
| POST | `/api/reports` | Create a road or information report (JP request country required; hCaptcha verified server-side) |
| POST | `/api/reports/:id/confirm` | Confirm a report; eligibility is based on JP request country, not proximity to report coordinates |

Deploy: `wrangler deploy`, set `HCAPTCHA_SECRET`, `HCAPTCHA_SITE_KEY`, and other Worker secrets with `wrangler secret put`.

## GitHub Pages

- Active workflow: `.github/workflows/deploy.yml` — builds with `npm ci && npm run build` and deploys `dist/` via `actions/deploy-pages`.
- Build-time env: `VITE_HCAPTCHA_SITE_KEY` (Actions Secret), `VITE_API_ENDPOINT` (Actions Variable), and optional `VITE_TILE_URL` / `VITE_GOOGLE_MAPS_API_KEY` (Actions Variables).
- `.github/workflows/jekyll-gh-pages.yml` is an auto-generated template, not in use.

## Database (D1 / SQLite)

The `reports` table stores report coordinates, difficulty, geometry, moderation fields, an ephemeral rate-limit identifier, and timestamps. `report_confirmations` stores distinct HMAC confirmer identifiers for 30 days. `road_geometry` is stored as a JSON string and parsed by the Worker on read.
