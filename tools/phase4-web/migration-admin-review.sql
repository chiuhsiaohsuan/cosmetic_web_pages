-- PREPARED ONLY. READ ONLY. Not executed.
-- Run only after separate approval and successful 025 / 026 / local 027 migration.
-- Use a dedicated non-root schema administrator with SHOW VIEW and TRIGGER visibility.
-- Never change privileges on cosmetic_phase4_app to make this script succeed.
-- STOP after the first result if identity does not match the approved local instance.
SELECT VERSION() AS mysql_version, @@server_uuid AS server_uuid,
       @@port AS port, @@bind_address AS bind_address,
       DATABASE() AS selected_schema, CURRENT_USER() AS reviewer, CURRENT_ROLE() AS active_role;
-- Expected: 8.4.13 / 8264d309-dad9-11f1-8f2b-bcfce7f2591c / 33386 / 127.0.0.1 /
-- cosmetic_e2e_phase4_20261108. Reviewer must be the separately approved administrator.
SHOW GRANTS;

-- Must be SQL SECURITY DEFINER / ALGORITHM=TEMPTABLE, with exactly the fixed local
-- schema and commerce_admin_audit filter from local 027, no additional statements/data.
SHOW CREATE VIEW cosmetic_e2e_phase4_20261108.commerce_audit_trigger_metadata;
SELECT TABLE_NAME, SECURITY_TYPE, IS_UPDATABLE, DEFINER, VIEW_DEFINITION
FROM information_schema.VIEWS
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
  AND TABLE_NAME='commerce_audit_trigger_metadata';
-- Expected: DEFINER / NO. Retain the non-root definer and its required permissions.

SHOW CREATE TRIGGER cosmetic_e2e_phase4_20261108.commerce_audit_no_update;
SHOW CREATE TRIGGER cosmetic_e2e_phase4_20261108.commerce_audit_no_delete;
SELECT TRIGGER_SCHEMA, TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION,
       EVENT_OBJECT_TABLE, ACTION_ORIENTATION, ACTION_STATEMENT
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108'
  AND EVENT_OBJECT_TABLE='commerce_admin_audit'
ORDER BY TRIGGER_NAME;
-- Exactly two BEFORE / ROW triggers; unconditional SIGNAL SQLSTATE '45000' with
-- MESSAGE_TEXT='Commerce audit is append-only'. Compare both bodies with local source.

-- Counts must distinguish the read-only view from base tables: 54 tables + 1 view.
SELECT TABLE_TYPE, COUNT(*) AS object_count
FROM information_schema.TABLES
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
GROUP BY TABLE_TYPE;

-- Reconnect manually as cosmetic_phase4_app@127.0.0.1 (no password in SQL or logs),
-- repeat identity / SHOW GRANTS, then issue this same-schema read-only query:
-- SELECT * FROM cosmetic_e2e_phase4_20261108.commerce_audit_trigger_metadata;
-- Expected two complete definitions with unchanged DML-only grants.
-- Missing/empty view, missing definer, differing definition or warnings: STOP.
-- Do not use DML to probe nonupdatability during this read-only review.
