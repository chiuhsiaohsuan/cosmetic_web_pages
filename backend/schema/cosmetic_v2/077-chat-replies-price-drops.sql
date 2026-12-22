-- cosmetic_v2 077 :: 線上客服快速回覆範本, 收藏商品降價通知. Applied after 076, as the same local DBA account.
-- Grants are listed at the end; the mall account gets nothing. Existing rows are kept.

-- chat_quick_replies: texts 後台 inserts into a chat reply with one click (運費, 出貨時間, 退換貨 ...). At most 50, checked
-- by the API; sort_order orders the picker.
CREATE TABLE `cosmetic_v2`.`chat_quick_replies` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `title` varchar(30) NOT NULL,
  `body` text NOT NULL,
  `sort_order` smallint unsigned NOT NULL DEFAULT '0',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_chat_quick_replies_sort` (`sort_order`,`id`),
  CONSTRAINT `chk_chat_quick_replies_text` CHECK (((char_length(trim(`title`)) between 1 and 30) and (char_length(trim(`body`)) between 1 and 1000)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- member_favorites: the lowest price the member could buy the product at when the commerce worker last looked
-- (會員價 or a running 打折 / 特價, in cents; NULL until the first look), and when the member was last told it dropped.
-- A drop below price_seen_cents is told in-app, at most once in 7 days per product.
ALTER TABLE `cosmetic_v2`.`member_favorites`
  ADD COLUMN `price_seen_cents` bigint unsigned DEFAULT NULL AFTER `created_at`,
  ADD COLUMN `price_notified_at` datetime(3) DEFAULT NULL AFTER `price_seen_cents`;

GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`chat_quick_replies` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT UPDATE ON `cosmetic_v2`.`member_favorites` TO 'cosmetic_v2_app'@'127.0.0.1';
