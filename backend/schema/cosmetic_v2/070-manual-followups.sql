-- cosmetic_v2 070 :: Manual follow-ups. Applied after 069, as the same local DBA account.
-- ecpay_payment_settlements: a 綠界 payment that came back paid but could not be put on its order (the order was
-- already cancelled or paid another way; ecpay_payments.status='paid' with applied_at NULL) waits in 今日待辦 until the
-- admin has refunded it in ECPay's back office (or settled it otherwise) and writes down what was done: one row each.
-- commerce_refund_accounts: the bank account a member gives with a 退款 request for an order not paid by card (bank
-- transfer, ATM, 超商代碼), so the admin can send the money back without asking; one row per refund request.
-- Grants: site SELECT/INSERT on both; mall none. No change to existing tables, prices, stock, orders or points.
CREATE TABLE `cosmetic_v2`.`ecpay_payment_settlements` (
  `payment_id` bigint unsigned NOT NULL,
  `note` varchar(200) NOT NULL,
  `settled_by` int NOT NULL,
  `settled_at` datetime(3) NOT NULL,
  PRIMARY KEY (`payment_id`),
  KEY `fk_ecpay_payment_settlements_actor` (`settled_by`),
  CONSTRAINT `fk_ecpay_payment_settlements_payment` FOREIGN KEY (`payment_id`) REFERENCES `ecpay_payments` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ecpay_payment_settlements_actor` FOREIGN KEY (`settled_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_ecpay_payment_settlements_note` CHECK ((char_length(trim(`note`)) > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cosmetic_v2`.`commerce_refund_accounts` (
  `refund_id` bigint unsigned NOT NULL,
  `bank_code` char(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `branch` varchar(30) DEFAULT NULL,
  `account_no` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `account_name` varchar(50) NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`refund_id`),
  CONSTRAINT `fk_commerce_refund_accounts_refund` FOREIGN KEY (`refund_id`) REFERENCES `commerce_refunds` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_commerce_refund_accounts_values` CHECK (((`bank_code` regexp '^[0-9]{3}$') and (`account_no` regexp '^[0-9]{6,16}$')
    and (char_length(trim(`account_name`)) > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT ON `cosmetic_v2`.`ecpay_payment_settlements` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT ON `cosmetic_v2`.`commerce_refund_accounts` TO 'cosmetic_v2_app'@'127.0.0.1';
