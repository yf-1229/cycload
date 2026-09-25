-- Remove the reports reference before removing its parent table. Published reports remain intact.
DROP INDEX idx_reports_user;
ALTER TABLE reports DROP COLUMN user_id;
DROP TABLE sessions;
DROP TABLE auth_codes;
DROP TABLE auth_requests;
DROP TABLE oauth_states;
DROP TABLE users;
