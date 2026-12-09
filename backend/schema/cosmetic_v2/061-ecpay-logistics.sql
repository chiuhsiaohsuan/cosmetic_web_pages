-- cosmetic_v2 061 :: 綠界物流 (ECPay logistics). Applied after 060, as the same local DBA account.
-- A shipping method may be linked to one ECPay service: C2C store pickup (7-ELEVEN 交貨便 / 全家店到店 / 萊爾富店到店)
-- or home delivery (黑貓宅急便 / 中華郵政). An order placed with such a method keeps the receiver and store (or address)
-- in order_logistics; the admin books the parcel there, and ECPay's status notices are stored in order_logistics_events.
-- Payment is unchanged (bank transfer before booking; no cash on pickup). No price, stock or points data changes here.
ALTER TABLE `cosmetic_v2`.`shipping_methods`
  ADD COLUMN `ecpay_subtype` varchar(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL AFTER `destination`,
  ADD CONSTRAINT `chk_shipping_methods_ecpay` CHECK (((`ecpay_subtype` is null)
    or ((`destination` = 'store') and (`ecpay_subtype` in ('UNIMARTC2C','FAMIC2C','HILIFEC2C')))
    or ((`destination` = 'address') and (`ecpay_subtype` in ('TCAT','POST')))));

CREATE TABLE `cosmetic_v2`.`order_logistics` (
  `order_id` int NOT NULL,
  `subtype` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `receiver_name` varchar(50) NOT NULL,
  `receiver_phone` varchar(20) NOT NULL,
  `store_id` varchar(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `store_name` varchar(100) DEFAULT NULL,
  `store_address` varchar(200) DEFAULT NULL,
  `zip` varchar(6) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `address` varchar(255) DEFAULT NULL,
  `merchant_trade_no` varchar(20) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `logistics_id` varchar(32) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `cvs_payment_no` varchar(32) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `cvs_validation_no` varchar(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `booking_note` varchar(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `status_code` int DEFAULT NULL,
  `status_message` varchar(200) DEFAULT NULL,
  `status_at` datetime(3) DEFAULT NULL,
  `booked_at` datetime(3) DEFAULT NULL,
  `last_error` varchar(200) DEFAULT NULL,
  -- The pickup store closed: the store the member chose instead (kept until ECPay has it), and when ECPay last changed it.
  `requested_store_id` varchar(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `requested_store_name` varchar(100) DEFAULT NULL,
  `requested_store_address` varchar(200) DEFAULT NULL,
  `requested_store_at` datetime(3) DEFAULT NULL,
  `store_changed_at` datetime(3) DEFAULT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`order_id`),
  UNIQUE KEY `uq_order_logistics_trade_no` (`merchant_trade_no`),
  UNIQUE KEY `uq_order_logistics_id` (`logistics_id`),
  CONSTRAINT `fk_order_logistics_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_order_logistics_target` CHECK (((`subtype` in ('UNIMARTC2C','FAMIC2C','HILIFEC2C') and (`store_id` is not null) and (`address` is null))
    or ((`subtype` in ('TCAT','POST')) and (`store_id` is null) and (`address` is not null) and (`zip` is not null)))),
  CONSTRAINT `chk_order_logistics_booked` CHECK ((((`logistics_id` is null) = (`booked_at` is null)) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cosmetic_v2`.`order_logistics_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `logistics_id` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rtn_code` int NOT NULL,
  `rtn_msg` varchar(200) NOT NULL,
  `status_at` datetime(3) NOT NULL,
  `source` enum('notify','query') NOT NULL,
  `received_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_order_logistics_events` (`logistics_id`,`rtn_code`,`status_at`),
  KEY `idx_order_logistics_events_order` (`order_id`,`id`),
  CONSTRAINT `fk_order_logistics_events_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Site account: checkout records the receiver, the admin books and refreshes the parcel, ECPay's notices are appended.
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`order_logistics` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT ON `cosmetic_v2`.`order_logistics_events` TO 'cosmetic_v2_app'@'127.0.0.1';
-- Points-mall account: a redemption placed with such a method (shipped on its own) records its receiver at checkout.
GRANT INSERT ON `cosmetic_v2`.`order_logistics` TO 'cosmetic_v2_mall'@'127.0.0.1';
