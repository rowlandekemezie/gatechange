CREATE TABLE checkout_starts (
  account_id TEXT PRIMARY KEY NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (length(plan) BETWEEN 1 AND 32),
  session_id TEXT,
  url TEXT,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
