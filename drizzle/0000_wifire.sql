CREATE TABLE IF NOT EXISTS connections (
 user_id TEXT PRIMARY KEY, encrypted_auth TEXT NOT NULL, updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS samples (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, grill_id TEXT NOT NULL,
 observed_at TEXT NOT NULL, payload TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS samples_owner_grill_time ON samples(user_id, grill_id, observed_at);
