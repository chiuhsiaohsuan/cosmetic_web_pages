-- REVIEW TEMPLATE ONLY. NOT EXECUTABLE OR APPROVED. Never remove this guard in-place or use --force.
-- Apply only after independent 035/036 schema review and target-specific grant/definer approval.
-- Create as a dedicated schema operator; grant SELECT on this view to the application account only.
-- Do not grant TRIGGER, CREATE VIEW, SHOW VIEW, or broad information_schema access to the app.
-- REVIEW BLOCKER: replace both {{TARGET_SCHEMA}} tokens with the exact, validated DB_NAME.
-- Keep the schema literal fixed in the predicate; do not substitute DATABASE(), which follows the
-- caller's current default schema. Confirm the definer can see only required target-table metadata.
-- TEMPTABLE keeps the view nonupdatable. The app must receive no metadata access beyond SELECT here.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall refund trigger metadata REVIEW ONLY - no execution approval';

CREATE ALGORITHM=TEMPTABLE SQL SECURITY DEFINER
VIEW {{TARGET_SCHEMA}}.points_mall_refund_case_trigger_metadata AS
SELECT TRIGGER_SCHEMA,TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,
       EVENT_OBJECT_TABLE,ACTION_ORIENTATION,ACTION_STATEMENT
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA='{{TARGET_SCHEMA}}'
  AND EVENT_OBJECT_TABLE IN (
    'points_mall_point_holds',
    'points_mall_point_hold_lots',
    'points_mall_refund_evaluations',
    'points_mall_refund_reconciliation_cases',
    'points_mall_refund_case_resolutions',
    'points_mall_refund_hold_impacts',
    'points_mall_refund_substitutes',
    'points_mall_refund_debt_parts'
  );
