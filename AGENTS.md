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
- 投稿と確認はCloudflareが判定する接続元の国コードが日本（`request.cf.country === 'JP'`）の場合のみ受け付ける。ブラウザの現在地は使わない。

## Leaflet + Vite Quirk

MapView.jsx imports marker-icon.png / marker-shadow.png directly and patches `L.Icon.Default` because Vite's asset handling breaks Leaflet's default icon URLs. This is the standard workaround.

## hCaptcha Flow

1. Client: `@hcaptcha/react-hcaptcha` component in ReportModal.jsx obtains a token.
2. Client sends report data (including token) as multipart `POST /api/reports` to the Cloudflare Worker.
3. Worker (`worker/index.js`) proxies the token to `api.hcaptcha.com/siteverify` using `HCAPTCHA_SECRET` (set via `wrangler secret put HCAPTCHA_SECRET`).
4. On success, Worker inserts the report into D1 and returns the new ID.

Demo mode (no `VITE_API_ENDPOINT`): hCaptcha is skipped entirely, data saved to localStorage.

## Cloudflare Worker

- **worker/index.js**: Single Worker handling all API routes. Photos are validated and uploaded as part of `POST /api/reports`.
- **worker/wrangler.toml**: Config with the D1 binding.
- **worker/migrations/**: D1 schema migrations.

Routes:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/reports` | List all reports (D1) |
| POST | `/api/reports` | Create a location-verified report |
| POST | `/api/reports/:id/confirm` | Confirm a report near its location |

Deploy: `wrangler deploy`, set secrets via `wrangler secret put HCAPTCHA_SECRET`.

## GitHub Pages

- Active workflow: `.github/workflows/deploy.yml` — builds with `npm ci && npm run build` and deploys `dist/` via `actions/deploy-pages`.
- Build-time env secret: `VITE_HCAPTCHA_SITE_KEY`. `VITE_API_ENDPOINT` is set as an Actions Variable.
- Pushes to `main` trigger automatic deployment.
- `.github/workflows/jekyll-gh-pages.yml` is an auto-generated template, not in use.

## Database (D1 / SQLite)

The `reports` table stores report coordinates, difficulty, geometry, moderation fields, an ephemeral rate-limit identifier, and timestamps. `report_confirmations` stores distinct HMAC confirmer identifiers for 30 days. `road_geometry` is stored as a JSON string and parsed by the Worker on read.
