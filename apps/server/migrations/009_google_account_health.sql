-- Track per-account Google OAuth refresh/token errors so Settings can surface Needs Reconnect

ALTER TABLE google_accounts
  ADD COLUMN IF NOT EXISTS last_auth_error TEXT,
  ADD COLUMN IF NOT EXISTS last_auth_error_at TIMESTAMPTZ;
