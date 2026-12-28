-- cosmetic_v2 084 :: 會員等級 白鑽 / 藍鑽 (VIP) / 紅鑽 (VVIP). Applied after 083, as the same local DBA account.
-- Grants are listed with each part; the mall account gets nothing new (it already reads users and points_redemption_items).
-- Existing members start as 白鑽 (white); nothing is recalculated by this file. The site re-evaluates a member when an
-- order is completed or refunded, and the worker reviews tiers whose 12 months are up.

-- ---------- 等級門檻 (後台設定) ----------
-- min_spend: 近 12 個月 completed orders' paid amount (goods after discounts and coupons, refunds taken off, shipping not
-- counted) needed for the tier, in whole NT$. free_shipping_min: goods (after 行銷活動, before the coupon) from which the
-- tier gets free shipping on general goods (NULL = no tier free shipping). 白鑽 has no row: every member is at least 白鑽.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`member_tier_settings` (
  `tier` enum('blue','red') NOT NULL,
  `min_spend` int unsigned NOT NULL,
  `free_shipping_min` int unsigned DEFAULT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `updated_by` int DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`tier`),
  CONSTRAINT `chk_member_tier_settings_values` CHECK (((`min_spend` between 1 and 100000000)
    and ((`free_shipping_min` is null) or (`free_shipping_min` <= 10000000)) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Starting values only (後台 › 會員等級 changes them); kept if the file is applied again.
INSERT IGNORE INTO `cosmetic_v2`.`member_tier_settings`(tier,min_spend,free_shipping_min,updated_at)
VALUES ('blue',10000,NULL,UTC_TIMESTAMP(3)),('red',30000,NULL,UTC_TIMESTAMP(3));
GRANT SELECT, UPDATE ON `cosmetic_v2`.`member_tier_settings` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 會員目前的等級 ----------
-- tier_since: when the member last qualified (upgrade, renewal, or set by 後台); the 12 months of orders before it are
-- what the tier rests on (a refund of one of those orders re-checks it). tier_until: when the tier is reviewed again
-- (tier_since + 12 months); NULL for 白鑽.
ALTER TABLE `cosmetic_v2`.`users`
  ADD COLUMN `tier` enum('white','blue','red') NOT NULL DEFAULT 'white',
  ADD COLUMN `tier_since` datetime(3) NULL DEFAULT NULL,
  ADD COLUMN `tier_until` datetime(3) NULL DEFAULT NULL,
  ADD KEY `idx_users_tier_until` (`tier_until`);

-- ---------- 等級異動紀錄 ----------
-- One row per change: upgrade / renew (kept after the 12 months) / downgrade (review) / refund (a refund took the
-- qualifying spend below the tier) / manual (後台, with actor_user_id and a note). spend: the 12-month amount used.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`member_tier_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `from_tier` enum('white','blue','red') NOT NULL,
  `to_tier` enum('white','blue','red') NOT NULL,
  `reason` enum('upgrade','renew','downgrade','refund','manual') NOT NULL,
  `spend` int unsigned NOT NULL,
  `actor_user_id` int DEFAULT NULL,
  `note` varchar(100) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_member_tier_events_user` (`user_id`,`id`),
  CONSTRAINT `fk_member_tier_events_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT ON `cosmetic_v2`.`member_tier_events` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 等級專屬優惠券 ----------
-- audience of an 優惠代碼: blue = 藍鑽以上, red = 紅鑽 only (member coupons stay 'members': chk_coupons_kind).
-- auto_issue tier_blue / tier_red: the 升級禮 given when a member reaches that tier (source tier_upgrade).
-- Every existing enum value is kept; existing rows are unchanged.
ALTER TABLE `cosmetic_v2`.`coupons`
  MODIFY COLUMN `audience` enum('all','members','blue','red') NOT NULL DEFAULT 'members',
  MODIFY COLUMN `auto_issue` enum('none','birthday','first_order','referral_welcome','referral_reward','tier_blue','tier_red') NOT NULL DEFAULT 'none';
ALTER TABLE `cosmetic_v2`.`member_coupons`
  MODIFY COLUMN `source` enum('birthday','first_order','manual','referral_welcome','referral_reward','code','tier_upgrade') NOT NULL;

-- ---------- 等級專屬活動 ----------
-- audience blue / red on 滿額優惠, 滿額贈 and 加價購 (the site refuses them on other kinds; 點數贈點 stays 'members' by
-- chk_promotions_kind_values).
ALTER TABLE `cosmetic_v2`.`promotions`
  MODIFY COLUMN `audience` enum('all','members','blue','red') NOT NULL DEFAULT 'all';

-- ---------- 點數商城限定兌換 ----------
-- min_tier: the lowest tier that may redeem the item (white = every member).
ALTER TABLE `cosmetic_v2`.`points_redemption_items`
  ADD COLUMN `min_tier` enum('white','blue','red') NOT NULL DEFAULT 'white';
