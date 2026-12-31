-- cosmetic_v2 093 :: 療程未到紀錄. Applied after 092, as the same local DBA account.
-- service_no_shows: one row each time the 後台 marks a booked session 未到 (the member did not come). The 後台 chooses
--   every time whether the session is deducted (扣堂):
--   - deducted = 1: the session counts as used, like a completed one (it is also written to service_session_logs, and
--     session_no is that session's number; the last or only session completes the order as before);
--   - deducted = 0: the appointment is cancelled and the session can be booked again (session_no NULL).
--   The member sees their own 未到 records (and whether each was deducted) in 我的療程; the count per member is shown in
--   the 後台 only. Rows are never changed or deleted by the site.
-- Grants: the site account gets SELECT, INSERT on service_no_shows; the mall account gets nothing.
-- Before 093 the 後台 has no 未到 button (the API answers that 093 is not applied yet) and nothing else changes.

CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`service_no_shows` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `slot_id` bigint unsigned DEFAULT NULL,
  `deducted` tinyint(1) NOT NULL DEFAULT 0,
  `session_no` smallint unsigned DEFAULT NULL,
  `recorded_at` datetime(3) NOT NULL,
  `recorded_by` int NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_service_no_show_order` (`order_id`,`id`),
  KEY `idx_service_no_show_member` (`user_id`,`recorded_at`),
  KEY `fk_service_no_show_actor` (`recorded_by`),
  CONSTRAINT `fk_service_no_show_entitlement` FOREIGN KEY (`order_id`) REFERENCES `cosmetic_v2`.`service_entitlements` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_no_show_member` FOREIGN KEY (`user_id`) REFERENCES `cosmetic_v2`.`users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_no_show_actor` FOREIGN KEY (`recorded_by`) REFERENCES `cosmetic_v2`.`users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_no_show` CHECK (`ends_at` > `starts_at` AND `deducted` IN (0,1)
    AND ((`deducted` = 1 AND `session_no` BETWEEN 1 AND 50) OR (`deducted` = 0 AND `session_no` IS NULL)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT ON `cosmetic_v2`.`service_no_shows` TO 'cosmetic_v2_app'@'127.0.0.1';
