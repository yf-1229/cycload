-- Daily quota for POST /api/nav/route. The existing cron purges route_requests
-- every 10 minutes, so a 24h window cannot live there; this table is retained
-- for 48h instead. Rows are purpose-separated IP HMACs plus a timestamp only.
CREATE TABLE IF NOT EXISTS nav_daily_requests (
  identifier TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nav_daily_requests_rate ON nav_daily_requests (identifier, created_at);
