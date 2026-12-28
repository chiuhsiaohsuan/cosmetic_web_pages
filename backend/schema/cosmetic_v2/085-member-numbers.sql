-- cosmetic_v2 085 :: 顯示用會員號 (e.g. CY260001). Applied after 084, as the same local DBA account.
-- users.id stays the internal key. Every member also gets a display number: 'CY' + the two-digit year (Taipei) the
-- number was issued + a sequence for that year, 4 digits (5+ digits only past 9,999 in a year). The site issues one
-- when a member registers; the worker gives one to any member still without (members registered while 085 was
-- applied but the old site was still running). Numbers are never reused or changed.
-- Existing members get numbers of the year this file is applied, in the order they registered (users.id).
-- Grants: site SELECT, INSERT, UPDATE on member_no_counters; users is unchanged (the site already has UPDATE).

-- ---------- 會員號 ----------
ALTER TABLE `cosmetic_v2`.`users`
  ADD COLUMN `member_no` varchar(12) NULL DEFAULT NULL,
  ADD UNIQUE KEY `uq_users_member_no` (`member_no`);

-- ---------- 每年的流水號 ----------
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`member_no_counters` (
  `year` smallint unsigned NOT NULL,
  `last_no` int unsigned NOT NULL,
  PRIMARY KEY (`year`),
  CONSTRAINT `chk_member_no_counters_values` CHECK (((`year` between 2000 and 2099) and (`last_no` >= 1)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`member_no_counters` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 既有會員補發 ----------
SET @member_no_year := YEAR(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00'));
UPDATE `cosmetic_v2`.`users` u
  JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS n FROM `cosmetic_v2`.`users`
        WHERE role = 'member' AND member_no IS NULL) t ON t.id = u.id
  SET u.member_no = CONCAT('CY', LPAD(@member_no_year MOD 100, 2, '0'), IF(t.n > 9999, t.n, LPAD(t.n, 4, '0')));
INSERT INTO `cosmetic_v2`.`member_no_counters` (`year`, `last_no`)
  SELECT @member_no_year, COUNT(*) FROM `cosmetic_v2`.`users`
  WHERE member_no LIKE CONCAT('CY', LPAD(@member_no_year MOD 100, 2, '0'), '%')
  HAVING COUNT(*) > 0;
