-- cosmetic_v2 052 :: 合併匯款 (one bank transfer for the orders of one cart checkout).
-- A cart may hold a general (goods) order and treatment orders; each stays its own order, but the member pays them
-- with ONE transfer and the admin confirms that transfer once. This table only records which orders share the payment.
-- The group number is the smallest order id in the group (group_id <= order_id). Rows are never updated or deleted.
-- Applied after 051, as the same local DBA account.
CREATE TABLE `cosmetic_v2`.`order_payment_groups` (
  `order_id` int NOT NULL,
  `group_id` int NOT NULL,
  `user_id` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`order_id`),
  KEY `idx_order_payment_groups_group` (`group_id`,`order_id`),
  KEY `idx_order_payment_groups_user` (`user_id`,`group_id`),
  CONSTRAINT `fk_order_payment_groups_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_order_payment_groups_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_order_payment_groups_number` CHECK ((`group_id` <= `order_id`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Site account creates groups at checkout and reads them; no UPDATE/DELETE. The mall account does not use them.
GRANT SELECT, INSERT ON `cosmetic_v2`.`order_payment_groups` TO 'cosmetic_v2_app'@'127.0.0.1';
