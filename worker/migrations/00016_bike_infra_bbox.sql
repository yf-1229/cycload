-- Nationwide bike_infra needs an indexable viewport predicate. The old query
-- ran json_extract(geometry,'$.bbox[n]') per row, which no index can serve and
-- turns every viewport read into a full scan once the table holds ~100k rows.
-- The columns are the same bbox the importer already wrote into the GeoJSON
-- (lng, lat order inside the geometry; min_lat/min_lng are plain lat/lng here).
ALTER TABLE bike_infra ADD COLUMN min_lat REAL;
ALTER TABLE bike_infra ADD COLUMN min_lng REAL;
ALTER TABLE bike_infra ADD COLUMN max_lat REAL;
ALTER TABLE bike_infra ADD COLUMN max_lng REAL;

-- Backfill existing rows from the bbox member first (all importer-written rows
-- have one), then derive it from the coordinates for anything left over.
UPDATE bike_infra SET
  min_lng = json_extract(geometry, '$.bbox[0]'),
  min_lat = json_extract(geometry, '$.bbox[1]'),
  max_lng = json_extract(geometry, '$.bbox[2]'),
  max_lat = json_extract(geometry, '$.bbox[3]')
WHERE min_lat IS NULL
  AND json_valid(geometry)
  AND json_type(geometry, '$.bbox') = 'array'
  AND json_array_length(geometry, '$.bbox') = 4;

UPDATE bike_infra SET
  min_lng = (SELECT MIN(json_extract(value, '$[0]')) FROM json_each(geometry, '$.coordinates')),
  min_lat = (SELECT MIN(json_extract(value, '$[1]')) FROM json_each(geometry, '$.coordinates')),
  max_lng = (SELECT MAX(json_extract(value, '$[0]')) FROM json_each(geometry, '$.coordinates')),
  max_lat = (SELECT MAX(json_extract(value, '$[1]')) FROM json_each(geometry, '$.coordinates'))
WHERE min_lat IS NULL
  AND json_valid(geometry)
  AND json_type(geometry, '$.coordinates') = 'array';

-- min_lat is the leading column so the blend of two ranges (lat band) and an
-- equality-ish expiry filter still resolves to an index SEARCH; max_lat is the
-- second column and lets the planner drop half the scanned band without a row
-- lookup. lng cannot be indexed the same way in one index; it stays a filter.
CREATE INDEX IF NOT EXISTS idx_bike_infra_bbox ON bike_infra (min_lat, max_lat);

-- Staging copy of bike_infra for the import swap (tools/import-bike-infra-d1.py).
-- It must mirror bike_infra's columns; the swap names them explicitly, so a
-- missing column fails loudly instead of silently importing nothing. Never read
-- by the API; a leftover generation is harmless and is reset before each import.
CREATE TABLE IF NOT EXISTS bike_infra_next (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT,
  geometry TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'OpenStreetMap',
  observed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  min_lat REAL,
  min_lng REAL,
  max_lat REAL,
  max_lng REAL
);
