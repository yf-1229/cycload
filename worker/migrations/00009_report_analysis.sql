-- Jev's typed answers are cached once per report. Route scoring can extract the
-- needed feature later without re-running model inference.
CREATE TABLE report_analysis (
  report_id TEXT PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
  answers_json TEXT NOT NULL,
  model TEXT NOT NULL,
  analyzed_at TEXT NOT NULL
);
