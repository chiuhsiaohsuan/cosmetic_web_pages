-- cosmetic_v2 059 :: 前台展示 II and 搭配優惠 by 商品標籤. Applied after 058, as the same local DBA account.
-- 1. 搭配優惠 may cover the products carrying a 商品標籤: promotion_targets.target_type gains 'tag' (target_id =
--    product_tags.id; like the other target types it has no FK and is checked by the application).
-- 2. 側邊小卡片 may show one built-in icon (icon, a name the storefront knows) or one uploaded picture (image_path,
--    served from /uploads/storefront/), never both.
-- 3. 選購指南 may be set by hand. storefront_catalog_sections lists its sections in order: the 精選 商品標籤 (tags),
--    the 分類 of one 事業部 (division) or hand-made links (links), each shown open or folded at first. While no section
--    exists the guide is built automatically, as before. A 快速選購 link belongs to a links section (section_id) or,
--    without one, to the closing 「更多」 section.
-- Display only, except item 1 (which products a 搭配優惠 covers). No price, stock or order data changes here.
ALTER TABLE `cosmetic_v2`.`promotion_targets`
  MODIFY COLUMN `target_type` enum('division','category','family','tag') NOT NULL;

CREATE TABLE `cosmetic_v2`.`storefront_catalog_sections` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `title` varchar(20) NOT NULL,
  `source` enum('tags','division','links') NOT NULL,
  `division_id` bigint unsigned DEFAULT NULL,
  `sort_order` smallint unsigned NOT NULL DEFAULT '0',
  `start_open` tinyint(1) NOT NULL DEFAULT '1',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_storefront_catalog_sections_listing` (`is_active`,`sort_order`,`id`),
  KEY `idx_storefront_catalog_sections_division` (`division_id`),
  CONSTRAINT `fk_storefront_catalog_sections_division` FOREIGN KEY (`division_id`) REFERENCES `business_divisions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_storefront_catalog_sections_values` CHECK (((char_length(trim(`title`)) between 1 and 20) and (`sort_order` <= 9999)
    and (`start_open` in (0,1)) and (`is_active` in (0,1)) and (`version` > 0) and (`updated_at` >= `created_at`)
    and ((`source` = 'division') = (`division_id` is not null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE `cosmetic_v2`.`storefront_blocks`
  ADD COLUMN `icon` varchar(20) DEFAULT NULL AFTER `link_label`,
  ADD COLUMN `image_path` varchar(80) DEFAULT NULL AFTER `icon`,
  ADD COLUMN `section_id` int unsigned DEFAULT NULL AFTER `image_path`,
  ADD KEY `idx_storefront_blocks_section` (`section_id`),
  ADD CONSTRAINT `fk_storefront_blocks_section` FOREIGN KEY (`section_id`) REFERENCES `storefront_catalog_sections` (`id`) ON DELETE RESTRICT,
  ADD CONSTRAINT `chk_storefront_blocks_media` CHECK ((((`icon` is null) or regexp_like(`icon`,_utf8mb4'^[a-z][a-z-]{0,19}$','c'))
    and ((`image_path` is null) or regexp_like(`image_path`,_utf8mb4'^storefront/[0-9a-f-]{36}[.](png|jpg|webp)$','c'))
    and ((`icon` is null) or (`image_path` is null))
    and ((`placement` = 'side_card') or ((`icon` is null) and (`image_path` is null)))
    and ((`section_id` is null) or (`placement` = 'quick_link'))));

-- Site account: the guide's sections are admin content and may be deleted (the application first moves their links to 「更多」).
GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`storefront_catalog_sections` TO 'cosmetic_v2_app'@'127.0.0.1';
