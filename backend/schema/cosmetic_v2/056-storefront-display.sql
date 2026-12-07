-- cosmetic_v2 056 :: 前台展示 (後台 › 前台展示). Applied after 055, as the same local DBA account.
-- 商品標籤: admin-defined tags (開幕首選, 聖誕送禮 …). A product (family) may carry several tags; at most one of them is
-- shown on its card (product_family_display_tags), or none. Tags flagged show_in_nav are listed in the storefront's
-- 快速選購 catalog and link to a filtered product list. Tags are switched off, never deleted.
-- storefront_blocks: 公告列 lines, 側邊小卡片 and 快速選購 custom links, each with an optional time window. These are
-- plain display content (not promotions) and may be deleted.
-- Nothing here changes prices, stock or orders.
CREATE TABLE `cosmetic_v2`.`product_tags` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(20) NOT NULL,
  `tone` enum('green','gold','neutral') NOT NULL DEFAULT 'green',
  `sort_order` smallint unsigned NOT NULL DEFAULT '0',
  `show_in_nav` tinyint(1) NOT NULL DEFAULT '1',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_tags_name` (`name`),
  KEY `idx_product_tags_listing` (`is_active`,`sort_order`,`id`),
  CONSTRAINT `chk_product_tags_name` CHECK ((char_length(trim(`name`)) between 1 and 20)),
  CONSTRAINT `chk_product_tags_values` CHECK (((`sort_order` <= 9999) and (`show_in_nav` in (0,1)) and (`is_active` in (0,1))
    and (`version` > 0) and (`updated_at` >= `created_at`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cosmetic_v2`.`product_tag_items` (
  `tag_id` int unsigned NOT NULL,
  `family_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`tag_id`,`family_id`),
  KEY `idx_product_tag_items_family` (`family_id`,`tag_id`),
  CONSTRAINT `fk_product_tag_items_tag` FOREIGN KEY (`tag_id`) REFERENCES `product_tags` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_product_tag_items_family` FOREIGN KEY (`family_id`) REFERENCES `product_families` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The tag shown on a product card must be one of that product's tags (composite FK).
CREATE TABLE `cosmetic_v2`.`product_family_display_tags` (
  `family_id` bigint unsigned NOT NULL,
  `tag_id` int unsigned NOT NULL,
  PRIMARY KEY (`family_id`),
  CONSTRAINT `fk_product_display_tag_item` FOREIGN KEY (`tag_id`,`family_id`) REFERENCES `product_tag_items` (`tag_id`,`family_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cosmetic_v2`.`storefront_blocks` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `placement` enum('banner','side_card','quick_link') NOT NULL,
  `kicker` varchar(12) DEFAULT NULL,
  `title` varchar(40) NOT NULL,
  `body` varchar(80) DEFAULT NULL,
  `link_url` varchar(255) DEFAULT NULL,
  `link_label` varchar(20) DEFAULT NULL,
  `sort_order` smallint unsigned NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `starts_at` datetime(3) DEFAULT NULL,
  `ends_at` datetime(3) DEFAULT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_storefront_blocks_listing` (`placement`,`is_active`,`sort_order`,`id`),
  CONSTRAINT `chk_storefront_blocks_text` CHECK (((char_length(trim(`title`)) between 1 and 40)
    and ((`placement` <> 'quick_link') or (`link_url` is not null))
    and ((`link_url` is null) or regexp_like(`link_url`,_utf8mb4'^(/[^/]|https://)','c')))),
  CONSTRAINT `chk_storefront_blocks_values` CHECK (((`sort_order` <= 9999) and (`is_active` in (0,1)) and (`version` > 0)
    and (`updated_at` >= `created_at`) and ((`starts_at` is null) or (`ends_at` is null) or (`ends_at` > `starts_at`))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Site account: admin maintenance and storefront reads. Tags are switched off (no DELETE); a product's tag list and
-- shown tag are replaced on save; display blocks may be deleted. The mall account does not use these.
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`product_tags` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`product_tag_items` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`product_family_display_tags` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`storefront_blocks` TO 'cosmetic_v2_app'@'127.0.0.1';
