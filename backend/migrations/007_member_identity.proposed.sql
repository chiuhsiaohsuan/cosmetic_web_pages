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
