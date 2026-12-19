-- One-time admin login codes. The code itself is never stored: `code_hash` is an
-- HMAC of the challenge id and the code, keyed on ADMIN_SESSION_SECRET, so a
-- database read alone cannot sign in and a code cannot be moved to another
-- challenge. `attempts` bounds guessing, `consumed_at` makes a code single-use,
-- and the */10 cron deletes rows a day after they were created.
CREATE TABLE admin_otp_challenges (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT
);

CREATE INDEX idx_admin_otp_challenges_created_at ON admin_otp_challenges (created_at);
