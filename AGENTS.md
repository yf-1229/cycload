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
- Without Supabase env vars (`VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY`), the app runs in **demo mode** using localStorage only. A banner is shown.

## Architecture

- **src/lib/storage.js**: Unified data layer. Calls Supabase when configured, otherwise reads/writes localStorage (key `cycload_reports`).
- **src/lib/reportAggregation.js**: Groups reports by rounded start/end coords, computes averages, marks old reports as "unused" when recent avg differs by ≥3.
- **src/lib/roadGeometry.js**: Normalizes `road_geometry` column (plain array or `{ points, usage_label }`). `usage_label: "unused"` excludes a report from aggregation.
- **src/lib/supabase.js**: Initializes Supabase client; `isSupabaseConfigured` export signals demo vs production mode.
- **src/lib/overpass.js**: Queries Overpass API for road geometry near a lat/lng point.
- **src/lib/photoVerification.js**: Optional API call (if `VITE_PHOTO_CHECK_ENDPOINT` set) to verify photo is a road scene.

## Leaflet + Vite Quirk

MapView.jsx imports marker-icon.png / marker-shadow.png directly and patches `L.Icon.Default` because Vite's asset handling breaks Leaflet's default icon URLs. This is the standard workaround.

## hCaptcha Flow

1. Client: `@hcaptcha/react-hcaptcha` component in ReportModal.jsx obtains a token.
2. Client POSTs token + IP to verify endpoint with `Content-Type: text/plain` and **no Authorization header** (simple CORS request, avoids preflight).
3. Server: Supabase Edge Function `supabase/functions/verify-hcaptcha/index.ts` (Deno runtime) parses text body via `JSON.parse(await req.text())` and proxies to `hcaptcha.com/siteverify` using `HCAPTCHA_SECRET`.
4. Deploy edge function: `supabase functions deploy verify-hcaptcha --public && supabase secrets set HCAPTCHA_SECRET=...`. The `--public` flag is required because the client no longer sends an Authorization header.

## GitHub Pages

- Active workflow: `.github/workflows/deploy.yml` — builds with `npm ci && npm run build` and deploys `dist/` via `actions/deploy-pages`.
- Env secrets (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_HCAPTCHA_SITE_KEY`) injected at build time.
- Pushes to `main` trigger automatic deployment.
- `.github/workflows/jekyll-gh-pages.yml` is an auto-generated template, not in use.

## Database

Supabase table `reports` with columns: `id`, `lat`, `lng`, `start_lat`, `start_lng`, `end_lat`, `end_lng`, `difficulty` (1–10), `photo_url`, `road_geometry` (JSONB), `ip_address` (INET), `created_at`. RLS allows anyone to read/insert/update; hCaptcha is the spam gate (not RLS).
