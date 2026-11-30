-- Empty disposable test schemas ONLY. This is NOT an operational recovery plan.
-- Any reservation or attempt history blocks DDL before columns/table can be dropped.
SET NAMES utf8mb4;
DROP PROCEDURE IF EXISTS rollback_line_005;
DELIMITER //
CREATE PROCEDURE rollback_line_005()
BEGIN
  IF DATABASE() NOT REGEXP '^cosmetic_test_line_p3_[a-f0-9]{16}_rb$' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Rollback allowed only on an empty disposable P3 rollback test schema';
  END IF;
  IF EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='notification_send_reservations') THEN
    IF (SELECT COUNT(*) FROM notification_send_reservations)>0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Audit exists: preserve reservations and use investigation/forward recovery';
    END IF;
  END IF;
  IF (SELECT COUNT(*) FROM notification_attempts)>0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Audit exists: preserve attempt history and use investigation/forward recovery';
  END IF;
  DROP TABLE IF EXISTS notification_send_reservations;
  IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='notification_attempts' AND column_name='error_class') THEN
    ALTER TABLE notification_attempts DROP COLUMN error_class;
  END IF;
  IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='notification_attempts' AND column_name='retry_key') THEN
    ALTER TABLE notification_attempts DROP COLUMN retry_key;
  END IF;
  IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='notification_attempts' AND column_name='phase') THEN
    ALTER TABLE notification_attempts DROP COLUMN phase;
  END IF;
END //
DELIMITER ;
CALL rollback_line_005();
DROP PROCEDURE rollback_line_005;
