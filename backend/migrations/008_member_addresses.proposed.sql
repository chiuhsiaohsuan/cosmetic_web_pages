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
