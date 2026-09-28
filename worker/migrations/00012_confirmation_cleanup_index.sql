-- purgeExpiredReportIdentifiers deletes expired confirmations every 10 minutes,
-- but the existing indexes lead with report_id/confirmer_id, so that predicate
-- planned as a full table scan. This index serves the cron directly.
CREATE INDEX IF NOT EXISTS idx_report_confirmations_created_at ON report_confirmations (created_at);
