-- cosmetic_v2 054 :: 行銷活動 (promotions), maintained in 後台 › 行銷活動. Applied after 053, as the same local DBA account.
-- Four kinds:
--   percent_off   全館 / 事業部 / 分類 / 指定商品 打折 (percent_off_bps: 1500 = 15% off = 85 折)
--   sale_price    指定商品特價 (one price per product option in promotion_sku_prices)
--   threshold     滿額優惠: order goods >= min_amount → discount_amount off and/or free shipping
--   bonus_points  點數贈點: order goods >= min_amount → bonus_points extra, or points x points_multiplier
-- NULL makes a CHECK pass in MySQL, so required kind values are tested through coalesce(…, 0).
-- audience: 'all' (members and guest buyers) or 'members' (會員限定). Bonus points are members only (guests earn none).
-- Times are UTC. Rows are never deleted (switch off with is_enabled) so orders can name the promotion they used.
-- Orders snapshot what they used at checkout (in the order item snapshot); later edits never change past orders.
-- General (shipped) products only: treatments and the points mall are not part of any promotion.
CREATE TABLE `cosmetic_v2`.`promotions` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(60) NOT NULL,
  `kind` enum('percent_off','sale_price','threshold','bonus_points') NOT NULL,
  `scope` enum('all','targets') NOT NULL DEFAULT 'all',
  `audience` enum('all','members') NOT NULL DEFAULT 'all',
  `percent_off_bps` smallint unsigned DEFAULT NULL,
  `min_amount` int unsigned DEFAULT NULL,
  `discount_amount` int unsigned DEFAULT NULL,
  `free_shipping` tinyint(1) NOT NULL DEFAULT '0',
  `bonus_points` int unsigned DEFAULT NULL,
  `points_multiplier` tinyint unsigned DEFAULT NULL,
  `badge_text` varchar(20) DEFAULT NULL,
  `banner_text` varchar(80) DEFAULT NULL,
  `side_title` varchar(30) DEFAULT NULL,
  `side_text` varchar(60) DEFAULT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `is_enabled` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_promotions_window` (`is_enabled`,`starts_at`,`ends_at`),
  CONSTRAINT `chk_promotions_name` CHECK ((char_length(trim(`name`)) between 1 and 60)),
  CONSTRAINT `chk_promotions_kind_values` CHECK (((`kind` <> 'percent_off') or (coalesce(`percent_off_bps`,0) between 100 and 9500))
    and ((`kind` <> 'threshold') or ((coalesce(`min_amount`,0) between 1 and 10000000) and ((coalesce(`discount_amount`,0) between 1 and 1000000) or (`free_shipping` = 1))
      and ((`discount_amount` is null) or (`discount_amount` < `min_amount`))))
    and ((`kind` <> 'bonus_points') or ((coalesce(`min_amount`,0) <= 10000000) and (((coalesce(`bonus_points`,0) between 1 and 100000) and (`points_multiplier` is null))
      or ((coalesce(`points_multiplier`,0) between 2 and 10) and (`bonus_points` is null)))))
    and ((`kind` in ('percent_off','sale_price')) or (`scope` = 'all'))
    and ((`kind` <> 'bonus_points') or (`audience` = 'members'))),
  CONSTRAINT `chk_promotions_values` CHECK (((`ends_at` > `starts_at`) and (`free_shipping` in (0,1)) and (`is_enabled` in (0,1))
    and (`version` > 0) and (`updated_at` >= `created_at`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What a percent_off promotion with scope 'targets' covers: whole 事業部, 分類 or single products (families).
-- target_id is the id of the division / category / family; it is checked by the application, so no FK.
CREATE TABLE `cosmetic_v2`.`promotion_targets` (
  `promotion_id` int unsigned NOT NULL,
  `target_type` enum('division','category','family') NOT NULL,
  `target_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`promotion_id`,`target_type`,`target_id`),
  KEY `idx_promotion_targets_target` (`target_type`,`target_id`),
  CONSTRAINT `fk_promotion_targets_promotion` FOREIGN KEY (`promotion_id`) REFERENCES `promotions` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- sale_price: the special price of each product option (products.id = one 規格).
CREATE TABLE `cosmetic_v2`.`promotion_sku_prices` (
  `promotion_id` int unsigned NOT NULL,
  `sku_id` int NOT NULL,
  `price` int unsigned NOT NULL,
  PRIMARY KEY (`promotion_id`,`sku_id`),
  KEY `idx_promotion_sku_prices_sku` (`sku_id`),
  CONSTRAINT `fk_promotion_sku_prices_promotion` FOREIGN KEY (`promotion_id`) REFERENCES `promotions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_promotion_sku_prices_sku` FOREIGN KEY (`sku_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_promotion_sku_prices_price` CHECK ((`price` between 1 and 1000000))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Site account: admin maintenance and checkout reads. Promotions are switched off, never deleted; an edit replaces
-- the target / price lists, so those two allow DELETE. The mall account does not use promotions.
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`promotions` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`promotion_targets` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`promotion_sku_prices` TO 'cosmetic_v2_app'@'127.0.0.1';
