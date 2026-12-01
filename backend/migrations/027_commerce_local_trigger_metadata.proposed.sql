-- PREPARED ONLY. LOCAL TEST SCHEMA ONLY. Not applied.
-- Apply only after separately approving 025 / 026 and verifying local server identity.
-- The operator must be a dedicated non-root schema administrator, never cosmetic_phase4_app.
-- Required operator permissions include CREATE VIEW and visibility of the audit triggers.
-- Default DEFINER is the creating operator. Retain that account and its required permissions.
-- Do not grant TRIGGER / CREATE VIEW / SHOW VIEW / DDL to the application account.
-- An existing object with this name, any error or warning means STOP: no overwrite or retry.
-- TEMPTABLE makes this view nonupdatable, including when the app has schema DML grants.
-- Exposes no members, transactions, credentials or other schemas' metadata.
-- A production equivalent requires its own target-specific migration review; do not reuse here.
CREATE ALGORITHM=TEMPTABLE SQL SECURITY DEFINER
VIEW cosmetic_e2e_phase4_20261108.commerce_audit_trigger_metadata AS
SELECT TRIGGER_SCHEMA, TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION,
       EVENT_OBJECT_TABLE, ACTION_ORIENTATION, ACTION_STATEMENT
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108'
  AND EVENT_OBJECT_TABLE='commerce_admin_audit';
