-- READ ONLY. Use the dedicated local migrator after confirming identity.
SELECT 'POINTS_032_METADATA_BEGIN' AS marker;
SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,
 @@bind_address AS bind_address,DATABASE() AS selected_schema,
 CURRENT_USER() AS account,CURRENT_ROLE() AS active_role,
 @@SESSION.sql_mode AS sql_mode,@@SESSION.foreign_key_checks AS foreign_key_checks;
SHOW WARNINGS;
SHOW GRANTS;
SHOW WARNINGS;

SELECT TABLE_TYPE,COUNT(*) AS object_count FROM information_schema.TABLES
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
GROUP BY TABLE_TYPE ORDER BY TABLE_TYPE;
SELECT CONSTRAINT_TYPE,COUNT(*) AS constraint_count,
 SUM(CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES') AS enforced_checks
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
GROUP BY CONSTRAINT_TYPE ORDER BY CONSTRAINT_TYPE;
SELECT COUNT(*) AS visible_triggers FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108';
SHOW WARNINGS;

SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION,k.COLUMN_NAME,
 k.REFERENCED_TABLE_SCHEMA,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,
 r.UPDATE_RULE,r.DELETE_RULE
FROM information_schema.KEY_COLUMN_USAGE k
JOIN information_schema.REFERENTIAL_CONSTRAINTS r
 ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME
 AND r.TABLE_NAME=k.TABLE_NAME
WHERE k.CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND k.TABLE_NAME IN ('points_mall_fulfillment','points_mall_shipping_receipts',
 'points_mall_cancellations','points_mall_cancellation_lots')
ORDER BY k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION;
SHOW WARNINGS;

SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,c.CHECK_CLAUSE
FROM information_schema.TABLE_CONSTRAINTS t
JOIN information_schema.CHECK_CONSTRAINTS c
 ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME
WHERE t.CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND t.TABLE_NAME IN ('points_mall_fulfillment','points_mall_shipping_receipts',
 'points_mall_cancellations','points_mall_cancellation_lots')
ORDER BY t.TABLE_NAME,t.CONSTRAINT_NAME;
SHOW WARNINGS;

SELECT TABLE_NAME,COLUMN_NAME,ORDINAL_POSITION,COLUMN_TYPE,IS_NULLABLE,
 COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND TABLE_NAME IN ('points_mall_fulfillment','points_mall_shipping_receipts',
 'points_mall_cancellations','points_mall_cancellation_lots')
ORDER BY TABLE_NAME,ORDINAL_POSITION;
SHOW WARNINGS;
SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,INDEX_TYPE,IS_VISIBLE
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND TABLE_NAME IN ('points_mall_fulfillment','points_mall_shipping_receipts',
 'points_mall_cancellations','points_mall_cancellation_lots')
ORDER BY TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX;
SHOW WARNINGS;

SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.points_mall_fulfillment;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.points_mall_shipping_receipts;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.points_mall_cancellations;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.points_mall_cancellation_lots;
SHOW WARNINGS;
SELECT 'POINTS_032_METADATA_END' AS marker;
