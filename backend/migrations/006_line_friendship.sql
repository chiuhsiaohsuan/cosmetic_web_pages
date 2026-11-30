-- Additive. Requires 004. Official worker additionally requires 005.
-- Explicit operator execution only. No backfill and no automatic retry.
ALTER TABLE line_bindings ADD COLUMN friendship_confirmed_at DATETIME(3) NULL;
