-- cosmetic_v2 058 :: 行銷活動 phase 5 — 優惠組合 (combo promotions). Applied after 057, as the same local DBA account.
-- Two new kinds of promotion, both applied at checkout to general (shipped) goods only:
--   mix_match  搭配優惠: buy min_quantity items from the promotion's range (whole site, 事業部, 分類 or 指定商品) and get,
--              per set, either percent_off_bps off those items, discount_amount off, or the set for set_price.
--   bundle     組合價: a fixed set of product options (promotion_bundle_items: option x quantity) for set_price.
-- The buyer still buys single items: every order line keeps its own option, stock and refund. The combo discount is
-- spread over the lines it used (goods_paid_snapshot), like 滿額優惠, so a refund returns what a line really cost.
-- Items priced by 打折 / 特價 do not count (promotions never stack on the same item). Treatments and the points mall are
-- never part of a promotion.
-- 054's chk_promotions_kind_values is replaced (same name, so the CHECK count only grows by the new table's CHECK).
-- Every rule for the four existing kinds is unchanged, word for word; the new rules are appended.
ALTER TABLE `cosmetic_v2`.`promotions`
  MODIFY COLUMN `kind` enum('percent_off','sale_price','threshold','bonus_points','mix_match','bundle') NOT NULL,
  ADD COLUMN `min_quantity` tinyint unsigned DEFAULT NULL AFTER `min_amount`,
  ADD COLUMN `set_price` int unsigned DEFAULT NULL AFTER `discount_amount`,
  DROP CHECK `chk_promotions_kind_values`;

ALTER TABLE `cosmetic_v2`.`promotions`
  ADD CONSTRAINT `chk_promotions_kind_values` CHECK (((`kind` <> 'percent_off') or (coalesce(`percent_off_bps`,0) between 100 and 9500))
    and ((`kind` <> 'threshold') or ((coalesce(`min_amount`,0) between 1 and 10000000) and ((coalesce(`discount_amount`,0) between 1 and 1000000) or (`free_shipping` = 1))
      and ((`discount_amount` is null) or (`discount_amount` < `min_amount`))))
    and ((`kind` <> 'bonus_points') or ((coalesce(`min_amount`,0) <= 10000000) and (((coalesce(`bonus_points`,0) between 1 and 100000) and (`points_multiplier` is null))
      or ((coalesce(`points_multiplier`,0) between 2 and 10) and (`bonus_points` is null)))))
    and ((`kind` in ('percent_off','sale_price','mix_match')) or (`scope` = 'all'))
    and ((`kind` <> 'bonus_points') or (`audience` = 'members'))
    and ((`kind` <> 'mix_match') or ((coalesce(`min_quantity`,0) between 2 and 20)
      and (((coalesce(`percent_off_bps`,0) between 100 and 9500) and (`discount_amount` is null) and (`set_price` is null))
        or ((coalesce(`discount_amount`,0) between 1 and 1000000) and (`percent_off_bps` is null) and (`set_price` is null))
        or ((coalesce(`set_price`,0) between 1 and 10000000) and (`percent_off_bps` is null) and (`discount_amount` is null)))))
    and ((`kind` <> 'bundle') or ((coalesce(`set_price`,0) between 1 and 10000000) and (`percent_off_bps` is null) and (`discount_amount` is null)))
    and ((`kind` in ('mix_match','bundle')) or ((`min_quantity` is null) and (`set_price` is null))));

-- bundle: what one set contains (product options and how many of each).
CREATE TABLE `cosmetic_v2`.`promotion_bundle_items` (
  `promotion_id` int unsigned NOT NULL,
  `sku_id` int NOT NULL,
  `quantity` tinyint unsigned NOT NULL,
  PRIMARY KEY (`promotion_id`,`sku_id`),
  KEY `idx_promotion_bundle_items_sku` (`sku_id`),
  CONSTRAINT `fk_promotion_bundle_items_promotion` FOREIGN KEY (`promotion_id`) REFERENCES `promotions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_promotion_bundle_items_sku` FOREIGN KEY (`sku_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_promotion_bundle_items_quantity` CHECK ((`quantity` between 1 and 20))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Site account: an edit replaces the item list, like the target / price lists. The mall account does not use promotions.
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`promotion_bundle_items` TO 'cosmetic_v2_app'@'127.0.0.1';
