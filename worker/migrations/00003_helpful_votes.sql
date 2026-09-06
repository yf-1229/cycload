ALTER TABLE reports ADD COLUMN helpful_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS helpful_votes (
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  voter_ip TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (report_id, voter_ip)
);
