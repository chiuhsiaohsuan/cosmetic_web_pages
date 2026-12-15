-- cosmetic_v2 066 :: 綠界金流 (ECPay AIO payments). Applied after 065, as the same local DBA account.
-- An unpaid order (待付款 / 未付款) may be paid through ECPay instead of a bank transfer: 信用卡一次付清, ATM 虛擬帳號 or
-- 超商代碼. The order keeps payment_method 'bank_transfer' (= paid before fulfilment); how it was paid is recorded here.
-- Every attempt is one row of ecpay_payments with its own MerchantTradeNo (a buyer may retry or switch method); a paid
-- result verified by its CheckMacValue (ECPay's server notice, the buyer's return or the API's own query) marks the
-- order paid exactly as the admin's 確認收款 does. ecpay_payment_events keeps every verified message (append-only).
-- scope 'group' is reserved for 合併付款 (one payment for an order_payment_groups group; order_id = the group number,
-- which is its first order). Refunds stay manual in ECPay's back office. No price, stock or points data changes here.
CREATE TABLE `cosmetic_v2`.`ecpay_payments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `merchant_trade_no` varchar(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `scope` enum('order','group') NOT NULL DEFAULT 'order',
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `choose_payment` enum('Credit','ATM','CVS') NOT NULL,
  `amount` int unsigned NOT NULL,
  `status` enum('started','awaiting_payment','paid','failed') NOT NULL DEFAULT 'started',
  `trade_no` varchar(20) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `payment_type` varchar(50) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `bank_code` varchar(3) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `v_account` varchar(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `payment_no` varchar(14) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `expire_at` datetime(3) DEFAULT NULL,
  `paid_at` datetime(3) DEFAULT NULL,
  `card_last4` char(4) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `simulated` tinyint(1) NOT NULL DEFAULT '0',
  -- When the order was marked paid by this payment; paid with applied_at NULL = the admin must look (e.g. the order was
  -- already cancelled or paid another way): refund it in ECPay's back office or settle it by hand.
  `applied_at` datetime(3) DEFAULT NULL,
  `rtn_code` int DEFAULT NULL,
  `rtn_msg` varchar(200) DEFAULT NULL,
  -- The last time the API asked ECPay (QueryTradeInfo) about this payment; ECPay limits how often it may be asked.
  `queried_at` datetime(3) DEFAULT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ecpay_payments_trade_no` (`merchant_trade_no`),
  UNIQUE KEY `uq_ecpay_payments_ecpay_no` (`trade_no`),
  KEY `idx_ecpay_payments_order` (`order_id`,`id`),
  KEY `idx_ecpay_payments_status` (`status`,`created_at`,`id`),
  CONSTRAINT `fk_ecpay_payments_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ecpay_payments_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_ecpay_payments_values` CHECK (((`amount` between 1 and 200000) and (`version` > 0)
    and ((`status` = 'paid') = (`paid_at` is not null)) and ((`applied_at` is null) or (`status` = 'paid'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cosmetic_v2`.`ecpay_payment_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `payment_id` bigint unsigned NOT NULL,
  `source` enum('notify','info','result','query') NOT NULL,
  `rtn_code` int DEFAULT NULL,
  `rtn_msg` varchar(200) DEFAULT NULL,
  `fields` json NOT NULL,
  `received_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_ecpay_payment_events_payment` (`payment_id`,`id`),
  CONSTRAINT `fk_ecpay_payment_events_payment` FOREIGN KEY (`payment_id`) REFERENCES `ecpay_payments` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_ecpay_payment_events_fields` CHECK ((json_type(`fields`) = _utf8mb4'OBJECT'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Site account: the buyer starts a payment, ECPay's notices and the API's queries update it and are appended.
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`ecpay_payments` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT ON `cosmetic_v2`.`ecpay_payment_events` TO 'cosmetic_v2_app'@'127.0.0.1';
