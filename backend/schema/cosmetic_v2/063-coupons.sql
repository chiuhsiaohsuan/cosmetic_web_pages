-- cosmetic_v2 063 :: 優惠券. Applied after 062, as the same local DBA account.
-- Two kinds, both maintained in 後台 › 優惠券 and applied at checkout to general (shipped) goods only (treatments and
-- the points mall take no coupon, as with 行銷活動):
--   code    優惠代碼 the buyer types (e.g. XMAS2026); usable from starts_at to ends_at by everyone or members only
--           (audience), with an optional total limit and per-buyer limit (a guest is counted by the phone number).
--   member  會員優惠券 given to one member (member_coupons): automatically (auto_issue birthday: once a year in the
--           birthday month; first_order: once, usable only while the member has no order) or by hand in 後台. Each
--           given coupon is usable for valid_days from the day it is given.
-- One coupon per order, after 行銷活動 (打折 / 特價 / 優惠組合 / 滿額): amount (whole NT$ off), percent (% off, optional
-- cap) or free_shipping, each with an optional minimum of goods after promotions. The discount is spread over the
-- order lines' paid amounts, so refunds of single lines stay right.
-- coupon_redemptions keeps the coupon an order used. An order cancelled before payment (by the member, by 後台 or after
-- the payment deadline) releases it (status released), and a member coupon becomes usable again; after payment it stays
-- used. Times are UTC. Rows are never deleted (switch a coupon off with is_enabled; it then cannot be used or given).
CREATE TABLE `cosmetic_v2`.`coupons` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(60) NOT NULL,
  `kind` enum('code','member') NOT NULL,
  `code` varchar(20) DEFAULT NULL,
  `auto_issue` enum('none','birthday','first_order') NOT NULL DEFAULT 'none',
  `audience` enum('all','members') NOT NULL DEFAULT 'members',
  `discount_type` enum('amount','percent','free_shipping') NOT NULL,
  `amount_off` int unsigned DEFAULT NULL,
  `percent_off_bps` smallint unsigned DEFAULT NULL,
  `max_discount` int unsigned DEFAULT NULL,
  `min_amount` int unsigned DEFAULT NULL,
  `valid_days` smallint unsigned DEFAULT NULL,
  `total_limit` int unsigned DEFAULT NULL,
  `per_buyer_limit` smallint unsigned DEFAULT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `is_enabled` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_coupons_code` (`code`),
  KEY `idx_coupons_auto` (`kind`,`auto_issue`,`is_enabled`),
  CONSTRAINT `chk_coupons_kind` CHECK ((((`kind` = 'code') = (`code` is not null))
    and ((`code` is null) or regexp_like(`code`,'^[A-Z0-9]{4,20}$','c'))
    and ((`kind` = 'code') or ((`audience` = 'members') and (`valid_days` between 1 and 366) and (`total_limit` is null) and (`per_buyer_limit` is null)))
    and ((`kind` = 'member') or ((`auto_issue` = 'none') and (`valid_days` is null))))),
  CONSTRAINT `chk_coupons_discount` CHECK ((((`discount_type` <> 'amount') or ((`amount_off` between 1 and 1000000) and (`percent_off_bps` is null) and (`max_discount` is null)))
    and ((`discount_type` <> 'percent') or ((`percent_off_bps` between 100 and 9500) and (`amount_off` is null) and ((`max_discount` is null) or (`max_discount` between 1 and 1000000))))
    and ((`discount_type` <> 'free_shipping') or ((`amount_off` is null) and (`percent_off_bps` is null) and (`max_discount` is null)))
    and ((`min_amount` is null) or (`min_amount` between 1 and 10000000)))),
  CONSTRAINT `chk_coupons_values` CHECK (((char_length(trim(`name`)) between 1 and 60) and (`ends_at` > `starts_at`) and (`is_enabled` in (0,1))
    and ((`total_limit` is null) or (`total_limit` between 1 and 1000000)) and ((`per_buyer_limit` is null) or (`per_buyer_limit` between 1 and 100))
    and (`version` > 0) and (`updated_at` >= `created_at`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 會員優惠券 given to one member. issue_key makes giving idempotent: birthday:<year>:<user> (one a year, whatever the
-- birthday is changed to), first_order:<user> (once), manual:<coupon>:<batch>:<user> (one per 後台 batch).
CREATE TABLE `cosmetic_v2`.`member_coupons` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `coupon_id` int unsigned NOT NULL,
  `user_id` int NOT NULL,
  `issue_key` varchar(80) NOT NULL,
  `source` enum('birthday','first_order','manual') NOT NULL,
  `status` enum('available','used') NOT NULL DEFAULT 'available',
  `used_order_id` int DEFAULT NULL,
  `valid_from` datetime(3) NOT NULL,
  `valid_until` datetime(3) NOT NULL,
  `issued_by` int DEFAULT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_member_coupons_issue` (`issue_key`),
  KEY `idx_member_coupons_member` (`user_id`,`status`,`valid_until`),
  KEY `idx_member_coupons_coupon` (`coupon_id`,`status`),
  CONSTRAINT `fk_member_coupons_coupon` FOREIGN KEY (`coupon_id`) REFERENCES `coupons` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_member_coupons_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_member_coupons_order` FOREIGN KEY (`used_order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_member_coupons_values` CHECK (((`valid_until` > `valid_from`) and ((`status` = 'used') = (`used_order_id` is not null))
    and (char_length(`issue_key`) between 5 and 80) and (`version` > 0) and (`updated_at` >= `created_at`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The coupon an order used (one per order). buyer_key counts the per-buyer limit: u:<user id> for a member,
-- p:<sha-256 of the phone digits> for a guest. discount is the whole NT$ taken off the goods; shipping_waived the
-- shipping fee a free_shipping coupon took off.
CREATE TABLE `cosmetic_v2`.`coupon_redemptions` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `coupon_id` int unsigned NOT NULL,
  `member_coupon_id` bigint unsigned DEFAULT NULL,
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `buyer_key` varchar(80) NOT NULL,
  `code` varchar(20) DEFAULT NULL,
  `discount` int unsigned NOT NULL,
  `shipping_waived` int unsigned NOT NULL,
  `status` enum('active','released') NOT NULL DEFAULT 'active',
  `created_at` datetime(3) NOT NULL,
  `released_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_coupon_redemptions_order` (`order_id`),
  KEY `idx_coupon_redemptions_count` (`coupon_id`,`status`,`buyer_key`),
  CONSTRAINT `fk_coupon_redemptions_coupon` FOREIGN KEY (`coupon_id`) REFERENCES `coupons` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_coupon_redemptions_member_coupon` FOREIGN KEY (`member_coupon_id`) REFERENCES `member_coupons` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_coupon_redemptions_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_coupon_redemptions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_coupon_redemptions_values` CHECK (((`discount` <= 10000000) and (`shipping_waived` <= 1000000) and ((`discount` + `shipping_waived`) > 0)
    and ((`status` = 'released') = (`released_at` is not null)) and ((`released_at` is null) or (`released_at` >= `created_at`))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`coupons` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`member_coupons` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`coupon_redemptions` TO 'cosmetic_v2_app'@'127.0.0.1';
