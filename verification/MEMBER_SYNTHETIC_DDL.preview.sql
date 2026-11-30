-- PREVIEW ONLY. NO CONNECTION. No data rows or feature flags changed.
-- read_only remains ON. The following instance-wide SET requires explicit initialization approval.
SET GLOBAL super_read_only=OFF;
CREATE DATABASE cosmetic_test_member_20261022_64c9ab31 CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
USE cosmetic_test_member_20261022_64c9ab31;

-- SOURCE backend/test/member-fixture.proposed.sql
-- REVIEW ONLY: not executed. Only for a NEW, separately approved database:
-- cosmetic_test_member_20261022_64c9ab31 at 127.0.0.1:33307.
-- Never source this file into an existing database. No customer/P3 data copied.
-- Minimal variant of fixture.sql's six commerce prerequisite tables:
-- users.email is 254/utf8mb4/NOT NULL; reset columns match forgotPass.js.
-- Database charset must be utf8mb4; use utf8mb4_general_ci for legacy columns.
-- Then apply 001_shipments, 003_payment_method, 004_line_outbox,
-- 005_line_claim_send_finalize, 006_line_friendship, 007, 008 in that order.
-- 002_product_categories is outside this member-only baseline; order_requests
-- is already created by 001. Category API testing needs a separately reviewed 002.
-- Stop on the first failure. No IF NOT EXISTS, inserts, cleanup or retry here.
CREATE TABLE users (id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(100),email VARCHAR(254) CHARACTER SET utf8mb4 NOT NULL,password VARCHAR(255),phone VARCHAR(30),birthday DATE NULL,role VARCHAR(20) DEFAULT 'member',status VARCHAR(20) DEFAULT 'active',is_deleted TINYINT DEFAULT 0,reset_token VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,reset_token_expiry DATETIME(3) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE products (id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(100),price DECIMAL(12,2),stock INT,status VARCHAR(20) DEFAULT 'active',image VARCHAR(200),category VARCHAR(100),isHot TINYINT DEFAULT 0,specification TEXT,storage TEXT,`usage` TEXT,notice TEXT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE cart_item (id INT PRIMARY KEY AUTO_INCREMENT,user_id INT,product_id INT,quantity INT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE orders (id INT PRIMARY KEY AUTO_INCREMENT,user_id INT NULL,receiver_name VARCHAR(200),receiver_phone VARCHAR(200),receiver_email VARCHAR(254),receiver_address TEXT,total_amount DECIMAL(12,2),order_status VARCHAR(30),payment_status VARCHAR(30),created_at DATETIME DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE order_items (id INT PRIMARY KEY AUTO_INCREMENT,order_id INT,product_id INT,quantity INT,price DECIMAL(12,2)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE payments (id INT PRIMARY KEY AUTO_INCREMENT,order_id INT,payer_name VARCHAR(200),account_last5 VARCHAR(5),amount DECIMAL(12,2),status VARCHAR(30),submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


-- SOURCE backend/migrations/001_shipments.sql
-- Run against a backed-up LOCAL copy, never the production database.
-- Existing users/products/cart_item/orders/order_items/payments are prerequisites.
-- No existing rows are rewritten. Inspect SHOW CREATE TABLE first.
SET NAMES utf8mb4;
DROP PROCEDURE IF EXISTS migrate_order_delivery_001;
DELIMITER //
CREATE PROCEDURE migrate_order_delivery_001()
BEGIN
  DECLARE order_id_type VARCHAR(100);
  IF (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()
    AND table_name IN ('users','products','cart_item','orders','order_items','payments')) <> 6 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Existing store tables are required; do not use this as a baseline schema';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE()
    AND table_name IN ('users','products','cart_item','orders','order_items','payments') AND engine <> 'InnoDB') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Transaction tables must use InnoDB; review and convert on a local copy first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='id') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Existing orders schema is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='paid_at') THEN
    ALTER TABLE orders ADD COLUMN paid_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='shipped_at') THEN
    ALTER TABLE orders ADD COLUMN shipped_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='completed_at') THEN
    ALTER TABLE orders ADD COLUMN completed_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='customer_received_at') THEN
    ALTER TABLE orders ADD COLUMN customer_received_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='cancelled_at') THEN
    ALTER TABLE orders ADD COLUMN cancelled_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='cancel_reason') THEN
    ALTER TABLE orders ADD COLUMN cancel_reason TEXT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='payments' AND column_name='confirmed_at') THEN
    ALTER TABLE payments ADD COLUMN confirmed_at DATETIME NULL;
  END IF;
  SELECT column_type INTO order_id_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='id';
  -- Match the actual parent key type, including signed/unsigned.
  SET @ddl=CONCAT('CREATE TABLE IF NOT EXISTS shipments (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    order_id ',order_id_type,' NOT NULL,
    carrier_name VARCHAR(200) NOT NULL DEFAULT '''',
    carrier_code VARCHAR(200) NOT NULL DEFAULT '''',
    tracking_number VARCHAR(200) NOT NULL DEFAULT '''',
    tracking_url VARCHAR(2048) NOT NULL DEFAULT '''',
    logistics_status ENUM(''待交寄'',''運送中'',''配送中'',''已送達'',''配送異常'',''退回'') NOT NULL DEFAULT ''待交寄'',
    shipped_at DATETIME NULL,
    delivered_at DATETIME NULL,
    status_updated_at DATETIME NULL,
    source ENUM(''manual'',''integration'') NOT NULL DEFAULT ''manual'',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_shipments_order (order_id,id),
    INDEX idx_shipments_tracking (tracking_number),
    CONSTRAINT fk_shipments_order FOREIGN KEY (order_id) REFERENCES orders(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='orders' AND index_name='idx_orders_user_created') THEN
    CREATE INDEX idx_orders_user_created ON orders(user_id,created_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='order_items' AND index_name='idx_order_items_order') THEN
    CREATE INDEX idx_order_items_order ON order_items(order_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='cart_item' AND index_name='idx_cart_user_product') THEN
    CREATE INDEX idx_cart_user_product ON cart_item(user_id,product_id);
  END IF;
END//
CALL migrate_order_delivery_001()//
DROP PROCEDURE migrate_order_delivery_001//
DELIMITER ;

CREATE TABLE IF NOT EXISTS order_requests (
  scope VARCHAR(100) NOT NULL,
  request_key VARCHAR(100) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  result_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scope,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


-- SOURCE backend/migrations/003_payment_method.sql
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


-- SOURCE backend/migrations/004_line_outbox.sql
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


-- SOURCE backend/migrations/005_line_claim_send_finalize.sql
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


-- SOURCE backend/migrations/006_line_friendship.sql
-- Additive. Requires 004. Official worker additionally requires 005.
-- Explicit operator execution only. No backfill and no automatic retry.
ALTER TABLE line_bindings ADD COLUMN friendship_confirmed_at DATETIME(3) NULL;


-- SOURCE backend/migrations/007_member_identity.proposed.sql
-- PROPOSAL ONLY. Not executed. First application is ONLY to a newly approved
-- synthetic cosmetic_test_member_* database, never production or either P3 DB.
-- 001..006 are the preceding reviewed schema. No automatic repair or rollback.
-- The repository fixture proves INT user keys and VARCHAR(200) email only;
-- that is NOT production evidence. This draft requires email capacity >=254.
-- A narrower column requires a separately reviewed widening, not an inferred ALTER.
DELIMITER //
CREATE PROCEDURE proposed_member_identity_007()
BEGIN
  DECLARE user_type VARCHAR(80);
  IF DATABASE() IS NULL OR DATABASE() NOT REGEXP '^cosmetic_test_member_[a-z0-9_]+$' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Only a separately approved new synthetic member database is allowed';
  END IF;
  IF (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='users' AND engine='InnoDB')<>1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='users must already exist as InnoDB';
  END IF;
  SELECT column_type INTO user_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='id';
  IF user_type IS NULL OR user_type NOT REGEXP '^(tinyint|smallint|mediumint|int|bigint)([(][0-9]+[)])?( unsigned)?$' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Inspect actual users primary-key type; unsupported schema';
  END IF;
  IF (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='users' AND index_name='PRIMARY')<>1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='users must have a single-column primary key';
  END IF;
  IF (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='users' AND index_name='PRIMARY' AND column_name='id')<>1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='users.id must be the actual single-column primary key';
  END IF;
  IF (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name IN ('password','name','phone','status','is_deleted','role','reset_token','reset_token_expiry'))<>8 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Inspect identity/login/reset columns before applying this proposal';
  END IF;
  IF COALESCE((SELECT character_maximum_length FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='name'),0)<50
    OR COALESCE((SELECT character_maximum_length FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='phone'),0)<24
    OR COALESCE((SELECT character_maximum_length FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='password'),0)<60 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Profile column capacities require review';
  END IF;
  IF COALESCE((SELECT character_maximum_length FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='email'),0)<254 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Email capacity needs separate review before this proposal can run';
  END IF;
  IF (SELECT character_set_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='email')<>'utf8mb4' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Email character set must be reviewed before canonical uniqueness';
  END IF;
  IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name IN ('auth_version','email_canonical','email_verified_at'))
    OR EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('member_email_change_requests','member_security_rates','member_security_audit','member_mail_jobs')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Target columns or tables already exist; stop and investigate';
  END IF;
  IF EXISTS(SELECT 1 FROM users WHERE email IS NULL OR TRIM(email)='') OR
    EXISTS(SELECT 1 FROM users GROUP BY LOWER(TRIM(email)) COLLATE utf8mb4_bin HAVING COUNT(*)>1) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Email null/blank/canonical collision requires explicit review; no merge performed';
  END IF;
  -- The generated canonical value prevents legacy registration/admin writes from
  -- omitting the unique identity key. No historical verification is fabricated.
  ALTER TABLE users
    ADD CONSTRAINT chk_users_email_nonblank CHECK (email IS NOT NULL AND CHAR_LENGTH(TRIM(email))>0),
    ADD COLUMN email_canonical VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin GENERATED ALWAYS AS (LOWER(TRIM(email))) STORED,
    ADD UNIQUE KEY uq_users_email_canonical(email_canonical),
    ADD COLUMN email_verified_at DATETIME(3) NULL,
    ADD COLUMN auth_version INT UNSIGNED NOT NULL DEFAULT 0;
  SET @ddl=CONCAT('CREATE TABLE member_email_change_requests (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    user_id ',user_type,' NOT NULL,
    purpose ENUM(''email_change'') NOT NULL,
    previous_email VARCHAR(254) NOT NULL,
    new_email_canonical VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    code_hmac CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    auth_version INT UNSIGNED NOT NULL,
    failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    expires_at DATETIME(3) NOT NULL,
    resend_after DATETIME(3) NOT NULL,
    reauthenticated_at DATETIME(3) NOT NULL,
    consumed_at DATETIME(3) NULL, invalidated_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    INDEX idx_email_change_user(user_id,created_at,id), INDEX idx_email_change_expiry(expires_at),
    FOREIGN KEY(user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  CREATE TABLE member_security_rates (
    scope_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    window_start DATETIME(3) NOT NULL, attempts INT UNSIGNED NOT NULL,
    PRIMARY KEY(scope_hash,window_start)
  ) ENGINE=InnoDB;
  SET @ddl=CONCAT('CREATE TABLE member_security_audit (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id ',user_type,' NOT NULL,
    action VARCHAR(60) NOT NULL, reference_id CHAR(36) NOT NULL, created_at DATETIME(3) NOT NULL,
    INDEX idx_member_audit(user_id,created_at), FOREIGN KEY(user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  SET @ddl=CONCAT('CREATE TABLE member_mail_jobs (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, user_id ',user_type,' NOT NULL,
    event_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    kind ENUM(''email_change_code'',''email_changed_notice'') NOT NULL,
    challenge_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    payload_cipher TEXT NULL,
    status ENUM(''queued'',''processing'',''sent'',''suppressed'',''uncertain'') NOT NULL,
    created_at DATETIME(3) NOT NULL, INDEX idx_member_mail(status,created_at),
    FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(challenge_id) REFERENCES member_email_change_requests(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
END//
CALL proposed_member_identity_007()//
DROP PROCEDURE proposed_member_identity_007//
DELIMITER ;
-- Stop on partial DDL failure and retain evidence. No automatic rerun/drop.
-- Runtime audit rights: SELECT/INSERT only; no UPDATE/DELETE on audit.


-- SOURCE backend/migrations/008_member_addresses.proposed.sql
-- PROPOSAL ONLY, NOT EXECUTED. Same synthetic-only guard as 007.
-- 007 must be ready; never re-create users/orders or copy customer/P3 rows.
DELIMITER //
CREATE PROCEDURE proposed_member_addresses_008()
BEGIN
  DECLARE user_type VARCHAR(80);
  DECLARE order_type VARCHAR(80);
  IF DATABASE() IS NULL OR DATABASE() NOT REGEXP '^cosmetic_test_member_[a-z0-9_]+$' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Only a separately approved new synthetic member database is allowed';
  END IF;
  IF (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('users','orders') AND engine='InnoDB')<>2
    OR (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name IN ('auth_version','email_canonical','email_verified_at'))<>3 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Expected InnoDB users/orders and migration 007 are required';
  END IF;
  SELECT column_type INTO user_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name='id';
  SELECT column_type INTO order_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='id';
  IF user_type IS NULL OR user_type NOT REGEXP '^(tinyint|smallint|mediumint|int|bigint)([(][0-9]+[)])?( unsigned)?$' OR order_type IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Missing actual parent-key type evidence';
  END IF;
  IF EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('member_addresses','member_address_defaults','member_address_requests'))
    OR EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name IN ('receiver_county','receiver_district','receiver_postal_code','receiver_address_detail','receiver_address_data_version')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Address targets already exist; stop, do not overwrite';
  END IF;
  SET @ddl=CONCAT('CREATE TABLE member_addresses (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id ',user_type,' NOT NULL,
    recipient_name VARCHAR(50) NOT NULL, phone VARCHAR(24) NOT NULL,
    county VARCHAR(12) NOT NULL, district VARCHAR(12) NOT NULL, address_detail VARCHAR(150) NOT NULL,
    postal_code CHAR(3) NOT NULL, address_data_version VARCHAR(64) NOT NULL,
    version BIGINT UNSIGNED NOT NULL DEFAULT 1, created_at DATETIME(3) NOT NULL, updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_member_address_owner(user_id,id), CHECK(version>0), FOREIGN KEY(user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  SET @ddl=CONCAT('CREATE TABLE member_address_defaults (
    user_id ',user_type,' PRIMARY KEY, address_id BIGINT UNSIGNED NOT NULL,
    FOREIGN KEY(user_id,address_id) REFERENCES member_addresses(user_id,id)
  ) ENGINE=InnoDB');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  SET @ddl=CONCAT('CREATE TABLE member_address_requests (
    user_id ',user_type,' NOT NULL, request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) CHARACTER SET ascii NOT NULL, result_json JSON NOT NULL, created_at DATETIME(3) NOT NULL,
    PRIMARY KEY(user_id,request_key), FOREIGN KEY(user_id) REFERENCES users(id)
  ) ENGINE=InnoDB');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  ALTER TABLE orders ADD COLUMN receiver_county VARCHAR(12) NULL,
    ADD COLUMN receiver_district VARCHAR(12) NULL, ADD COLUMN receiver_postal_code CHAR(3) NULL,
    ADD COLUMN receiver_address_detail VARCHAR(150) NULL, ADD COLUMN receiver_address_data_version VARCHAR(64) NULL;
END//
CALL proposed_member_addresses_008()//
DROP PROCEDURE proposed_member_addresses_008//
DELIMITER ;
-- No order_id FK is introduced; the address snapshot belongs to the existing
-- orders row. Existing order key type, indexes and dispatch schema are unchanged.

-- Parameterized by the initializer; ? is never a literal password or a mysql CLI command.
CREATE USER 'mem_ro_64c9ab31'@'127.0.0.1' IDENTIFIED BY ?;
CREATE USER 'mem_app_64c9ab31'@'127.0.0.1' IDENTIFIED BY ?;
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.users TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.products TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.cart_item TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.orders TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.order_items TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.payments TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.shipments TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.order_requests TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.line_bindings TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.line_link_requests TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.notification_outbox TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.line_binding_audit TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.notification_attempts TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.line_webhook_receipts TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.notification_mock_receipts TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.notification_send_reservations TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.member_email_change_requests TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.member_security_rates TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.member_security_audit TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.member_mail_jobs TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.member_addresses TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.member_address_defaults TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.member_address_requests TO 'mem_ro_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT ON cosmetic_test_member_20261022_64c9ab31.users TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT ON cosmetic_test_member_20261022_64c9ab31.products TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,DELETE ON cosmetic_test_member_20261022_64c9ab31.cart_item TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT ON cosmetic_test_member_20261022_64c9ab31.orders TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT ON cosmetic_test_member_20261022_64c9ab31.order_items TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT,UPDATE ON cosmetic_test_member_20261022_64c9ab31.order_requests TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT,UPDATE,DELETE ON cosmetic_test_member_20261022_64c9ab31.member_addresses TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT,UPDATE,DELETE ON cosmetic_test_member_20261022_64c9ab31.member_address_defaults TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT ON cosmetic_test_member_20261022_64c9ab31.member_address_requests TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT,UPDATE ON cosmetic_test_member_20261022_64c9ab31.member_email_change_requests TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT,UPDATE ON cosmetic_test_member_20261022_64c9ab31.member_security_rates TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT INSERT ON cosmetic_test_member_20261022_64c9ab31.member_security_audit TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT SELECT,INSERT,UPDATE ON cosmetic_test_member_20261022_64c9ab31.member_mail_jobs TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT UPDATE (name,phone,email,email_verified_at,password,reset_token,reset_token_expiry,auth_version) ON cosmetic_test_member_20261022_64c9ab31.users TO 'mem_app_64c9ab31'@'127.0.0.1';
GRANT UPDATE (stock) ON cosmetic_test_member_20261022_64c9ab31.products TO 'mem_app_64c9ab31'@'127.0.0.1';
-- FINALLY: attempted once even after failure; no reconnect or DDL replay.
SET GLOBAL super_read_only=ON;
SELECT @@read_only ro,@@super_read_only sro;
-- Lost restoration acknowledgement/readback: READ_ONLY_RESTORE_UNVERIFIED, never PASS.
