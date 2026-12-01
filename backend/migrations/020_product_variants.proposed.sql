-- DRAFT ONLY. Not executed. Keep existing products.id and all order/cart FKs intact.
-- Depends on existing product/category/catalog schema. Inventory remains products.stock per row.
-- Review duplicate codes/groups, backup, privileges and MySQL nontransactional DDL before approval.
ALTER TABLE products
  ADD COLUMN product_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
  ADD COLUMN variant_group VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
  ADD COLUMN variant_label VARCHAR(80) NULL,
  ADD UNIQUE KEY uq_products_product_code (product_code),
  ADD UNIQUE KEY uq_products_variant (variant_group,category_id,variant_label),
  ADD CONSTRAINT chk_products_variant_pair CHECK (
    (variant_group IS NULL AND variant_label IS NULL) OR
    (variant_group IS NOT NULL AND variant_label IS NOT NULL AND
      CHAR_LENGTH(variant_group)>0 AND CHAR_LENGTH(TRIM(variant_label))>0)
  );
-- Existing rows remain NULL; do not fabricate operator codes or merge inventory.
-- Application account needs SELECT plus UPDATE on these 3 columns, after separate approval.
