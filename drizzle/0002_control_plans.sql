-- Single-use supervised control proposals, state and durable audit trail.
-- No credential or raw command token stored. Owner/grill scope mandatory.
CREATE TABLE IF NOT EXISTS control_plans (
 user_id TEXT NOT NULL, grill_id TEXT NOT NULL, plan_id TEXT NOT NULL,
 created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','approved','executing','verified','uncertain','rejected','cancelled','acknowledged')),
 proposal TEXT NOT NULL, baseline TEXT NOT NULL, attempt_ms INTEGER, result TEXT,
 PRIMARY KEY(user_id,grill_id,plan_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS one_active_control_plan ON control_plans(user_id,grill_id)
 WHERE status IN ('pending','approved','executing','uncertain');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS control_plan_history ON control_plans(user_id,grill_id,created_ms);
