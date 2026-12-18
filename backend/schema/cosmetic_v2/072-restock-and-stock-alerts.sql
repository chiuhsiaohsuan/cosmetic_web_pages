-- cosmetic_v2 072 :: 到貨通知 and 低庫存提醒. Applied after 071, as the same local DBA account.
-- restock_requests: a member asks to be told when a sold-out SKU (products row) is back; one row per member and SKU.
-- The commerce worker sends one notice when the SKU is active and in stock again and records notified_at; asking again
-- later clears it. A member keeps at most 50 open requests (checked by the API).
-- stock_alert_settings: one row; the admin's 低庫存 threshold for 今日待辦 (a SKU on sale with stock at or below it, but
-- not 0, is listed; 0 = sold out is shown as such). Absent = the default 5.
-- Grants: site SELECT/INSERT/UPDATE/DELETE on restock_requests, SELECT/INSERT/UPDATE on stock_alert_settings; mall none.
-- No change to existing tables, prices, stock, orders or points.
CREATE TABLE `cosmetic_v2`.`restock_requests` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `sku_id` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `notified_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_restock_requests_member_sku` (`user_id`,`sku_id`),
  KEY `idx_restock_requests_open` (`notified_at`,`sku_id`),
  KEY `fk_restock_requests_sku` (`sku_id`),
  CONSTRAINT `fk_restock_requests_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_restock_requests_sku` FOREIGN KEY (`sku_id`) REFERENCES `products` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cosmetic_v2`.`stock_alert_settings` (
  `id` tinyint unsigned NOT NULL,
  `threshold` int unsigned NOT NULL,
  `updated_by` int NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `fk_stock_alert_settings_actor` (`updated_by`),
  CONSTRAINT `fk_stock_alert_settings_actor` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_stock_alert_settings_row` CHECK ((`id` = 1) AND (`threshold` <= 9999))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`restock_requests` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`stock_alert_settings` TO 'cosmetic_v2_app'@'127.0.0.1';
