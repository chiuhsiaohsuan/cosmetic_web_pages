-- cosmetic_v2 080 :: 療程包堂 (one treatment order for several sessions). Applied after 079, as the same local DBA account.
-- Grants: the site account gets SELECT, INSERT, UPDATE on service_packages and SELECT, INSERT on service_session_logs;
-- its existing UPDATE on service_entitlements covers the new columns. The mall account gets nothing. Existing rows are
-- kept: every existing treatment order becomes a 1-session order with nothing used yet.

-- service_packages: the 包堂方案 後台 sets per treatment (e.g. 5 堂 NT$13,500, 會員價 NT$12,500). 單堂 stays the
-- treatment's own price on products. A plan is never deleted (orders point at it); 後台 switches it off instead.
-- One plan per treatment and number of sessions; 2 to 50 sessions; whole-dollar prices, 會員價 not above the price.
CREATE TABLE `cosmetic_v2`.`service_packages` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `product_id` int NOT NULL,
  `sessions` smallint unsigned NOT NULL,
  `price` decimal(12,2) NOT NULL,
  `member_price` decimal(12,2) DEFAULT NULL,
  `status` enum('active','inactive') NOT NULL DEFAULT 'active',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_service_package_sessions` (`product_id`,`sessions`),
  CONSTRAINT `fk_service_package_product` FOREIGN KEY (`product_id`) REFERENCES `cosmetic_v2`.`products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_package` CHECK (`sessions` BETWEEN 2 AND 50 AND `price` > 0 AND `price` = ROUND(`price`, 0)
    AND (`member_price` IS NULL OR (`member_price` > 0 AND `member_price` <= `price` AND `member_price` = ROUND(`member_price`, 0))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- service_entitlements: how many sessions the order bought and how many are done. The order keeps ONE appointment
-- row, booked again for each next session (一次預約一堂); the order is completed with its last session.
ALTER TABLE `cosmetic_v2`.`service_entitlements`
  ADD COLUMN `sessions_total` smallint unsigned NOT NULL DEFAULT 1,
  ADD COLUMN `sessions_used` smallint unsigned NOT NULL DEFAULT 0,
  ADD COLUMN `package_id` bigint unsigned DEFAULT NULL,
  ADD CONSTRAINT `fk_service_entitlement_package` FOREIGN KEY (`package_id`) REFERENCES `cosmetic_v2`.`service_packages` (`id`) ON DELETE RESTRICT,
  ADD CONSTRAINT `chk_service_entitlement_sessions` CHECK (`sessions_total` BETWEEN 1 AND 50 AND `sessions_used` <= `sessions_total`);

-- service_session_logs: one row per completed session (time, slot and who confirmed it), so the history stays after
-- the appointment row is booked again for the next session.
CREATE TABLE `cosmetic_v2`.`service_session_logs` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `session_no` smallint unsigned NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `slot_id` bigint unsigned DEFAULT NULL,
  `completed_at` datetime(3) NOT NULL,
  `completed_by` int NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_service_session` (`order_id`,`session_no`),
  KEY `fk_service_session_actor` (`completed_by`),
  CONSTRAINT `fk_service_session_entitlement` FOREIGN KEY (`order_id`) REFERENCES `cosmetic_v2`.`service_entitlements` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_session_actor` FOREIGN KEY (`completed_by`) REFERENCES `cosmetic_v2`.`users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_session` CHECK (`session_no` BETWEEN 1 AND 50 AND `ends_at` > `starts_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`service_packages` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT ON `cosmetic_v2`.`service_session_logs` TO 'cosmetic_v2_app'@'127.0.0.1';
