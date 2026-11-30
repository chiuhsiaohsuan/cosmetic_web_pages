-- cosmetic_v2 050 :: admin-managed shipping methods (applied after 040, as the same local DBA account).
-- Delivery channels and fees for general products and the points mall are maintained in the admin UI.
-- Orders snapshot the method code, label, destination and fee at checkout, so later edits never change them.
-- Rows are never deleted (deactivate instead) so historical codes stay resolvable. No seed rows.
CREATE TABLE `cosmetic_v2`.`shipping_methods` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `code` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `label` varchar(50) NOT NULL,
  `destination` enum('address','store') NOT NULL,
  `fee` int unsigned NOT NULL,
  `for_general` tinyint(1) NOT NULL DEFAULT '0',
  `for_points_mall` tinyint(1) NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `sort_order` smallint unsigned NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_shipping_methods_code` (`code`),
  KEY `idx_shipping_methods_listing` (`is_active`,`sort_order`,`id`),
  CONSTRAINT `chk_shipping_methods_code` CHECK (regexp_like(`code`,_utf8mb4'^[a-z][a-z0-9_]{1,31}$','c')),
  CONSTRAINT `chk_shipping_methods_label` CHECK ((char_length(trim(`label`)) between 1 and 50)),
  CONSTRAINT `chk_shipping_methods_values` CHECK (((`fee` <= 100000) and (`for_general` in (0,1)) and (`for_points_mall` in (0,1))
    and (`is_active` in (0,1)) and (`sort_order` <= 9999) and (`version` > 0) and (`updated_at` >= `created_at`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Site account: admin maintenance (no DELETE) and checkout reads. Mall account: checkout reads only.
GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`shipping_methods` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT ON `cosmetic_v2`.`shipping_methods` TO 'cosmetic_v2_mall'@'127.0.0.1';
