-- cosmetic_v2 088 :: 療程後續關懷 (包堂剩餘堂數提醒, 療程回訪提醒), 問卷 (built by 後台: 療程體驗, 商品使用心得,
-- 滿意度調查, 活動回饋 ...), and the member's registration time for 會員資料分析. Applied after 087, as the same local
-- DBA account. The mall account gets nothing new.
-- Reminders and automatic survey invitations are made by the commerce worker (in-app; LINE for a reminder only if
-- COMMERCE_LINE_KINDS lists it, for a survey if the survey says so); each is sent once (commerce_notifications.event_key).
-- Existing orders and members keep their meaning.

-- ---------- 後續關懷設定 (後台 › 回訪提醒) ----------
-- One row (id 1). package_idle_days: a paid 包堂 with sessions left and nothing booked is reminded once this many days
-- after its last session (or payment); 0 = off.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`service_followup_settings` (
  `id` tinyint unsigned NOT NULL,
  `package_idle_days` smallint unsigned NOT NULL DEFAULT '60',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `updated_by` int DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_service_followup_settings` CHECK (((`id` = 1) and (`package_idle_days` <= 365) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Starting value only (後台 changes it); kept if the file is applied again.
INSERT IGNORE INTO `cosmetic_v2`.`service_followup_settings`(id,package_idle_days,updated_at) VALUES (1,60,UTC_TIMESTAMP(3));
GRANT SELECT, UPDATE ON `cosmetic_v2`.`service_followup_settings` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 療程回訪提醒 (per treatment) ----------
-- revisit_days: this many days after a treatment order's last session the member is reminded to book again, unless
-- they hold another unfinished order of the same treatment. NULL = no reminder (a treatment without a row: none).
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`service_revisit_settings` (
  `product_id` int NOT NULL,
  `revisit_days` smallint unsigned DEFAULT NULL,
  `updated_by` int DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`product_id`),
  CONSTRAINT `fk_service_revisit_product` FOREIGN KEY (`product_id`) REFERENCES `cosmetic_v2`.`products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_revisit_days` CHECK (((`revisit_days` is null) or (`revisit_days` between 7 and 365)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`service_revisit_settings` TO 'cosmetic_v2_app'@'127.0.0.1';

-- ---------- 問卷 (後台 › 問卷) ----------
-- status: draft (being written, nobody can answer), open, closed. audience: members (signed-in members only) or anyone
-- (the 公開連結 can be answered without an account, e.g. by guests at an event). public_code: the 公開連結
-- (/survey/<code>). trigger_kind: who is invited automatically, delay_hours after the event, for open_days:
-- none (公開連結 / 後台 sends it), service_session (each completed treatment session) or order_completed (a completed
-- goods order); trigger_scope products = only the products in survey_trigger_products. line_push: invitations are also
-- pushed to LINE (members who bound LINE). reward_coupon_id: a member who answers gets this 會員優惠券 (none = NULL).
-- one_per_member: on the 公開連結 a signed-in member answers once. seed_key: the built-in 療程體驗問卷 (made below).
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`surveys` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `seed_key` varchar(30) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `title` varchar(100) NOT NULL,
  `intro` varchar(1000) DEFAULT NULL,
  `thanks` varchar(300) DEFAULT NULL,
  `status` enum('draft','open','closed') NOT NULL DEFAULT 'draft',
  `audience` enum('members','anyone') NOT NULL DEFAULT 'members',
  `public_code` char(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `trigger_kind` enum('none','service_session','order_completed') NOT NULL DEFAULT 'none',
  `trigger_scope` enum('all','products') NOT NULL DEFAULT 'all',
  `delay_hours` smallint unsigned NOT NULL DEFAULT '3',
  `open_days` smallint unsigned NOT NULL DEFAULT '30',
  `line_push` tinyint(1) NOT NULL DEFAULT '0',
  `reward_coupon_id` int unsigned DEFAULT NULL,
  `one_per_member` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_by` int DEFAULT NULL,
  `updated_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_survey_public_code` (`public_code`),
  UNIQUE KEY `uq_survey_seed` (`seed_key`),
  KEY `idx_survey_trigger` (`status`,`trigger_kind`),
  KEY `fk_survey_reward_coupon` (`reward_coupon_id`),
  CONSTRAINT `fk_survey_reward_coupon` FOREIGN KEY (`reward_coupon_id`) REFERENCES `cosmetic_v2`.`coupons` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_survey_values` CHECK (((`delay_hours` <= 720) and (`open_days` between 1 and 180) and (`line_push` in (0,1))
    and (`one_per_member` in (0,1)) and (`version` > 0) and (`public_code` regexp '^[A-Za-z0-9]{12}$')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`surveys` TO 'cosmetic_v2_app'@'127.0.0.1';

-- The products a survey with trigger_scope 'products' is sent for (treatments for service_session, goods for
-- order_completed: an order with any of them).
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`survey_trigger_products` (
  `survey_id` int unsigned NOT NULL,
  `product_id` int NOT NULL,
  PRIMARY KEY (`survey_id`,`product_id`),
  KEY `fk_survey_trigger_product` (`product_id`),
  CONSTRAINT `fk_survey_trigger_survey` FOREIGN KEY (`survey_id`) REFERENCES `cosmetic_v2`.`surveys` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_survey_trigger_product` FOREIGN KEY (`product_id`) REFERENCES `cosmetic_v2`.`products` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`survey_trigger_products` TO 'cosmetic_v2_app'@'127.0.0.1';

-- The questions, in position order. type: section (分類標題, no answer), single (單選), multi (複選), dropdown (下拉選單),
-- text (單行文字; config.format plain / email / phone), textarea (多行文字), number (數字; config.min / max),
-- date (日期), rating (星級評分 1-5), nps (推薦分數 0-10). config (JSON): options [{id, label, hidden}] and allowOther for
-- the choice types, low / high labels for rating and nps. hidden: removed after answers came in (kept for 問卷結果).
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`survey_questions` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `survey_id` int unsigned NOT NULL,
  `position` smallint unsigned NOT NULL,
  `type` enum('section','single','multi','dropdown','text','textarea','number','date','rating','nps') NOT NULL,
  `title` varchar(200) NOT NULL,
  `help` varchar(500) DEFAULT NULL,
  `required` tinyint(1) NOT NULL DEFAULT '0',
  `config` json DEFAULT NULL,
  `hidden` tinyint(1) NOT NULL DEFAULT '0',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_survey_question_order` (`survey_id`,`position`),
  CONSTRAINT `fk_survey_question_survey` FOREIGN KEY (`survey_id`) REFERENCES `cosmetic_v2`.`surveys` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_survey_question_values` CHECK (((`required` in (0,1)) and (`hidden` in (0,1)) and ((`type` <> 'section') or (`required` = 0))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`survey_questions` TO 'cosmetic_v2_app'@'127.0.0.1';

-- One invitation per member and event (dedupe_key: session:<order>:<n>, order:<id> or member:<user>), made by the
-- worker or by 後台 › 發送問卷. token: the member's own link (/survey/i/<token>), answered without signing in (also
-- from LINE). order / session / product / resource: what it is about (療程: who gave the session). response_id: set
-- when answered.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`survey_invitations` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `survey_id` int unsigned NOT NULL,
  `token` char(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `user_id` int NOT NULL,
  `dedupe_key` varchar(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `source` enum('service_session','order_completed','manual') NOT NULL,
  `order_id` int DEFAULT NULL,
  `session_no` smallint unsigned DEFAULT NULL,
  `product_id` int DEFAULT NULL,
  `resource_id` bigint unsigned DEFAULT NULL,
  `event_at` datetime(3) DEFAULT NULL,
  `invited_at` datetime(3) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `response_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_survey_invitation_token` (`token`),
  UNIQUE KEY `uq_survey_invitation_event` (`survey_id`,`dedupe_key`),
  UNIQUE KEY `uq_survey_invitation_response` (`response_id`),
  KEY `idx_survey_invitation_member` (`user_id`,`id`),
  KEY `idx_survey_invitation_sent` (`survey_id`,`invited_at`),
  KEY `fk_survey_invitation_order` (`order_id`),
  KEY `fk_survey_invitation_product` (`product_id`),
  KEY `fk_survey_invitation_resource` (`resource_id`),
  CONSTRAINT `fk_survey_invitation_survey` FOREIGN KEY (`survey_id`) REFERENCES `cosmetic_v2`.`surveys` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_invitation_user` FOREIGN KEY (`user_id`) REFERENCES `cosmetic_v2`.`users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_invitation_order` FOREIGN KEY (`order_id`) REFERENCES `cosmetic_v2`.`orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_invitation_product` FOREIGN KEY (`product_id`) REFERENCES `cosmetic_v2`.`products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_invitation_resource` FOREIGN KEY (`resource_id`) REFERENCES `cosmetic_v2`.`service_schedule_resources` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_survey_invitation_values` CHECK (((`expires_at` > `invited_at`) and (`token` regexp '^[a-f0-9]{32}$')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`survey_invitations` TO 'cosmetic_v2_app'@'127.0.0.1';

-- One row per answered survey. via: invitation or link (公開連結). user_id: the member (NULL = not signed in).
-- member_once: user_id when the survey allows one answer per member on the link (UNIQUE keeps it so), else NULL.
-- product / resource: copied from the invitation for 問卷結果. answers (JSON): {"<question id>": value}. Not changed.
-- reward_member_coupon_id: the coupon given for it.
CREATE TABLE IF NOT EXISTS `cosmetic_v2`.`survey_responses` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `survey_id` int unsigned NOT NULL,
  `invitation_id` bigint unsigned DEFAULT NULL,
  `via` enum('invitation','link') NOT NULL,
  `user_id` int DEFAULT NULL,
  `member_once` int DEFAULT NULL,
  `product_id` int DEFAULT NULL,
  `resource_id` bigint unsigned DEFAULT NULL,
  `answers` json NOT NULL,
  `reward_member_coupon_id` bigint unsigned DEFAULT NULL,
  `submitted_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_survey_response_invitation` (`invitation_id`),
  UNIQUE KEY `uq_survey_response_member_once` (`survey_id`,`member_once`),
  KEY `idx_survey_response_time` (`survey_id`,`submitted_at`),
  KEY `fk_survey_response_user` (`user_id`),
  KEY `fk_survey_response_product` (`product_id`),
  KEY `fk_survey_response_resource` (`resource_id`),
  CONSTRAINT `fk_survey_response_survey` FOREIGN KEY (`survey_id`) REFERENCES `cosmetic_v2`.`surveys` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_response_invitation` FOREIGN KEY (`invitation_id`) REFERENCES `cosmetic_v2`.`survey_invitations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_response_user` FOREIGN KEY (`user_id`) REFERENCES `cosmetic_v2`.`users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_response_product` FOREIGN KEY (`product_id`) REFERENCES `cosmetic_v2`.`products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_survey_response_resource` FOREIGN KEY (`resource_id`) REFERENCES `cosmetic_v2`.`service_schedule_resources` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_survey_response_values` CHECK (((`via` = 'invitation') = (`invitation_id` is not null))
    and ((`member_once` is null) or (`member_once` = `user_id`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`survey_responses` TO 'cosmetic_v2_app'@'127.0.0.1';

-- 問卷獎勵: a coupon given for an answered survey.
ALTER TABLE `cosmetic_v2`.`member_coupons`
  MODIFY COLUMN `source` enum('birthday','first_order','first_treatment','manual','referral_welcome','referral_reward','code','tier_upgrade','survey') NOT NULL;

-- ---------- 內建問卷：療程體驗問卷 ----------
-- Open from the start: each completed treatment session invites the member 3 hours later, open for 30 days, in-app
-- only, no reward. 後台 can change all of it, or close it. Made once (kept, as changed, if the file is applied again).
INSERT IGNORE INTO `cosmetic_v2`.`surveys`(seed_key,title,intro,thanks,status,audience,public_code,trigger_kind,trigger_scope,delay_hours,open_days,line_push,one_per_member,created_at,updated_at)
VALUES ('service_experience','療程體驗問卷','感謝您這次的療程體驗！花 1 分鐘告訴我們您的感受，您的意見能幫助我們做得更好。',
  '感謝您的填寫，我們會參考您的意見持續改進。','open','members',
  SUBSTRING(MD5(RANDOM_BYTES(16)),1,12),'service_session','all',3,30,0,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3));
SET @seed_survey := (SELECT id FROM `cosmetic_v2`.`surveys` WHERE seed_key='service_experience');
INSERT INTO `cosmetic_v2`.`survey_questions`(survey_id,position,type,title,help,required,config,created_at,updated_at)
SELECT @seed_survey,q.position,q.type,q.title,NULL,q.required,CAST(q.config AS JSON),UTC_TIMESTAMP(3),UTC_TIMESTAMP(3) FROM (
  SELECT 1 AS position,'rating' AS type,'整體滿意度' AS title,1 AS required,'{"low":"非常不滿意","high":"非常滿意"}' AS config
  UNION ALL SELECT 2,'rating','服務人員的專業與態度',0,'{"low":"非常不滿意","high":"非常滿意"}'
  UNION ALL SELECT 3,'rating','環境的舒適與衛生',0,'{"low":"非常不滿意","high":"非常滿意"}'
  UNION ALL SELECT 4,'rating','預約與等候的流程',0,'{"low":"非常不滿意","high":"非常滿意"}'
  UNION ALL SELECT 5,'rating','療程結果符合您的期待',0,'{"low":"非常不符合","high":"非常符合"}'
  UNION ALL SELECT 6,'nps','您有多大意願把我們推薦給親友？',0,'{"low":"完全不願意","high":"非常願意"}'
  UNION ALL SELECT 7,'multi','您覺得哪些地方可以做得更好？',0,'{"options":[{"id":"o1","label":"等候時間"},{"id":"o2","label":"療程說明"},{"id":"o3","label":"環境舒適與衛生"},{"id":"o4","label":"價格"},{"id":"o5","label":"療程效果"},{"id":"o6","label":"服務態度"},{"id":"o7","label":"預約流程"}],"allowOther":true}'
  UNION ALL SELECT 8,'textarea','其他意見或建議',0,NULL
) q WHERE @seed_survey IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `cosmetic_v2`.`survey_questions` x WHERE x.survey_id=@seed_survey);

-- ---------- 註冊時間 (會員資料分析) ----------
-- users.registered_at: when the member registered (UTC), set by the site from now on. Members who registered after 083
-- get the time they accepted the 會員條款; older members stay NULL (分析 shows them as 「088 之前註冊」).
ALTER TABLE `cosmetic_v2`.`users`
  ADD COLUMN `registered_at` datetime(3) NULL DEFAULT NULL;
UPDATE `cosmetic_v2`.`users` SET `registered_at` = `terms_accepted_at`
WHERE `registered_at` IS NULL AND `terms_accepted_at` IS NOT NULL AND `role` = 'member';
