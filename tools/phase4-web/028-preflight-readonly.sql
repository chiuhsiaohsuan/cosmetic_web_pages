-- READ-ONLY PREFLIGHT ONLY. This file does not apply migration 028.
-- Stop Angular/Express first. Dedicated migrator only; never root.
-- Any mismatch, error or warning: STOP. Do not SOURCE the proposed DDL.
SELECT VERSION() AS mysql_version,@@server_uuid AS server_uuid,@@port AS port,
 @@bind_address AS bind_address,DATABASE() AS selected_schema,
 CURRENT_USER() AS account,CURRENT_ROLE() AS active_role,
 @@SESSION.sql_mode AS sql_mode,@@SESSION.foreign_key_checks AS foreign_key_checks,
 @@SESSION.time_zone AS session_time_zone,@@GLOBAL.time_zone AS global_time_zone,
 @@GLOBAL.partial_revokes AS partial_revokes;
SHOW WARNINGS;
SHOW GRANTS;
SHOW WARNINGS;

SET @p028_identity_ok=(
 VERSION()='8.4.13' AND @@server_uuid='8264d309-dad9-11f1-8f2b-bcfce7f2591c'
 AND @@port=33386 AND @@bind_address='127.0.0.1'
 AND DATABASE()='cosmetic_e2e_phase4_20261108'
 AND CURRENT_USER()='cosmetic_phase4_migrator@127.0.0.1'
 AND CURRENT_ROLE()='NONE' AND @@SESSION.foreign_key_checks=1
 AND FIND_IN_SET('STRICT_TRANS_TABLES',@@SESSION.sql_mode)>0
 AND @@GLOBAL.partial_revokes=0
);
SELECT IF(@p028_identity_ok,'IDENTITY_PASS','STOP_WRONG_TARGET') AS identity_result;
-- Grants must contain only global USAGE and the already-approved, escaped
-- local schema privileges SELECT/CREATE/REFERENCES/ALTER/CREATE VIEW/SHOW VIEW/TRIGGER.
-- Do not add privileges or change global/session validation settings.

START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
SELECT TABLE_TYPE,COUNT(*) AS object_count
FROM information_schema.TABLES
WHERE @p028_identity_ok=1 AND TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
GROUP BY TABLE_TYPE ORDER BY TABLE_TYPE;
SHOW WARNINGS;
SELECT CONSTRAINT_TYPE,COUNT(*) AS constraint_count,
 SUM(CASE WHEN CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES' THEN 1 ELSE 0 END) AS enforced_checks
FROM information_schema.TABLE_CONSTRAINTS
WHERE @p028_identity_ok=1 AND CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
GROUP BY CONSTRAINT_TYPE ORDER BY CONSTRAINT_TYPE;
SHOW WARNINGS;
SELECT COUNT(*) AS visible_trigger_count FROM information_schema.TRIGGERS
WHERE @p028_identity_ok=1 AND TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108';
SHOW WARNINGS;

-- Expected four existing DATETIME(3), nullable, default NULL columns.
SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE @p028_identity_ok=1 AND TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND ((TABLE_NAME='orders' AND COLUMN_NAME='shipped_at')
 OR (TABLE_NAME='shipments' AND COLUMN_NAME IN ('shipped_at','delivered_at','status_updated_at')))
ORDER BY TABLE_NAME,ORDINAL_POSITION;
SHOW WARNINGS;
SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES
WHERE @p028_identity_ok=1 AND TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND TABLE_NAME IN ('orders','shipments') ORDER BY TABLE_NAME;
SHOW WARNINGS;

-- Both lists MUST be empty. Partial/already applied migration means STOP, not retry.
SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE @p028_identity_ok=1 AND TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND ((TABLE_NAME='orders' AND COLUMN_NAME='shipped_at_basis')
 OR (TABLE_NAME='shipments' AND COLUMN_NAME IN ('shipped_at_basis','delivered_at_basis','status_updated_at_basis')))
ORDER BY TABLE_NAME,COLUMN_NAME;
SHOW WARNINGS;
SELECT TABLE_NAME,CONSTRAINT_NAME,CONSTRAINT_TYPE,ENFORCED
FROM information_schema.TABLE_CONSTRAINTS
WHERE @p028_identity_ok=1 AND CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND CONSTRAINT_NAME IN ('chk_order_shipped_basis','chk_shipment_shipped_basis',
 'chk_shipment_delivered_basis','chk_shipment_status_basis') ORDER BY CONSTRAINT_NAME;
SHOW WARNINGS;

-- Preserve raw historic values: no timezone inference or conversion for #4.
SELECT o.id,o.order_status,o.payment_status,o.total_amount,
 o.shipped_at AS order_shipped_at_raw,s.id AS shipment_id,
 s.shipped_at AS shipment_shipped_at_raw,s.status_updated_at AS status_updated_at_raw,
 s.logistics_status,s.source,s.tracking_number
FROM orders o JOIN users u ON u.id=o.user_id LEFT JOIN shipments s ON s.order_id=o.id
WHERE @p028_identity_ok=1 AND o.id=4
 AND u.email='web-e1c4f90f5b494e8a-member@example.invalid' ORDER BY s.id;
SHOW WARNINGS;
SELECT p.id,p.name,p.stock FROM products p
WHERE @p028_identity_ok=1 AND p.name='WEB-e1c4f90f5b494e8a-beauty';
SHOW WARNINGS;
COMMIT;
SHOW WARNINGS;
-- Expected: 54 base tables / 1 view; 54 PK / 82 FK / 57 CHECK all enforced;
-- 9 triggers visible to migrator; both target tables InnoDB; no new names present.
-- Order4 retains its original values; beauty stock=8. No DDL authorization implied.
