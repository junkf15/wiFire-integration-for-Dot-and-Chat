-- Owner-scoped, finite control authorization; no credential or raw command.
CREATE TABLE IF NOT EXISTS cook_sessions (
 user_id TEXT NOT NULL, grill_id TEXT NOT NULL, session_id TEXT NOT NULL,
 created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('draft','active','paused','stopped','completed')),
 spec TEXT NOT NULL, expected TEXT, directive TEXT, last_step_ms INTEGER, result TEXT,
 PRIMARY KEY(user_id,grill_id,session_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS one_active_cook_session ON cook_sessions(user_id,grill_id)
 WHERE status IN ('draft','active');
