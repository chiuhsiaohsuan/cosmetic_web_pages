-- cosmetic_v2 062 :: 商品評論. Applied after 061, as the same local DBA account.
-- A member who bought a general product (an order that has shipped and was not cancelled) may review it once per
-- product per order: 1-5 stars, and optionally 10-500 characters of 使用心得, shown under a nickname or as 匿名
-- (display_name NULL). Shown as 「已購買」.
-- Stars count toward the product's average as soon as they are sent, in every status: checking never changes a
-- product's score. Only the text is checked before it is shown (化粧品衛生安全管理法: what the site shows may count as its
-- advertising): pending → approved (shown) or rejected; an approved text can be hidden and shown again. A text is
-- rejected or hidden only for one of the published reasons (reason_code; 評論刊登規範), never for a low score or a
-- negative opinion; reason_note may add a sentence for the member. A review with stars only has nothing to check and is
-- approved when sent (reviewed_by NULL). The member may change the review at any time; changed text is checked again.
-- The company may answer a review (reply). Treatments and the points mall are not reviewed; no points are given for a
-- review. Rows are never deleted.
CREATE TABLE `cosmetic_v2`.`product_reviews` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `family_id` bigint unsigned NOT NULL,
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `rating` tinyint unsigned NOT NULL,
  `body` varchar(500) DEFAULT NULL,
  `display_name` varchar(20) DEFAULT NULL,
  `status` enum('pending','approved','rejected','hidden') NOT NULL DEFAULT 'pending',
  `reason_code` enum('medical','personal_data','advertising','abusive','off_topic') DEFAULT NULL,
  `reason_note` varchar(200) DEFAULT NULL,
  `reply` varchar(500) DEFAULT NULL,
  `replied_at` datetime(3) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `reviewed_by` int DEFAULT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_reviews_order_family` (`order_id`,`family_id`),
  KEY `idx_product_reviews_public` (`family_id`,`status`,`created_at`,`id`),
  KEY `idx_product_reviews_queue` (`status`,`created_at`,`id`),
  KEY `idx_product_reviews_member` (`user_id`,`id`),
  CONSTRAINT `fk_product_reviews_family` FOREIGN KEY (`family_id`) REFERENCES `product_families` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_product_reviews_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_product_reviews_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_product_reviews_values` CHECK (((`rating` between 1 and 5) and ((`body` is null) or (char_length(trim(`body`)) between 10 and 500))
    and ((`display_name` is null) or (char_length(trim(`display_name`)) between 1 and 20))
    and ((`reply` is null) or (char_length(trim(`reply`)) between 1 and 500)) and ((`reply` is null) = (`replied_at` is null))
    and (`version` > 0) and (`updated_at` >= `created_at`))),
  CONSTRAINT `chk_product_reviews_status` CHECK (((`status` in ('rejected','hidden')) = (`reason_code` is not null))
    and ((`reason_note` is null) or ((`reason_code` is not null) and (char_length(trim(`reason_note`)) between 1 and 200)))
    and ((`body` is not null) or (`status` = 'approved'))
    and ((`status` = 'pending') or (`reviewed_at` is not null)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`product_reviews` TO 'cosmetic_v2_app'@'127.0.0.1';
