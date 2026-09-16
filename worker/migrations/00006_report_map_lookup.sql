CREATE INDEX IF NOT EXISTS idx_reports_map_lookup
ON reports (moderation_status, lat, lng, created_at DESC, id DESC);
