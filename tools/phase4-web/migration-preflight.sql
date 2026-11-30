-- PREPARED ONLY; not executed by Codex.
-- Run manually only after authorizing read-only verification of the local test instance.
-- Select cosmetic_e2e_phase4_20261108 when logging in; never use root or production credentials.
-- Identity mismatch: STOP. Do not continue to migration.
SELECT VERSION() AS mysql_version, @@server_uuid AS server_uuid,
       @@port AS port, @@bind_address AS bind_address,
       DATABASE() AS selected_schema, CURRENT_USER() AS account,
       CURRENT_ROLE() AS active_role, @@SESSION.sql_mode AS sql_mode,
       @@SESSION.foreign_key_checks AS foreign_key_checks;
-- Required: 8.4.13 / 8264d309-dad9-11f1-8f2b-bcfce7f2591c / 33386 /
-- 127.0.0.1 / cosmetic_e2e_phase4_20261108 / cosmetic_phase4_app@127.0.0.1 /
-- NONE / STRICT_TRANS_TABLES present / foreign_key_checks=1.
SHOW GRANTS;

-- Expected before 025: no rows. Existing names mean STOP, not rerun/replace.
SELECT TABLE_NAME, TABLE_TYPE
FROM information_schema.TABLES
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
  AND TABLE_NAME IN ('commerce_order_terms','commerce_refunds','service_entitlements',
                    'service_appointments','commerce_notifications','commerce_admin_audit',
                    'commerce_audit_trigger_metadata');

-- Expected before 025: 48 / 48 / 68 / 48, all enforced.
SELECT (SELECT COUNT(*) FROM information_schema.TABLES
        WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108' AND TABLE_TYPE='BASE TABLE') AS base_tables,
       SUM(CONSTRAINT_TYPE='PRIMARY KEY') AS primary_keys,
       SUM(CONSTRAINT_TYPE='FOREIGN KEY') AS foreign_keys,
       SUM(CONSTRAINT_TYPE='CHECK') AS check_constraints,
       SUM(CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES') AS enforced_checks
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108';

-- Expected before 026: 0. Nonzero means STOP; no repair or cleanup is authorized.
-- This tests the proposed expression with NULL-safe IS NOT TRUE.
SELECT COUNT(*) AS rows_violating_proposed_points_check
FROM cosmetic_e2e_phase4_20261108.points_lots
WHERE (points>0 AND (
       (effective_at IS NULL AND expires_at IS NULL) OR
       (effective_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at>effective_at)
      )) IS NOT TRUE;

-- DIAGNOSTIC ONLY: a DML-only account cannot see trigger metadata.
-- Zero here means NOT VERIFIED, not "triggers are missing".
SELECT COUNT(*) AS visible_triggers_not_authoritative
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108';
