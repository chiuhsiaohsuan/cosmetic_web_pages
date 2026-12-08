-- cosmetic_v2 060 :: 商品排序 — 置頂商品. Applied after 059, as the same local DBA account.
-- The storefront's 預設排序 lists the pinned products first, in the admin's order (sort_order), then every other product
-- newest first, as before. The admin saves the whole list at once (rows are replaced), so the site account needs no
-- UPDATE. Display only: no price, stock or order data changes here.
CREATE TABLE `cosmetic_v2`.`product_family_pins` (
  `family_id` bigint unsigned NOT NULL,
  `sort_order` smallint unsigned NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`family_id`),
  KEY `idx_product_family_pins_order` (`sort_order`,`family_id`),
  CONSTRAINT `fk_product_family_pins_family` FOREIGN KEY (`family_id`) REFERENCES `product_families` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`product_family_pins` TO 'cosmetic_v2_app'@'127.0.0.1';
