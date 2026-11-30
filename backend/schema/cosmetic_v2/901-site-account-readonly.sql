-- cosmetic_v2-baseline-4 :: run AS cosmetic_v2_app (the site account), never as the DBA; SELECT/SHOW only
-- Expected auditRows 2 and auditRows text:
-- commerce_audit_no_delete|BEFORE|DELETE|commerce_admin_audit|ROW;commerce_audit_no_update|BEFORE|UPDATE|commerce_admin_audit|ROW
-- SHOW GRANTS must contain no TRIGGER, EXECUTE, ALTER, CREATE, DROP or GRANT OPTION privilege (check privilege words only, not table names).
SET SESSION TRANSACTION READ ONLY;
SELECT JSON_OBJECT('account',CURRENT_USER(),
 'auditRows',(SELECT COUNT(*) FROM `cosmetic_v2`.`commerce_audit_trigger_metadata`),
 'auditRowsText',(SELECT GROUP_CONCAT(CONCAT_WS('|',TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_ORIENTATION) ORDER BY TRIGGER_NAME SEPARATOR ';') FROM `cosmetic_v2`.`commerce_audit_trigger_metadata`)) AS siteAccountCheck;
SHOW GRANTS;
