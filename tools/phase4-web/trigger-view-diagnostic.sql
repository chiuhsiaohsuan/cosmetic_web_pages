-- READ ONLY. Run as the already-approved cosmetic_phase4_migrator, not root.
-- No migration, grants, cleanup, FLUSH or global configuration changes.
-- STOP if the identity is not the expected local instance / migrator account.
SELECT VERSION() AS mysql_version, @@server_uuid AS server_uuid,
       @@port AS port, @@bind_address AS bind_address,
       DATABASE() AS selected_schema, CURRENT_USER() AS account, CURRENT_ROLE() AS active_role;
-- Expected: 8.4.13 / 8264d309-dad9-11f1-8f2b-bcfce7f2591c / 33386 / 127.0.0.1 /
-- cosmetic_e2e_phase4_20261108 / cosmetic_phase4_migrator@127.0.0.1 / NONE.

SELECT COUNT(*) AS direct_audit_trigger_rows
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108'
  AND EVENT_OBJECT_TABLE='commerce_admin_audit';
SHOW WARNINGS;

SELECT COUNT(*) AS audit_view_rows
FROM cosmetic_e2e_phase4_20261108.commerce_audit_trigger_metadata
WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108';
SHOW WARNINGS;

SELECT TRIGGER_SCHEMA, TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION,
       EVENT_OBJECT_TABLE, ACTION_ORIENTATION, ACTION_STATEMENT
FROM cosmetic_e2e_phase4_20261108.commerce_audit_trigger_metadata
ORDER BY TRIGGER_NAME;
SHOW WARNINGS;
