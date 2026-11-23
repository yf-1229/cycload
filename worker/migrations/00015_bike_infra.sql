-- Regionally imported bicycle reference rows (OSM + Tokyo open data). This is
-- a display-only reference layer: it is never read by report aggregation, the
-- route proxy, or the nav model, and nothing here is published as report data.
-- `geometry` holds a GeoJSON LineString plus a bbox member (importer-written)
-- so the viewport query can reject disjoint rows without parsing every line.
CREATE TABLE IF NOT EXISTS bike_infra (
  id TEXT PRIMARY KEY,           -- osm-way/123 or a stable geometry hash
  kind TEXT NOT NULL,            -- dedicated/track/lane/shared/shared_path/bicycle_road/route/extra/other
  name TEXT,
  geometry TEXT NOT NULL,        -- GeoJSON LineString
  source TEXT NOT NULL DEFAULT 'OpenStreetMap',
  observed_at TEXT NOT NULL,     -- data observation time
  expires_at TEXT NOT NULL,      -- TTL; the */10 cron deletes rows past it
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bike_infra_expires_at ON bike_infra (expires_at);
