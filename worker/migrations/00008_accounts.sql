CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  google_sub TEXT UNIQUE,
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE auth_codes (
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL CHECK (purpose IN ('signup', 'login')),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (email, purpose)
);

CREATE TABLE auth_requests (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  ip_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_auth_requests_email ON auth_requests(email, created_at DESC);
CREATE INDEX idx_auth_requests_ip ON auth_requests(ip_hash, created_at DESC);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  client_state TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

ALTER TABLE reports ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX idx_reports_user ON reports(user_id, created_at DESC);
