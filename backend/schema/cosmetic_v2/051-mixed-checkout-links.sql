-- cosmetic_v2 051 :: mixed checkout (cash order + linked points redemption, shipped together).
-- A redemption created together with a general (cash) order holds the member's points and mall stock
-- ('linked_hold', no shipping fee of its own) until the cash order is paid; it is then debited exactly like
-- a free-shipping redemption ('no_payment_required'). If the cash order is cancelled or expires first, the
-- holds are released ('linked_released'). Applied after 050, as the same local DBA account.
CREATE TABLE `cosmetic_v2`.`points_mall_order_links` (
  `redemption_order_id` int NOT NULL,
  `cash_order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`redemption_order_id`),
  UNIQUE KEY `uq_points_mall_link_cash` (`cash_order_id`),
  KEY `idx_points_mall_link_user` (`user_id`,`redemption_order_id`),
  CONSTRAINT `fk_points_mall_link_redemption` FOREIGN KEY (`redemption_order_id`, `user_id`) REFERENCES `points_redemption_orders` (`order_id`, `user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_link_cash` FOREIGN KEY (`cash_order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_link_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_mall_link_distinct` CHECK ((`cash_order_id` <> `redemption_order_id`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE `cosmetic_v2`.`points_redemption_orders` DROP CHECK `chk_points_redemption_payment_state`;
ALTER TABLE `cosmetic_v2`.`points_redemption_orders`
  MODIFY `payment_state` enum('legacy','awaiting_payment','awaiting_review','paid','cancelled','expired','no_payment_required','reserving_no_payment','linked_hold','linked_released') NOT NULL DEFAULT 'legacy';
ALTER TABLE `cosmetic_v2`.`points_redemption_orders` ADD CONSTRAINT `chk_points_redemption_payment_state` CHECK ((((((`payment_state` = _utf8mb4'legacy') and (`payment_due_at` is null) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is not null)) or ((`payment_state` = _utf8mb4'awaiting_payment') and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is null) and (`shipping_payment_status` = _utf8mb4'unpaid')) or ((`payment_state` = _utf8mb4'awaiting_review') and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is not null) and (`active_payment_kind` = _utf8mb4'points_mall_shipping') and (`debit_txn_id` is null) and (`shipping_payment_status` = _utf8mb4'unpaid')) or ((`payment_state` = _utf8mb4'reserving_no_payment') and (`shipping_fee` = 0) and (`shipping_payment_status` = _utf8mb4'not_required') and (`shipping_mode` in (_utf8mb4'free',_utf8mb4'threshold_free')) and (`payment_due_at` is null) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is null)) or ((`payment_state` = _utf8mb4'no_payment_required') and (`shipping_fee` = 0) and (`shipping_payment_status` = _utf8mb4'not_required') and (`shipping_mode` in (_utf8mb4'free',_utf8mb4'threshold_free')) and (`payment_due_at` is null) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is not null)) or ((`payment_state` = _utf8mb4'paid') and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is not null) and (`active_payment_kind` = _utf8mb4'points_mall_shipping') and (`debit_txn_id` is not null) and (`shipping_payment_status` = _utf8mb4'paid')) or ((`payment_state` in (_utf8mb4'cancelled',_utf8mb4'expired')) and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is null) and (`shipping_payment_status` = _utf8mb4'unpaid')))) or ((`payment_state` in (_utf8mb4'linked_hold',_utf8mb4'linked_released')) and (`shipping_fee` = 0) and (`shipping_payment_status` = _utf8mb4'not_required') and (`shipping_mode` = _utf8mb4'free') and (`payment_due_at` is null) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is null))));

-- Mall account creates links with the redemption and reads them when settling; the site account only reads them.
GRANT SELECT, INSERT ON `cosmetic_v2`.`points_mall_order_links` TO 'cosmetic_v2_mall'@'127.0.0.1';
GRANT SELECT ON `cosmetic_v2`.`points_mall_order_links` TO 'cosmetic_v2_app'@'127.0.0.1';
