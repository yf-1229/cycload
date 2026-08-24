# Cycload — Agent Guide

## Dev

```sh
npm install        # install dependencies
cp .env.example .env  # optional; app works without it (localStorage demo mode)
npm run dev        # Vite dev server
npm run build      # production build → dist/
npm run preview    # preview production build
```

No test, lint, or typecheck infrastructure exists.

## Key Config

- `vite.config.js` sets `base: '/cycload/'` — needed for GitHub Pages. Dev server uses this too.
- All env vars must be prefixed `VITE_` to be exposed to client code.
- Without `VITE_API_ENDPOINT`, the app runs in **demo mode** using localStorage only (hCaptcha skipped). A banner is shown.
- `VITE_API_ENDPOINT` points to the Cloudflare Worker URL (e.g., `https://cycload-api.xxx.workers.dev`).

## Architecture

- **src/lib/storage.js**: Unified data layer. Calls Cloudflare Worker when `VITE_API_ENDPOINT` is set, otherwise reads/writes localStorage (key `cycload_reports`). Exports `isApiConfigured`.
- **src/lib/reportAggregation.js**: Groups reports by rounded start/end coords, computes averages, marks old reports as "unused" when recent avg differs by ≥3.
- **src/lib/roadGeometry.js**: Normalizes `road_geometry` column (plain array or `{ points, usage_label }`). `usage_label: "unused"` excludes a report from aggregation.
- **src/lib/overpass.js**: Queries Overpass API for road geometry near a lat/lng point.
- **src/lib/photoVerification.js**: Optional API call (if `VITE_PHOTO_CHECK_ENDPOINT` set) to verify photo is a road scene.

## Leaflet + Vite Quirk

MapView.jsx imports marker-icon.png / marker-shadow.png directly and patches `L.Icon.Default` because Vite's asset handling breaks Leaflet's default icon URLs. This is the standard workaround.

## hCaptcha Flow

1. Client: `@hcaptcha/react-hcaptcha` component in ReportModal.jsx obtains a token.
2. Client sends report data (including token) as `POST /api/reports` to the Cloudflare Worker with `Content-Type: text/plain` (simple CORS request, avoids preflight).
3. Worker (`worker/index.js`) proxies the token to `hcaptcha.com/siteverify` using `HCAPTCHA_SECRET` (set via `wrangler secret put HCAPTCHA_SECRET`).
4. On success, Worker inserts the report into D1 and returns the new ID.

Demo mode (no `VITE_API_ENDPOINT`): hCaptcha is skipped entirely, data saved to localStorage.

## Cloudflare Worker

- **worker/index.js**: Single Worker handling all API routes.
- **worker/wrangler.toml**: Config with D1 + R2 bindings.
- **worker/migrations/**: D1 schema migrations.

Routes:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/reports` | List all reports (D1) |
| POST | `/api/reports` | Create report (hCaptcha verify → D1 insert) |
| PUT | `/api/reports/:id` | Update road_geometry (unused label) |
| POST | `/api/photos/upload` | Upload photo to R2, return URL |
| GET | `/photos/:key` | Serve photo from R2 |

Deploy: `wrangler deploy`, set secrets via `wrangler secret put HCAPTCHA_SECRET`.

## GitHub Pages

- Active workflow: `.github/workflows/deploy.yml` — builds with `npm ci && npm run build` and deploys `dist/` via `actions/deploy-pages`.
- Build-time env secret: `VITE_HCAPTCHA_SITE_KEY`. `VITE_API_ENDPOINT` should be set in the workflow as it's not sensitive.
- Pushes to `main` trigger automatic deployment.
- `.github/workflows/jekyll-gh-pages.yml` is an auto-generated template, not in use.

## Database (D1 / SQLite)

Single table `reports` with columns: `id` (TEXT PK), `lat`, `lng`, `start_lat`, `start_lng`, `end_lat`, `end_lng`, `difficulty` (1–10), `photo_url`, `road_geometry` (TEXT / JSON), `ip_address` (TEXT), `created_at`. `road_geometry` is stored as a JSON string and parsed by the Worker on read.
