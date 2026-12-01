-- Additive and rerunnable. Legacy orders remain bank transfers; timestamps stay intact.
SET NAMES utf8mb4;
DROP PROCEDURE IF EXISTS migrate_payment_method_003;
DELIMITER //
CREATE PROCEDURE migrate_payment_method_003()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='payment_method') THEN
    ALTER TABLE orders ADD COLUMN payment_method ENUM('bank_transfer','cash_on_delivery') NOT NULL DEFAULT 'bank_transfer';
  END IF;
END //
DELIMITER ;
CALL migrate_payment_method_003();
DROP PROCEDURE migrate_payment_method_003;
