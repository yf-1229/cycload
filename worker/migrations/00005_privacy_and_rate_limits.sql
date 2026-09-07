-- Remove stored raw IP addresses. New values are purpose-separated HMACs.
UPDATE reports SET ip_address = NULL;
UPDATE report_flags SET reporter_ip = 'legacy:' || id WHERE reporter_ip IS NOT NULL;
UPDATE helpful_votes SET voter_ip = 'legacy:' || rowid;

CREATE INDEX IF NOT EXISTS idx_reports_ip_created_at ON reports (ip_address, created_at);
CREATE INDEX IF NOT EXISTS idx_report_flags_ip_created_at ON report_flags (reporter_ip, created_at);
CREATE INDEX IF NOT EXISTS idx_helpful_votes_ip_created_at ON helpful_votes (voter_ip, created_at);
