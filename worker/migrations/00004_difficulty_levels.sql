ALTER TABLE reports ADD COLUMN difficulty_level INTEGER CHECK (difficulty_level >= 0 AND difficulty_level <= 4);

UPDATE reports SET difficulty_level = CASE
  WHEN report_type = 'information' OR difficulty <= 2 THEN 0
  WHEN difficulty <= 4 THEN 1
  WHEN difficulty <= 6 THEN 2
  WHEN difficulty <= 8 THEN 3
  ELSE 4
END;
