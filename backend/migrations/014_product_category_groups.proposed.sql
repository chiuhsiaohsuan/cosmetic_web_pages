-- PROPOSED ONLY. Requires 002_product_categories.sql. Do not run against production without review.
-- Two-level display taxonomy only; does not change stock, orders, payment or fulfillment.
-- Review backups, grants and existing schema first. MySQL DDL is not transactional.
CREATE TABLE product_category_groups (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
  slug VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  show_in_nav BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_category_groups_name(name),
  UNIQUE KEY uq_category_groups_slug(slug),
  KEY idx_category_groups_display(is_active,sort_order,id),
  CONSTRAINT chk_category_groups_sort CHECK(sort_order >= 0),
  CONSTRAINT chk_category_groups_active CHECK(is_active IN (0,1)),
  CONSTRAINT chk_category_groups_nav CHECK(show_in_nav IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
ALTER TABLE product_categories
  ADD COLUMN group_id BIGINT UNSIGNED NULL,
  ADD KEY idx_product_categories_group(group_id,sort_order,id),
  ADD CONSTRAINT fk_product_categories_group FOREIGN KEY(group_id)
    REFERENCES product_category_groups(id) ON DELETE RESTRICT;
-- Existing categories remain ungrouped. No guessed assignments or seed policies.
-- App grants: SELECT/INSERT/UPDATE/DELETE on product_category_groups, UPDATE(group_id)
-- on product_categories, in addition to existing category grants. No DDL/GRANT OPTION.
