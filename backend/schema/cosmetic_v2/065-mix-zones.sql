-- cosmetic_v2 065 :: 分區搭配 for 搭配優惠 (mix_match), and 搭配優惠 in the 選購指南. Applied after 064, as the same local DBA account.
-- A 搭配優惠 may be split into 2-3 區 (e.g. A 區 1 件 + B 區 1 件): each 區 has its own range (事業部 / 分類 / 商品 / 商品標籤)
-- and quantity, and a set needs that quantity from every 區. A product in more than one 區 fills whichever gives the buyer
-- the most sets; an item unit still counts for one 區 of one set only. The reward is unchanged (% off, NT$ off or a set
-- price per set). promotion_zones lists the 區 of a zoned 搭配優惠 (none = not zoned, as before); promotion_zone_targets
-- holds each 區's range. The application keeps promotion_targets = every 區's range together and min_quantity = the
-- sum of the 區 quantities, so code that reads only 058 still sees a valid (wider) 搭配優惠.
-- Grants: site SELECT/INSERT/DELETE on both (an edit replaces the lists, like promotion_targets); mall none.
-- storefront_catalog_sections.source gains 'mixes' (end of file). No price, stock, order or points data changes.
CREATE TABLE `cosmetic_v2`.`promotion_zones` (
  `promotion_id` int unsigned NOT NULL,
  `zone` tinyint unsigned NOT NULL,
  `quantity` tinyint unsigned NOT NULL,
  PRIMARY KEY (`promotion_id`,`zone`),
  CONSTRAINT `fk_promotion_zones_promotion` FOREIGN KEY (`promotion_id`) REFERENCES `promotions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_promotion_zones_values` CHECK (((`zone` between 1 and 3) and (`quantity` between 1 and 20)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cosmetic_v2`.`promotion_zone_targets` (
  `promotion_id` int unsigned NOT NULL,
  `zone` tinyint unsigned NOT NULL,
  `target_type` enum('division','category','family','tag') NOT NULL,
  `target_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`promotion_id`,`zone`,`target_type`,`target_id`),
  KEY `idx_promotion_zone_targets_target` (`target_type`,`target_id`),
  CONSTRAINT `fk_promotion_zone_targets_zone` FOREIGN KEY (`promotion_id`,`zone`) REFERENCES `promotion_zones` (`promotion_id`,`zone`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`promotion_zones` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`promotion_zone_targets` TO 'cosmetic_v2_app'@'127.0.0.1';

-- 選購指南 (059) may hold a section of the running 搭配優惠 (source 'mixes'): each one links to its 選購頁, under a title
-- the admin chooses (e.g. 活動專區). The 優惠組合 page lists 組合價 only. Display only; no CHECK or grant change
-- (the existing CHECK ties division_id to source 'division' only).
ALTER TABLE `cosmetic_v2`.`storefront_catalog_sections`
  MODIFY COLUMN `source` enum('tags','division','links','mixes') NOT NULL;
