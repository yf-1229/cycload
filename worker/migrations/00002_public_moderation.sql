ALTER TABLE reports ADD COLUMN report_type TEXT NOT NULL DEFAULT 'road';
ALTER TABLE reports ADD COLUMN category TEXT;
ALTER TABLE reports ADD COLUMN title TEXT;
ALTER TABLE reports ADD COLUMN description TEXT;
ALTER TABLE reports ADD COLUMN moderation_status TEXT NOT NULL DEFAULT 'published';

CREATE TABLE IF NOT EXISTS report_flags (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  reporter_ip TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(report_id, reporter_ip)
);
CREATE INDEX IF NOT EXISTS idx_report_flags_queue ON report_flags(status, created_at);
