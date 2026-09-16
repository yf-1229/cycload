CREATE TABLE IF NOT EXISTS report_confirmations (
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  confirmer_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (report_id, confirmer_id)
);

CREATE INDEX IF NOT EXISTS idx_report_confirmations_recent
ON report_confirmations (report_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_report_confirmations_rate
ON report_confirmations (confirmer_id, created_at DESC);

UPDATE reports SET photo_url = NULL;
