-- READ ONLY. No DDL, DML, migrations, workers or fixture creation.
-- Run with the dedicated local migrator after manually verifying identity.
SELECT 'BOOKING_METADATA_BEGIN' AS marker;
SELECT VERSION() AS mysql_version, @@server_uuid AS server_uuid,
       @@port AS port, @@bind_address AS bind_address,
       DATABASE() AS selected_schema, CURRENT_USER() AS account,
       CURRENT_ROLE() AS active_role, @@SESSION.sql_mode AS sql_mode,
       @@SESSION.foreign_key_checks AS foreign_key_checks;
SHOW WARNINGS;
SHOW GRANTS;
SHOW WARNINGS;

SELECT TABLE_TYPE, COUNT(*) AS object_count
FROM information_schema.TABLES
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
GROUP BY TABLE_TYPE ORDER BY TABLE_TYPE;
SELECT CONSTRAINT_TYPE, COUNT(*) AS constraint_count,
       SUM(CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES') AS enforced_checks
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
GROUP BY CONSTRAINT_TYPE ORDER BY CONSTRAINT_TYPE;
SELECT COUNT(*) AS visible_triggers
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108';
SHOW WARNINGS;

SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION,k.COLUMN_NAME,
       k.REFERENCED_TABLE_SCHEMA,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,
       r.UPDATE_RULE,r.DELETE_RULE
FROM information_schema.KEY_COLUMN_USAGE k
JOIN information_schema.REFERENTIAL_CONSTRAINTS r
  ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA
 AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME
WHERE k.CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
  AND k.CONSTRAINT_NAME IN ('fk_service_rule_product','fk_service_slot_resource',
  'fk_service_appointment_slot','fk_booking_request_order','fk_booking_request_user',
  'fk_booking_request_slot','fk_booking_request_appointment',
  'fk_service_qualification_resource','fk_service_qualification_product')
ORDER BY k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION;
SHOW WARNINGS;

SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,c.CHECK_CLAUSE
FROM information_schema.TABLE_CONSTRAINTS t
JOIN information_schema.CHECK_CONSTRAINTS c
 ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME
WHERE t.CONSTRAINT_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND t.CONSTRAINT_NAME IN ('chk_service_rule_minutes','chk_service_slot_values',
 'chk_booking_request_time','chk_booking_request_approved','chk_service_qualification_values')
ORDER BY t.TABLE_NAME,t.CONSTRAINT_NAME;
SHOW WARNINGS;

SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,INDEX_TYPE,IS_VISIBLE
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND TABLE_NAME IN ('service_schedule_rules','service_schedule_resources',
 'service_schedule_slots','service_booking_requests','service_resource_qualifications',
 'service_appointments')
ORDER BY TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX;
SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,GENERATION_EXPRESSION
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA='cosmetic_e2e_phase4_20261108'
 AND ((TABLE_NAME='service_booking_requests' AND COLUMN_NAME='active_order_id')
   OR (TABLE_NAME='service_appointments' AND COLUMN_NAME='slot_id'))
ORDER BY TABLE_NAME,COLUMN_NAME;
SHOW WARNINGS;

SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.service_schedule_rules;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.service_schedule_resources;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.service_schedule_slots;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.service_appointments;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.service_booking_requests;
SHOW WARNINGS;
SHOW CREATE TABLE cosmetic_e2e_phase4_20261108.service_resource_qualifications;
SHOW WARNINGS;
SELECT 'BOOKING_METADATA_END' AS marker;
