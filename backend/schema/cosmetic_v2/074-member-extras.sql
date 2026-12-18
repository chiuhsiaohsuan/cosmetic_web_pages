-- cosmetic_v2 074 :: 收藏清單, 購物車遺留提醒, 評論照片 and 換貨申請. Applied after 073, as the same local DBA account.
-- member_favorites: the products (product_families) a member keeps in 我的收藏; one row per member and product,
-- newest first. A member keeps at most 200 (checked by the API). Removed with the member or the product.
-- Grants: site SELECT/INSERT/DELETE; mall none.
-- No change to existing tables, prices, stock, orders or points.
CREATE TABLE `cosmetic_v2`.`member_favorites` (
  `user_id` int NOT NULL,
  `family_id` bigint unsigned NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`user_id`,`family_id`),
  KEY `idx_member_favorites_recent` (`user_id`,`created_at`),
  KEY `fk_member_favorites_family` (`family_id`),
  CONSTRAINT `fk_member_favorites_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_member_favorites_family` FOREIGN KEY (`family_id`) REFERENCES `product_families` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`member_favorites` TO 'cosmetic_v2_app'@'127.0.0.1';

-- cart_reminders: 購物車遺留提醒. One row per member whose cart has goods: the cart's content signature, when that
-- content was first seen by the commerce worker, and when the one reminder for it was sent. A changed cart starts again;
-- an emptied cart (checked out or cleared) drops the row.
CREATE TABLE `cosmetic_v2`.`cart_reminders` (
  `user_id` int NOT NULL,
  `cart_signature` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `first_seen_at` datetime(3) NOT NULL,
  `sent_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`user_id`),
  KEY `idx_cart_reminders_due` (`sent_at`,`first_seen_at`),
  CONSTRAINT `fk_cart_reminders_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`cart_reminders` TO 'cosmetic_v2_app'@'127.0.0.1';

-- product_review_photos: 評論照片. Up to 3 pictures under a written review (checked by the API), stored outside the
-- public /uploads folder and served only once the review is approved (to its writer and 後台 at any time). Adding a
-- picture sends the review back to 待審核. Removed with the review.
CREATE TABLE `cosmetic_v2`.`product_review_photos` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `review_id` bigint unsigned NOT NULL,
  `stored_path` varchar(160) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_review_photos_path` (`stored_path`),
  KEY `idx_product_review_photos_review` (`review_id`,`id`),
  CONSTRAINT `fk_product_review_photos_review` FOREIGN KEY (`review_id`) REFERENCES `product_reviews` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`product_review_photos` TO 'cosmetic_v2_app'@'127.0.0.1';

-- exchange_requests: 換貨申請. A member asks to exchange pieces of a shipped general-goods order (破損、寄錯、想換規格):
-- the lines and pieces (items, checked by the API against the order), the reason and what they would like instead.
-- 後台 approves (the member sends the goods back as told), turns it down with a note, and marks it done when the
-- replacement is sent. No money moves here; a price difference is settled by 客服. One open request per order.
CREATE TABLE `cosmetic_v2`.`exchange_requests` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `items` json NOT NULL,
  `reason` varchar(100) NOT NULL,
  `wish` varchar(200) DEFAULT NULL,
  `status` enum('requested','approved','rejected','completed','withdrawn') NOT NULL DEFAULT 'requested',
  `admin_note` varchar(255) DEFAULT NULL,
  `decided_by` int DEFAULT NULL,
  `version` int unsigned NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `completed_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_exchange_requests_order` (`order_id`,`id`),
  KEY `idx_exchange_requests_queue` (`status`,`created_at`,`id`),
  KEY `fk_exchange_requests_user` (`user_id`),
  CONSTRAINT `fk_exchange_requests_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_exchange_requests_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_exchange_requests_values` CHECK ((json_type(`items`) = 'ARRAY') and (char_length(trim(`reason`)) between 1 and 100)
    and ((`wish` is null) or (char_length(trim(`wish`)) between 1 and 200)) and (`version` > 0)
    and ((`status` <> 'rejected') or (`admin_note` is not null))
    and ((`status` in ('requested','withdrawn')) or (`decided_at` is not null))
    and ((`status` = 'completed') = (`completed_at` is not null)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`exchange_requests` TO 'cosmetic_v2_app'@'127.0.0.1';
