CREATE TABLE IF NOT EXISTS reports (
  id            TEXT PRIMARY KEY,
  lat           REAL NOT NULL,
  lng           REAL NOT NULL,
  start_lat     REAL NOT NULL,
  start_lng     REAL NOT NULL,
  end_lat       REAL NOT NULL,
  end_lng       REAL NOT NULL,
  difficulty    INTEGER NOT NULL CHECK (difficulty >= 1 AND difficulty <= 10),
  photo_url     TEXT,
  road_geometry TEXT,
  ip_address    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reports_created_at ON reports (created_at DESC);
