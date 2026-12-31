-- cosmetic_v2 094 :: 點數活動 (獎勵點數). Applied after 093, as the same local DBA account.
-- 後台 › 行銷 › 點數活動 manages points given away the way 優惠券 manages coupons. Each campaign has a name, an optional
-- 活動標籤, how it is given and how many points, a period, and can be switched off or deleted (when off):
--   none              手動發放: 後台 gives it to members by e-mail or 會員等級, once per member per campaign.
--   event             活動獎勵: picked by a 問卷 (and later other activities); each answer from a member gets the points.
--   referral_reward   推薦好友・推薦人: when a referred new member's first order is completed.
--   referral_welcome  推薦好友・新會員: the new member, at the same moment.
-- Only one enabled referral campaign of each kind may overlap in time (the service checks it, as for automatic coupons).
-- A grant is an ordinary points lot (points_lots.source_type 'admin_grant', source_ref reward:<grant_key>) with an
-- 'adjust' ledger row (reason reward:<source>): usable at once and valid for 12 months. No change to the points tables.
-- point_campaign_grants: one row per grant (who, how many points, from what), the campaign's 發放紀錄.
-- surveys.reward_point_campaign_id: the 活動獎勵 a member gets for answering (NULL = none); it may be given with the
--   survey's coupon. survey_responses.reward_points: the points given for that answer (NULL = none).
-- Grants: the site account gets SELECT, INSERT, UPDATE on point_campaigns and SELECT, INSERT on point_campaign_grants;
-- it already has SELECT, INSERT, UPDATE on surveys and survey_responses. The mall account gets nothing.
-- Before 094 nothing gives points this way: the 點數活動 page says the database is old and surveys offer coupons only.

CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`point_campaigns` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(60) NOT NULL,
  `campaign_tag` varchar(20) DEFAULT NULL,
  `auto_issue` enum('none','event','referral_reward','referral_welcome') NOT NULL,
  `points` int unsigned NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `is_enabled` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `deleted_at` datetime(3) DEFAULT NULL,
  `created_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_point_campaigns_auto` (`auto_issue`,`is_enabled`),
  CONSTRAINT `chk_point_campaigns` CHECK (((char_length(trim(`name`)) between 1 and 60) and (`points` between 1 and 100000)
    and (`ends_at` > `starts_at`) and (`is_enabled` in (0,1)) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`point_campaign_grants` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `campaign_id` int unsigned NOT NULL,
  `user_id` int NOT NULL,
  `grant_key` varchar(56) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `source` enum('manual','survey','referral_reward','referral_welcome') NOT NULL,
  `points` int unsigned NOT NULL,
  `granted_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_point_campaign_grants_key` (`grant_key`),
  KEY `idx_point_campaign_grants_campaign` (`campaign_id`,`id`),
  KEY `idx_point_campaign_grants_user` (`user_id`),
  CONSTRAINT `fk_point_campaign_grants_campaign` FOREIGN KEY (`campaign_id`) REFERENCES `cosmetic_v2`.`point_campaigns` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_point_campaign_grants_user` FOREIGN KEY (`user_id`) REFERENCES `cosmetic_v2`.`users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_point_campaign_grants` CHECK ((`points` between 1 and 100000))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE `cosmetic_v2`.`surveys`
  ADD COLUMN `reward_point_campaign_id` int unsigned NULL DEFAULT NULL AFTER `reward_coupon_id`,
  ADD CONSTRAINT `fk_survey_reward_point_campaign` FOREIGN KEY (`reward_point_campaign_id`) REFERENCES `cosmetic_v2`.`point_campaigns` (`id`) ON DELETE RESTRICT;

ALTER TABLE `cosmetic_v2`.`survey_responses`
  ADD COLUMN `reward_points` int unsigned NULL DEFAULT NULL AFTER `reward_member_coupon_id`;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`point_campaigns` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT ON `cosmetic_v2`.`point_campaign_grants` TO 'cosmetic_v2_app'@'127.0.0.1';
