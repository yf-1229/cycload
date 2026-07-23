CREATE TABLE reports (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lat          DECIMAL(10, 7) NOT NULL,
  lng          DECIMAL(10, 7) NOT NULL,
  start_lat    DECIMAL(10, 7) NOT NULL,
  start_lng    DECIMAL(10, 7) NOT NULL,
  end_lat      DECIMAL(10, 7) NOT NULL,
  end_lng      DECIMAL(10, 7) NOT NULL,
  difficulty   INT NOT NULL CHECK (difficulty >= 1 AND difficulty <= 10),
  photo_url    TEXT,
  road_geometry JSONB,
  ip_address   INET,
  created_at   TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "anyone can read" ON reports
  FOR SELECT USING (true);

CREATE POLICY "anyone can insert" ON reports
  FOR INSERT WITH CHECK (true);

CREATE POLICY "anyone can update labels" ON reports
  FOR UPDATE USING (true) WITH CHECK (true);
