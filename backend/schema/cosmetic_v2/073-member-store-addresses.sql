-- cosmetic_v2 073 :: 會員常用超商取貨門市. Applied after 072, as the same local DBA account.
-- member_store_addresses: a member's saved pickup stores (7-ELEVEN / 全家 / 萊爾富 through 綠界物流), picked on the
-- 綠界 store map from 會員中心 > 常用收件地址, with the pickup name and mobile. Checkout offers them for store pickup of
-- the same chain. A member keeps at most 10 (checked by the API); version guards edits made in two tabs.
-- Grants: site SELECT/INSERT/UPDATE/DELETE; mall none.
-- No change to existing tables, prices, stock, orders or points.
CREATE TABLE `cosmetic_v2`.`member_store_addresses` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `recipient_name` varchar(50) NOT NULL,
  `phone` varchar(24) NOT NULL,
  `service` varchar(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `store_id` varchar(9) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `store_name` varchar(100) NOT NULL,
  `store_address` varchar(200) NOT NULL DEFAULT '',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_member_store_addresses_owner` (`user_id`,`id`),
  CONSTRAINT `fk_member_store_addresses_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_member_store_addresses_service` CHECK ((`service` in (_ascii'UNIMARTC2C',_ascii'FAMIC2C',_ascii'HILIFEC2C'))),
  CONSTRAINT `chk_member_store_addresses_version` CHECK ((`version` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`member_store_addresses` TO 'cosmetic_v2_app'@'127.0.0.1';
