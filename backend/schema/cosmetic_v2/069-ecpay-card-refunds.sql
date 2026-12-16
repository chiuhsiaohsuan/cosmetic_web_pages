-- cosmetic_v2 069 :: 信用卡刷退 through 綠界金流 (CreditDetail/DoAction). Applied after 068, as the same local DBA account.
-- One row per approved 退款 (commerce_refunds) that the admin sent back to the buyer's card: the paid 綠界 card payment,
-- the amount, which DoAction steps were sent (R = 退刷 a closed trade; N = 放棄 an uncaptured authorisation; E then N =
-- 取消關帳 then 放棄) and ECPay's answer. 'sending' is written before ECPay is asked and kept if the answer never came
-- back: such a row is never sent again; the admin checks ECPay's back office and settles it by hand.
-- Grants: site SELECT/INSERT/UPDATE; mall none. No change to existing tables, prices, stock, orders or points.
CREATE TABLE `cosmetic_v2`.`ecpay_card_refunds` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `refund_id` bigint unsigned NOT NULL,
  `payment_id` bigint unsigned NOT NULL,
  `amount` int unsigned NOT NULL,
  `status` enum('sending','done','failed') NOT NULL DEFAULT 'sending',
  `actions` varchar(8) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `rtn_code` int DEFAULT NULL,
  `rtn_msg` varchar(200) DEFAULT NULL,
  `created_by` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ecpay_card_refunds_refund` (`refund_id`),
  KEY `idx_ecpay_card_refunds_payment` (`payment_id`,`status`),
  CONSTRAINT `fk_ecpay_card_refunds_refund` FOREIGN KEY (`refund_id`) REFERENCES `commerce_refunds` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ecpay_card_refunds_payment` FOREIGN KEY (`payment_id`) REFERENCES `ecpay_payments` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_ecpay_card_refunds_values` CHECK (((`amount` between 1 and 200000) and ((`status` = 'sending') = (`finished_at` is null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`ecpay_card_refunds` TO 'cosmetic_v2_app'@'127.0.0.1';
