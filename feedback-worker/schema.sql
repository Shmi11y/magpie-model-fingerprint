CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'app' CHECK (kind IN ('app', 'game', 'plugin', 'web')),
  alert_email TEXT NOT NULL DEFAULT '',
  alert_webhook TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tickets (
  code TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  app_id TEXT NOT NULL DEFAULT 'magpie-fingerprint' REFERENCES apps(id),
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'false_positive', 'suggestion')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'fixed', 'closed')),
  source TEXT NOT NULL DEFAULT 'magpie',
  version TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  description TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  diagnostics_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tickets_app_updated ON tickets(app_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_status_updated ON tickets(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_source_updated ON tickets(source, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL REFERENCES tickets(code) ON DELETE CASCADE,
  author TEXT NOT NULL CHECK (author IN ('user', 'admin')),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_ticket_created ON messages(ticket_code, created_at ASC);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

INSERT OR IGNORE INTO apps (id, name, kind, created_at)
VALUES ('magpie-fingerprint', '模型指纹 Model Fingerprint', 'plugin', 1766910000000);
