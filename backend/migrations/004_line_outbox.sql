-- Additive, rerunnable; requires 001-003. No existing store rows are rewritten.
SET NAMES utf8mb4;
DROP PROCEDURE IF EXISTS migrate_line_004;
DELIMITER //
CREATE PROCEDURE migrate_line_004()
BEGIN
  DECLARE user_type VARCHAR(100);
  DECLARE order_type VARCHAR(100);
  SELECT column_type INTO user_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='id';
  SELECT column_type INTO order_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='id';
  IF user_type IS NULL OR order_type IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Existing users/orders schema required';
  END IF;
  SET @ddl=CONCAT('CREATE TABLE IF NOT EXISTS line_bindings (
    user_id ',user_type,' NOT NULL PRIMARY KEY,
    line_user_id VARCHAR(33) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE,
    binding_version CHAR(36) CHARACTER SET ascii NOT NULL,
    notifications_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    consent_at DATETIME(3) NULL, consent_version VARCHAR(40) NULL,
    bound_at DATETIME(3) NULL, blocked BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  SET @ddl=CONCAT('CREATE TABLE IF NOT EXISTS line_link_requests (
    state_hash CHAR(64) CHARACTER SET ascii PRIMARY KEY, user_id ',user_type,' NOT NULL,
    session_hash CHAR(64) CHARACTER SET ascii NOT NULL, nonce VARCHAR(64) CHARACTER SET ascii NOT NULL,
    code_verifier VARCHAR(128) CHARACTER SET ascii NOT NULL, expected_version CHAR(36) CHARACTER SET ascii NOT NULL,
    expires_at DATETIME(3) NOT NULL, consumed_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_line_link_expiry(expires_at), INDEX idx_line_link_user(user_id),
    FOREIGN KEY(user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  SET @ddl=CONCAT('CREATE TABLE IF NOT EXISTS notification_outbox (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    event_key VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    order_id ',order_type,' NOT NULL, user_id ',user_type,' NULL,
    recipient_id VARCHAR(33) CHARACTER SET ascii COLLATE ascii_bin NULL,
    binding_version CHAR(36) CHARACTER SET ascii NULL,
    payload JSON NOT NULL, sender_mode ENUM(''mock'',''line'') NOT NULL DEFAULT ''mock'',
    status ENUM(''pending'',''processing'',''retry'',''simulated'',''accepted'',''cancelled'',''dead'',''uncertain'') NOT NULL,
    retry_key CHAR(36) CHARACTER SET ascii NOT NULL UNIQUE,
    attempts INT UNSIGNED NOT NULL DEFAULT 0, available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    lease_token CHAR(36) CHARACTER SET ascii NULL, lease_until DATETIME(3) NULL,
    first_attempt_at DATETIME(3) NULL, finished_at DATETIME(3) NULL,
    last_result VARCHAR(80) NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_outbox_ready(status,available_at,id), INDEX idx_outbox_lease(status,lease_until),
    INDEX idx_outbox_user(user_id,status), FOREIGN KEY(order_id) REFERENCES orders(id), FOREIGN KEY(user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
END //
DELIMITER ;
CALL migrate_line_004();
DROP PROCEDURE migrate_line_004;
CREATE TABLE IF NOT EXISTS line_binding_audit (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL, binding_version CHAR(36) CHARACTER SET ascii NOT NULL,
  action VARCHAR(30) NOT NULL, consent_version VARCHAR(40) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), INDEX idx_binding_audit(user_id,created_at)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS notification_attempts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, outbox_id BIGINT UNSIGNED NOT NULL,
  lease_token CHAR(36) CHARACTER SET ascii NOT NULL UNIQUE,
  sender_mode ENUM('mock','line') NOT NULL, outcome VARCHAR(40) NOT NULL DEFAULT 'started',
  http_status INT NULL, request_id VARCHAR(100) NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), finished_at DATETIME(3) NULL,
  INDEX idx_attempt_event(outbox_id,id), FOREIGN KEY(outbox_id) REFERENCES notification_outbox(id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS line_webhook_receipts (
  event_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;
-- Mock-only acceptance ledger: never evidence of delivery to LINE.
CREATE TABLE IF NOT EXISTS notification_mock_receipts (
  retry_key CHAR(36) CHARACTER SET ascii PRIMARY KEY, request_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  request_id CHAR(36) CHARACTER SET ascii NOT NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;
