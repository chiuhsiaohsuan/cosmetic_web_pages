-- cosmetic_v2 087 :: 包堂加贈, 優惠券適用對象 (商品 / 療程 / 商品與療程) and 療程首次體驗券. Applied after 086, as the same local DBA account.
-- 包堂加贈: a 包堂方案 may add free sessions (bonus_sessions, 0-20) and a gift (gift_note, e.g. 「玫瑰保濕組」).
-- An order keeps what it was sold with: service_entitlements.sessions_total counts the bonus sessions too, and
-- bonus_sessions / gift_note are copied from the plan. A refund values the sessions at the plan's paid sessions only
-- (bonus sessions are free and not refunded); 後台 records when the gift was handed over (gift_given_at / gift_given_by).
-- 適用對象: coupons.scope says what a coupon is for: goods (商品, as before), treatment (療程：單堂與包堂) or
-- all (商品與療程). Existing coupons stay goods.
-- 療程首次體驗券: like 首購券, a member coupon given automatically (auto_issue / source first_treatment) to members who
-- never bought a treatment, for their first treatment (單堂).
-- Grants: unchanged (the site account already has SELECT, INSERT, UPDATE on service_packages, UPDATE on
-- service_entitlements and its coupon grants on coupons).
ALTER TABLE `cosmetic_v2`.`service_packages`
  ADD COLUMN `bonus_sessions` smallint unsigned NOT NULL DEFAULT 0,
  ADD COLUMN `gift_note` varchar(100) NULL DEFAULT NULL,
  ADD CONSTRAINT `chk_service_package_bonus` CHECK (`bonus_sessions` <= 20);

ALTER TABLE `cosmetic_v2`.`service_entitlements`
  ADD COLUMN `bonus_sessions` smallint unsigned NOT NULL DEFAULT 0,
  ADD COLUMN `gift_note` varchar(100) NULL DEFAULT NULL,
  ADD COLUMN `gift_given_at` datetime(3) NULL DEFAULT NULL,
  ADD COLUMN `gift_given_by` int NULL DEFAULT NULL;

ALTER TABLE `cosmetic_v2`.`coupons`
  ADD COLUMN `scope` enum('goods','treatment','all') NOT NULL DEFAULT 'goods',
  MODIFY COLUMN `auto_issue` enum('none','birthday','first_order','first_treatment','referral_welcome','referral_reward','tier_blue','tier_red') NOT NULL DEFAULT 'none';

ALTER TABLE `cosmetic_v2`.`member_coupons`
  MODIFY COLUMN `source` enum('birthday','first_order','first_treatment','manual','referral_welcome','referral_reward','code','tier_upgrade') NOT NULL;
