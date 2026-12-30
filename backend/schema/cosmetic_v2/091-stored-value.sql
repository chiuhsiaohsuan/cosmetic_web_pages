-- cosmetic_v2 091 :: 療程儲值金. Applied after 090, as the same local DBA account. The mall account gets nothing new.
-- A member tops up (a 儲值方案 of the 後台: pay X, get Y more as 贈送金; or the 後台 enters money paid in the shop) and
-- pays treatments with the balance. Every use takes 本金 and 贈送金 in the proportion the member holds them; what is
-- not covered is paid the usual way. A member who asks for the balance back gets the 本金 left; 贈送金 is not refunded.
-- Points and 會員等級 count the treatment order (paid in part or whole with the balance) as before; a top-up is no
-- order and counts for neither. Amounts are whole NT$. Before 091 the site shows no 儲值金 and refuses to use it.
-- Applying it twice is harmless (CREATE TABLE IF NOT EXISTS; grants repeat).

-- ---------- 儲值方案 (後台設定) ----------
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`stored_value_plans` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(60) NOT NULL,
  `pay_amount` int unsigned NOT NULL,
  `bonus_amount` int unsigned NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `sort_order` smallint unsigned NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `updated_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_stored_value_plans` CHECK (((`pay_amount` between 100 and 200000) and (`bonus_amount` <= `pay_amount`) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`stored_value_plans` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 會員儲值金餘額 ----------
-- principal = 本金 (money paid), bonus = 贈送金. One row per member, made on the first top-up.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`stored_value_accounts` (
  `user_id` int NOT NULL,
  `principal` int unsigned NOT NULL DEFAULT '0',
  `bonus` int unsigned NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_stored_value_accounts_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`stored_value_accounts` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 儲值紀錄 (每次加值) ----------
-- method: Credit / ATM / CVS = 綠界金流 (merchant_trade_no starts with T; the same ReturnURL as orders), shop = the 後台
-- entered money paid in the shop (cash or transfer; paid at once, created_by = the admin).
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`stored_value_topups` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `plan_id` int unsigned DEFAULT NULL,
  `plan_name` varchar(60) DEFAULT NULL,
  `pay_amount` int unsigned NOT NULL,
  `bonus_amount` int unsigned NOT NULL DEFAULT '0',
  `method` enum('Credit','ATM','CVS','shop') NOT NULL,
  `status` enum('started','awaiting_payment','paid','failed') NOT NULL DEFAULT 'started',
  `merchant_trade_no` varchar(20) DEFAULT NULL,
  `trade_no` varchar(20) DEFAULT NULL,
  `payment_type` varchar(50) DEFAULT NULL,
  `bank_code` varchar(3) DEFAULT NULL,
  `v_account` varchar(16) DEFAULT NULL,
  `payment_no` varchar(14) DEFAULT NULL,
  `card_last4` varchar(4) DEFAULT NULL,
  `simulated` tinyint(1) NOT NULL DEFAULT '0',
  `rtn_code` int DEFAULT NULL,
  `rtn_msg` varchar(200) DEFAULT NULL,
  `note` varchar(100) DEFAULT NULL,
  `expire_at` datetime(3) DEFAULT NULL,
  `paid_at` datetime(3) DEFAULT NULL,
  `queried_at` datetime(3) DEFAULT NULL,
  `created_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stored_value_topups_trade` (`merchant_trade_no`),
  KEY `idx_stored_value_topups_user` (`user_id`,`id`),
  KEY `idx_stored_value_topups_status` (`status`,`created_at`),
  CONSTRAINT `fk_stored_value_topups_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_stored_value_topups` CHECK (((`pay_amount` between 1 and 200000) and (`bonus_amount` <= `pay_amount`) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`stored_value_topups` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 儲值金異動明細 ----------
-- topup (+), spend (− a treatment order), spend_return (+ the order was cancelled unpaid), refund_return (+ part of a
-- refund of an order paid with the balance), withdraw (− the 後台 refunded the 本金 left; 贈送金 is forfeited).
-- principal_after / bonus_after: the balance after this entry.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`stored_value_entries` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `kind` enum('topup','spend','spend_return','refund_return','withdraw') NOT NULL,
  `principal_delta` int NOT NULL,
  `bonus_delta` int NOT NULL,
  `principal_after` int unsigned NOT NULL,
  `bonus_after` int unsigned NOT NULL,
  `order_id` int DEFAULT NULL,
  `topup_id` bigint unsigned DEFAULT NULL,
  `refund_id` bigint unsigned DEFAULT NULL,
  `note` varchar(100) DEFAULT NULL,
  `actor_user_id` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stored_value_entries_refund` (`refund_id`),
  KEY `idx_stored_value_entries_user` (`user_id`,`id`),
  KEY `idx_stored_value_entries_order` (`order_id`),
  CONSTRAINT `fk_stored_value_entries_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT ON `cosmetic_v2`.`stored_value_entries` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 訂單使用的儲值金 ----------
-- What a treatment order took from the balance (本金 / 贈送金). The order total is unchanged; what is left to pay is
-- total − principal − bonus. returned = the order was cancelled unpaid and the amount went back.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`stored_value_order_uses` (
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `principal` int unsigned NOT NULL,
  `bonus` int unsigned NOT NULL,
  `status` enum('used','returned') NOT NULL DEFAULT 'used',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`order_id`),
  KEY `idx_stored_value_order_uses_user` (`user_id`),
  CONSTRAINT `fk_stored_value_order_uses_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_stored_value_order_uses` CHECK (((`principal` + `bonus`) > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`stored_value_order_uses` TO 'cosmetic_v2_app'@'127.0.0.1';
