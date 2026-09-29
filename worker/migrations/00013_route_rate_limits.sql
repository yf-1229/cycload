-- Rolling-window counter for the routing proxy. The identifier is a
-- purpose-separated HMAC of the connecting IP (anonymizeIp's 'route' purpose),
-- so no raw address is stored and this table cannot be joined to the other
-- rate-limit identities. The */10 cron deletes rows older than its cutoff, so
-- the table stays bounded to a few minutes of traffic.
CREATE TABLE IF NOT EXISTS route_requests (
  identifier TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_route_requests_identifier_created_at ON route_requests (identifier, created_at);
