-- cosmetic_v2 095 :: 評論送點數. Applied after 094, as the same local DBA account.
-- Two more ways of giving for 點數活動 (point_campaigns.auto_issue, and the source of each grant):
--   review_rating   商品評論・評分: when a member sends a product's stars (any number of stars gives the same points).
--   review_text     商品評論・心得 / 照片: when 後台 approves that review's text or pictures, on top of the stars' points.
-- Each gives at most once per review (one review per product per order). Only one enabled campaign of each kind may
-- overlap in time (the service checks it, as for 推薦好友).
-- product_reviews.text_submitted_at: when the member sent the text or picture now being checked, so a review sent in the
-- campaign's period still gets its points if 後台 approves it later. NULL = sent before 095 (or stars only): no points.
-- Values are added at the end of the lists, so existing rows are unchanged. No new tables and no new grants.

ALTER TABLE `cosmetic_v2`.`point_campaigns`
  MODIFY COLUMN `auto_issue` enum('none','event','referral_reward','referral_welcome','review_rating','review_text') NOT NULL;

ALTER TABLE `cosmetic_v2`.`point_campaign_grants`
  MODIFY COLUMN `source` enum('manual','survey','referral_reward','referral_welcome','review_rating','review_text') NOT NULL;

ALTER TABLE `cosmetic_v2`.`product_reviews`
  ADD COLUMN `text_submitted_at` datetime(3) NULL DEFAULT NULL;
