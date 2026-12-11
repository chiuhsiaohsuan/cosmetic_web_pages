-- cosmetic_v2 064 :: 活動標籤與刪除 for 行銷活動 and 優惠券. Applied after 063, as the same local DBA account.
-- campaign_tag: an optional short label the admin gives a promotion or coupon (e.g. 開幕慶, 聖誕優惠) to group and
--   filter them in 後台. It is never shown to buyers and has no effect on pricing.
-- deleted_at: 後台 may delete a promotion or coupon only once it is switched off. The row is kept (orders, given
--   coupons and redemptions still point at it) and only hidden from 後台 lists; a deleted row can never be switched
--   on again (CHECK below). A deleted 優惠代碼 keeps its code, so the same code cannot be reused.
-- No grant change: the site account already has UPDATE on both tables. No price, stock, order or points data changes.
ALTER TABLE `cosmetic_v2`.`promotions`
  ADD COLUMN `campaign_tag` varchar(20) DEFAULT NULL AFTER `name`,
  ADD COLUMN `deleted_at` datetime(3) DEFAULT NULL AFTER `is_enabled`,
  ADD CONSTRAINT `chk_promotions_deleted_off` CHECK (((`deleted_at` is null) or (`is_enabled` = 0)));

ALTER TABLE `cosmetic_v2`.`coupons`
  ADD COLUMN `campaign_tag` varchar(20) DEFAULT NULL AFTER `name`,
  ADD COLUMN `deleted_at` datetime(3) DEFAULT NULL AFTER `is_enabled`,
  ADD CONSTRAINT `chk_coupons_deleted_off` CHECK (((`deleted_at` is null) or (`is_enabled` = 0)));
