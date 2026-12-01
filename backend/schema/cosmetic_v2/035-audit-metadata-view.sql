-- cosmetic_v2-baseline-4 :: read-only trigger metadata view required by the commerce audit check (migration 027, definer-function form)
-- Inside a SQL SECURITY DEFINER view, information_schema row visibility follows the INVOKER, so the site account saw 0 rows.
-- A SQL SECURITY DEFINER function runs in the locked definer context (its existing TRIGGER privilege on commerce_admin_audit).
-- The site account keeps SELECT on the view only (no TRIGGER, no EXECUTE). The definer gains EXECUTE on this one function.
-- Verified in rehearsal: apply-027-fix (7/7 after compare fix), startup-check 6/6, 910 triggerBody=0, audit triggers 2/2.
-- With binary logging ON and log_bin_trust_function_creators=OFF the executing DBA needs SUPER (READS SQL DATA is declared).
CREATE DEFINER='cosmetic_v2_definer'@'localhost' FUNCTION `cosmetic_v2`.`commerce_audit_trigger_metadata_json`()
  RETURNS JSON
  READS SQL DATA
  SQL SECURITY DEFINER
  COMMENT 'Read-only metadata of the append-only commerce_admin_audit triggers (027)'
  RETURN (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
            'TRIGGER_SCHEMA', TRIGGER_SCHEMA, 'TRIGGER_NAME', TRIGGER_NAME, 'ACTION_TIMING', ACTION_TIMING,
            'EVENT_MANIPULATION', EVENT_MANIPULATION, 'EVENT_OBJECT_TABLE', EVENT_OBJECT_TABLE,
            'ACTION_ORIENTATION', ACTION_ORIENTATION, 'ACTION_STATEMENT', ACTION_STATEMENT)), JSON_ARRAY())
          FROM information_schema.TRIGGERS
          WHERE TRIGGER_SCHEMA = 'cosmetic_v2' AND EVENT_OBJECT_TABLE = 'commerce_admin_audit');

GRANT EXECUTE ON FUNCTION `cosmetic_v2`.`commerce_audit_trigger_metadata_json` TO 'cosmetic_v2_definer'@'localhost';

CREATE ALGORITHM=TEMPTABLE DEFINER='cosmetic_v2_definer'@'localhost' SQL SECURITY DEFINER
VIEW `cosmetic_v2`.`commerce_audit_trigger_metadata` AS
SELECT jt.TRIGGER_SCHEMA, jt.TRIGGER_NAME, jt.ACTION_TIMING, jt.EVENT_MANIPULATION,
       jt.EVENT_OBJECT_TABLE, jt.ACTION_ORIENTATION, jt.ACTION_STATEMENT
FROM JSON_TABLE(`cosmetic_v2`.`commerce_audit_trigger_metadata_json`(), '$[*]' COLUMNS(
  TRIGGER_SCHEMA VARCHAR(64) PATH '$.TRIGGER_SCHEMA', TRIGGER_NAME VARCHAR(64) PATH '$.TRIGGER_NAME',
  ACTION_TIMING VARCHAR(6) PATH '$.ACTION_TIMING', EVENT_MANIPULATION VARCHAR(6) PATH '$.EVENT_MANIPULATION',
  EVENT_OBJECT_TABLE VARCHAR(64) PATH '$.EVENT_OBJECT_TABLE', ACTION_ORIENTATION VARCHAR(3) PATH '$.ACTION_ORIENTATION',
  ACTION_STATEMENT LONGTEXT PATH '$.ACTION_STATEMENT')) AS jt;
