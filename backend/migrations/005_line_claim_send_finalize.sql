-- Claim -> Send -> Finalize support. Additive and rerunnable; requires 004.
-- NOT applied anywhere automatically. Test only on a freshly created isolated cosmetic_test_* database.
-- Rollback: backend/migrations/005_line_claim_send_finalize.rollback.sql (additive columns/table only; no row data in 004 tables is rewritten).
SET NAMES utf8mb4;
DROP PROCEDURE IF EXISTS migrate_line_005;
DELIMITER //
CREATE PROCEDURE migrate_line_005()
BEGIN
  IF NOT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='notification_attempts') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Run 004 first';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='notification_attempts' AND column_name='phase') THEN
    ALTER TABLE notification_attempts ADD COLUMN phase VARCHAR(24) NOT NULL DEFAULT 'claimed';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='notification_attempts' AND column_name='retry_key') THEN
    ALTER TABLE notification_attempts ADD COLUMN retry_key CHAR(36) CHARACTER SET ascii NULL;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='notification_attempts' AND column_name='error_class') THEN
    ALTER TABLE notification_attempts ADD COLUMN error_class VARCHAR(40) NULL;
  END IF;
END //
DELIMITER ;
CALL migrate_line_005();
DROP PROCEDURE migrate_line_005;
-- Durable cross-host single-send guard. Rows are never deleted by application code.
CREATE TABLE IF NOT EXISTS notification_send_reservations (
  retry_key CHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
  outbox_id BIGINT UNSIGNED NOT NULL UNIQUE,
  lease_token CHAR(36) CHARACTER SET ascii NOT NULL UNIQUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY(outbox_id) REFERENCES notification_outbox(id)
) ENGINE=InnoDB;
