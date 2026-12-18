-- cosmetic_v2 075 :: 滿額贈 / 加價購, 推薦好友, 後台兩步驟驗證 and 登入紀錄. Applied after 074, as the same local DBA account.
-- Grants are listed with each part; the mall account gets nothing. No change to existing rows, prices, stock, orders or points.

-- ---------- 滿額贈 / 加價購 ----------
-- Two more kinds of promotion, applied at checkout to general (shipped) goods only, like the others:
--   gift   滿額贈: goods (after 打折 / 特價 / 優惠組合, before 滿額折抵 and 優惠券) reaching min_amount get gift_quantity of the
--          gift named gift_name (a sample or a small item packed by hand: not a product option, products.stock is not used).
--          gift_stock is how many are left (NULL = no limit); an order takes its quantity, a cancelled order gives it back.
--          One gift per order: the highest threshold reached that still has stock.
--   addon  加價購: when the other goods (the add-on option itself not counted) reach min_amount (0 = any), up to addon_limit
--          pieces of addon_sku_id cost addon_price each. The saving is a line discount spread into the line's paid amount
--          (like 優惠組合), so refunds return what the line really cost.
-- The kind enum keeps every existing value; the new columns are NULL for every other kind (chk_promotions_gift_addon).
ALTER TABLE `cosmetic_v2`.`promotions`
  MODIFY COLUMN `kind` enum('percent_off','sale_price','threshold','bonus_points','mix_match','bundle','gift','addon') NOT NULL,
  ADD COLUMN `gift_name` varchar(60) DEFAULT NULL AFTER `points_multiplier`,
  ADD COLUMN `gift_quantity` tinyint unsigned DEFAULT NULL AFTER `gift_name`,
  ADD COLUMN `gift_stock` int unsigned DEFAULT NULL AFTER `gift_quantity`,
  ADD COLUMN `addon_sku_id` int DEFAULT NULL AFTER `gift_stock`,
  ADD COLUMN `addon_price` int unsigned DEFAULT NULL AFTER `addon_sku_id`,
  ADD COLUMN `addon_limit` tinyint unsigned DEFAULT NULL AFTER `addon_price`,
  ADD KEY `fk_promotions_addon_sku` (`addon_sku_id`),
  ADD CONSTRAINT `fk_promotions_addon_sku` FOREIGN KEY (`addon_sku_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  ADD CONSTRAINT `chk_promotions_gift_addon` CHECK (((`kind` <> 'gift') or ((coalesce(`min_amount`,0) between 1 and 10000000)
      and (char_length(trim(coalesce(`gift_name`,''))) between 1 and 60) and (coalesce(`gift_quantity`,0) between 1 and 10)
      and ((`gift_stock` is null) or (`gift_stock` <= 1000000))))
    and ((`kind` = 'gift') or ((`gift_name` is null) and (`gift_quantity` is null) and (`gift_stock` is null)))
    and ((`kind` <> 'addon') or ((`min_amount` between 0 and 10000000) and (`addon_sku_id` is not null)
      and (coalesce(`addon_price`,0) between 1 and 1000000) and (coalesce(`addon_limit`,0) between 1 and 10)))
    and ((`kind` = 'addon') or ((`addon_sku_id` is null) and (`addon_price` is null) and (`addon_limit` is null))));

-- order_gifts: the gift each order got (one per order and promotion). returned_at is set once when a cancelled order gives
-- the gift back to gift_stock. Kept with the order (RESTRICT): 出貨單 and the order page read it.
CREATE TABLE `cosmetic_v2`.`order_gifts` (
  `order_id` int NOT NULL,
  `promotion_id` int unsigned NOT NULL,
  `gift_name` varchar(60) NOT NULL,
  `quantity` tinyint unsigned NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `returned_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`order_id`,`promotion_id`),
  KEY `fk_order_gifts_promotion` (`promotion_id`),
  CONSTRAINT `fk_order_gifts_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_order_gifts_promotion` FOREIGN KEY (`promotion_id`) REFERENCES `promotions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_order_gifts_values` CHECK (((`quantity` between 1 and 10) and (char_length(trim(`gift_name`)) between 1 and 60)
    and ((`returned_at` is null) or (`returned_at` >= `created_at`))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`order_gifts` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 推薦好友 ----------
-- Two more automatic 會員優惠券 (set up in 後台 › 優惠券 like 生日券 / 首購券):
--   referral_welcome  given to a new member who registered with a referral code (issue_key referral_welcome:<member>)
--   referral_reward   given to the referrer when that member's first order is completed (issue_key referral_reward:<member>)
-- Both enums keep every existing value.
ALTER TABLE `cosmetic_v2`.`coupons`
  MODIFY COLUMN `auto_issue` enum('none','birthday','first_order','referral_welcome','referral_reward') NOT NULL DEFAULT 'none';
ALTER TABLE `cosmetic_v2`.`member_coupons`
  MODIFY COLUMN `source` enum('birthday','first_order','manual','referral_welcome','referral_reward') NOT NULL;

-- member_referral_codes: each member's code (8 characters without 0/O/1/I/L), made the first time it is asked for.
CREATE TABLE `cosmetic_v2`.`member_referral_codes` (
  `user_id` int NOT NULL,
  `code` char(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uq_member_referral_codes_code` (`code`),
  CONSTRAINT `fk_member_referral_codes_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_member_referral_codes_code` CHECK (regexp_like(`code`,'^[2-9A-HJKMNP-Z]{8}$','c'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- member_referrals: who registered with whose code (one referrer per new member, never the member's own), and when the
-- referrer's coupon was given for that member's first completed order. A member never refers themself (checked by the
-- API: MySQL does not allow a CHECK on columns with ON DELETE CASCADE).
CREATE TABLE `cosmetic_v2`.`member_referrals` (
  `referee_id` int NOT NULL,
  `referrer_id` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `rewarded_order_id` int DEFAULT NULL,
  `rewarded_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`referee_id`),
  KEY `idx_member_referrals_referrer` (`referrer_id`,`created_at`),
  KEY `idx_member_referrals_due` (`rewarded_at`,`referee_id`),
  KEY `fk_member_referrals_order` (`rewarded_order_id`),
  CONSTRAINT `fk_member_referrals_referee` FOREIGN KEY (`referee_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_member_referrals_referrer` FOREIGN KEY (`referrer_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_member_referrals_order` FOREIGN KEY (`rewarded_order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_member_referrals_values` CHECK ((((`rewarded_at` is null) = (`rewarded_order_id` is null))
    and ((`rewarded_at` is null) or (`rewarded_at` >= `created_at`))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT ON `cosmetic_v2`.`member_referral_codes` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`member_referrals` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 後台兩步驟驗證 / 登入紀錄 ----------
-- admin_totp: an admin's authenticator key, sealed with AES-256-GCM under a key derived from JWT_SECRET (never stored
-- in plain text), the last 30-second step used (a code works once), and sha256 hashes of the unused 備用碼.
-- enabled_at stays NULL until the first code confirms the set-up. Lost phone and 備用碼: the DBA deletes the row.
CREATE TABLE `cosmetic_v2`.`admin_totp` (
  `user_id` int NOT NULL,
  `secret_enc` varchar(200) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `enabled_at` datetime(3) DEFAULT NULL,
  `last_step` bigint unsigned NOT NULL DEFAULT '0',
  `recovery_hashes` json DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_admin_totp_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- login_events: sign-ins (and wrong passwords / codes) of known accounts, kept 90 days. device_hash is the sha256 of a
-- random browser cookie, so a sign-in from a browser not seen before can be told apart (an admin gets an e-mail then).
CREATE TABLE `cosmetic_v2`.`login_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `outcome` enum('ok','bad_password','bad_code','disabled') NOT NULL,
  `method` enum('password','line') NOT NULL,
  `device_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `new_device` tinyint(1) NOT NULL DEFAULT '0',
  `user_agent` varchar(255) NOT NULL DEFAULT '',
  `ip` varchar(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_login_events_user` (`user_id`,`created_at`),
  KEY `idx_login_events_device` (`user_id`,`device_hash`,`outcome`),
  KEY `idx_login_events_created` (`created_at`),
  CONSTRAINT `fk_login_events_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`admin_totp` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`login_events` TO 'cosmetic_v2_app'@'127.0.0.1';
