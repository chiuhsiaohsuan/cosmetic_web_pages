-- cosmetic_v2 090 :: 會員線上改期 / 取消預約. Applied after 089, as the same local DBA account. The mall account gets
-- nothing new.
-- A member may cancel a confirmed appointment, or ask to move it (a 改期申請 the 後台 confirms like any booking request),
-- until member_change_hours before it starts; 0 = only the 後台 changes appointments (members are asked to contact us).
-- Before 090 the site keeps the old behaviour (members contact the shop to change an appointment). Applying it twice
-- stops at the ALTER (Duplicate column); the settings row is kept.

CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`service_booking_settings` (
  `id` tinyint unsigned NOT NULL,
  `member_change_hours` smallint unsigned NOT NULL DEFAULT '24',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `updated_by` int DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_service_booking_settings` CHECK (((`id` = 1) and (`member_change_hours` <= 168) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Starting value only (後台 changes it); kept if the file is applied again.
INSERT IGNORE INTO `cosmetic_v2`.`service_booking_settings`(id,member_change_hours,updated_at) VALUES (1,24,UTC_TIMESTAMP(3));
GRANT SELECT, UPDATE ON `cosmetic_v2`.`service_booking_settings` TO 'cosmetic_v2_app'@'127.0.0.1';

-- 預約紀錄: reschedule marks a 改期申請; ended says what became of an approved request's appointment afterwards
-- (cancelled by the member or the 後台, or moved to another time), so 會員中心 does not keep calling it 已確認.
-- The site account already has SELECT, INSERT, UPDATE on this table.
ALTER TABLE `cosmetic_v2`.`service_booking_requests`
  ADD COLUMN `reschedule` tinyint(1) NOT NULL DEFAULT '0',
  ADD COLUMN `ended` enum('cancelled','moved') DEFAULT NULL;
