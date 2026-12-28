-- Rate-limit counters move from one row per request (route_requests /
-- nav_daily_requests / reaction_requests: an accepted request cost an INSERT of
-- 2 written rows with the (identifier, created_at) index, and the cron DELETE
-- of that row cost 2 more — 4 written rows per request over its lifetime) to
-- one bucket row per identifier per time slice: each accepted request is a
-- single guarded upsert of one row.
--
-- WITHOUT ROWID + PRIMARY KEY (bucket_start, identifier) keeps the table to a
-- single b-tree, so an upsert and a cron delete are exactly 1 written row
-- each (a plain rowid table would add the PK autoindex and double every write
-- again on the write-bound free tier).
--
-- The PK deliberately leads with bucket_start: the */10 cron purges with
-- `bucket_start <= cutoff`, which is a range scan on this PK — no full table
-- scan — and needs no extra index. `count` is intentionally NOT indexed:
-- every index entry would be rewritten on every increment, i.e. a write
-- amplification on exactly the counter this table exists to make cheap. The
-- per-request window sum instead matches the PK per exact bucket start (an
-- IN-list of the few bucket_start values covering the window), so a request
-- costs O(buckets in window) index seeks regardless of how many identifiers
-- are active in the same buckets.
--
-- Minute windows (60s / 600s) use 10s buckets; 24h windows use 1h buckets
-- stored under `identifier || ':day'` — HMAC identifiers are `v2:` + hex and
-- never contain ':', so day-scope rows can never collide with a minute-scope
-- bucket that lands on the same epoch-ms boundary, and the cron can tell the
-- two retentions apart without another index.
CREATE TABLE IF NOT EXISTS rate_buckets (
  identifier TEXT NOT NULL,
  bucket_start INTEGER NOT NULL,  -- epoch ms floored to the bucket size (10s for minute windows, 1h for 24h windows)
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_start, identifier)
) WITHOUT ROWID;
