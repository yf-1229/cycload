-- Nationwide bike_infra rows make the viewport query a full scan while it
-- evaluates json_extract per row. Store the bbox as real columns and index it
-- so a viewport query is a range search instead.
ALTER TABLE bike_infra ADD COLUMN min_lat REAL;
ALTER TABLE bike_infra ADD COLUMN min_lng REAL;
ALTER TABLE bike_infra ADD COLUMN max_lat REAL;
ALTER TABLE bike_infra ADD COLUMN max_lng REAL;

-- Backfill rows written before this migration (the importer always wrote a
-- bbox member into geometry). New imports fill the columns directly.
UPDATE bike_infra
SET min_lng = json_extract(geometry, '$.bbox[0]'),
    min_lat = json_extract(geometry, '$.bbox[1]'),
    max_lng = json_extract(geometry, '$.bbox[2]'),
    max_lat = json_extract(geometry, '$.bbox[3]')
WHERE min_lat IS NULL AND json_valid(geometry);

CREATE INDEX IF NOT EXISTS idx_bike_infra_bbox ON bike_infra (min_lat, max_lat);
