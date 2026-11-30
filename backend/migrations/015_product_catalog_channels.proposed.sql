-- PROPOSED ONLY. Not executed. Review schema, backups and grants before deployment.
-- Single product/stock source; active/inactive remains the global availability switch.
ALTER TABLE products
  ADD COLUMN catalog_visibility ENUM('public','points_only') NOT NULL DEFAULT 'public',
  ADD COLUMN fulfillment_type ENUM('physical','manual_review') NOT NULL DEFAULT 'physical',
  ADD CONSTRAINT chk_product_manual_channel CHECK(fulfillment_type='physical' OR catalog_visibility='points_only');
-- Existing rows keep public physical behavior. No price, inventory or order data changes.
-- Column-level app grants must include these two columns where required. No flags enabled.
