-- cosmetic_v2-baseline-4 :: post-build verification; SELECT/SHOW only
-- Run as the DBA. Expected: tables 87, fk 179, checks 105, triggers 55, views 1, routines 1, crossFK 0, wrongDefiner 0,
-- wrongRoutine 0, auditView 2. NOTE: auditView here is read by the DBA and is NOT proof for the site account;
-- run 901-site-account-readonly.sql AS cosmetic_v2_app (must return 2 audit rows and no TRIGGER/EXECUTE/DDL privilege).
-- Compare trigger body hashes with the same query run on the accepted isolated schema.
SET SESSION TRANSACTION READ ONLY;
SELECT JSON_OBJECT(
 'tables',(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='cosmetic_v2' AND TABLE_TYPE='BASE TABLE'),
 'fk',(SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='cosmetic_v2' AND CONSTRAINT_TYPE='FOREIGN KEY'),
 'checks',(SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='cosmetic_v2' AND CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES'),
 'triggers',(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='cosmetic_v2'),
 'views',(SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='cosmetic_v2'),
 'auditView',(SELECT COUNT(*) FROM `cosmetic_v2`.`commerce_audit_trigger_metadata`),
 'routines',(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='cosmetic_v2'),
 'crossFK',(SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA='cosmetic_v2' AND REFERENCED_TABLE_SCHEMA IS NOT NULL AND REFERENCED_TABLE_SCHEMA<>'cosmetic_v2'),
 'wrongDefiner',(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='cosmetic_v2' AND DEFINER<>'cosmetic_v2_definer@localhost'),
 'wrongRoutine',(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='cosmetic_v2' AND NOT (ROUTINE_NAME='commerce_audit_trigger_metadata_json' AND ROUTINE_TYPE='FUNCTION' AND DEFINER='cosmetic_v2_definer@localhost' AND SECURITY_TYPE='DEFINER' AND SQL_DATA_ACCESS='READS SQL DATA')),
 'viewDefiner',(SELECT CONCAT(SECURITY_TYPE,' ',DEFINER) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='cosmetic_v2' AND TABLE_NAME='commerce_audit_trigger_metadata'),
 'rows',(SELECT COALESCE(SUM(TABLE_ROWS),0) FROM information_schema.TABLES WHERE TABLE_SCHEMA='cosmetic_v2')) AS summary;
SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,ACTION_TIMING,EVENT_MANIPULATION,SHA2(ACTION_STATEMENT,256) AS body_sha256
 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='cosmetic_v2' ORDER BY TRIGGER_NAME;
SHOW GRANTS FOR 'cosmetic_v2_definer'@'localhost';
SHOW GRANTS FOR 'cosmetic_v2_mall'@'127.0.0.1';
SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1';
