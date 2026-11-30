-- REVIEW TEMPLATE ONLY. NOT EXECUTABLE, NOT APPLIED, NO DATA BACKFILL.
-- Unresolved {{...}} tokens are intentional. Do not feed this file to mysql/migration runners.
-- Replace tokens ONLY after approved current-schema export + dependency fingerprints + review.
-- Existing user/product/category/order-item ID types are NOT inferred from fixtures.
-- 002/014/015/016/019/020 dependencies must be fingerprinted, not blindly rerun.
-- This file NEVER adds member_price/product_code/variant_group/variant_label/content_layout.
-- No change to products.id/price/member_price/stock/status defaults or existing FK identity.
-- No business seeds, family assignments, inventory transfers, grants, triggers or feature flags.
-- Split each reviewed DDL into checkpointed steps; MySQL DDL is not one rollback transaction.

SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='SKU D1 REVIEW ONLY - no execution approval';
-- Deliberate stop. Never use --force; only a separately reviewed future artifact may remove this guard.

CREATE TABLE business_divisions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 name VARCHAR(100) NOT NULL,
 sort_order INT NOT NULL DEFAULT 0,
 is_active BOOLEAN NOT NULL DEFAULT FALSE,
 show_in_nav BOOLEAN NOT NULL DEFAULT FALSE,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 updated_by {{USER_ID_TYPE}} NULL,
 created_at DATETIME(3) NOT NULL,
 updated_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_sku_division_code(code),
 KEY idx_sku_division_display(is_active,sort_order,id),
 CONSTRAINT fk_sku_division_actor FOREIGN KEY(updated_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_sku_division_flags CHECK(is_active IN (0,1) AND show_in_nav IN (0,1)),
 CONSTRAINT chk_sku_division_values CHECK(sort_order>=0 AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- REQUIRE category/group ID type/engine/FKs from actual schema. These columns MUST be absent.
-- Preserve original name/slug unique keys; do not rename/move old taxonomy.
ALTER TABLE product_category_groups
 ADD COLUMN division_id BIGINT UNSIGNED NULL,
 ADD UNIQUE KEY uq_sku_group_division_id(division_id,id),
 ADD CONSTRAINT fk_sku_group_division FOREIGN KEY(division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT;

ALTER TABLE product_categories
 ADD COLUMN division_id BIGINT UNSIGNED NULL,
 ADD UNIQUE KEY uq_sku_category_division_id(division_id,id),
 ADD CONSTRAINT fk_sku_category_division FOREIGN KEY(division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT,
 ADD CONSTRAINT fk_sku_category_group_division FOREIGN KEY(division_id,group_id)
   REFERENCES product_category_groups(division_id,id) ON DELETE RESTRICT;
-- NULL during expansion is UNMAPPED, not proof that a category belongs to a division.
-- Existing fk(group_id) from 014 remains; no new standalone duplicate group_id index.

CREATE TABLE product_media_assets (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 stored_path VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
 mime VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 byte_size INT UNSIGNED NOT NULL,
 sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status ENUM('staged','attached','retired') NOT NULL DEFAULT 'staged',
 created_by {{USER_ID_TYPE}} NOT NULL,
 upload_request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_at DATETIME(3) NOT NULL,
 attached_at DATETIME(3) NULL,
 retire_after DATETIME(3) NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), UNIQUE KEY uq_sku_asset_path(stored_path),
 UNIQUE KEY uq_sku_asset_request(created_by,upload_request_key),
 KEY idx_sku_asset_retire(status,retire_after,id),
 CONSTRAINT fk_sku_asset_actor FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_sku_asset_values CHECK(byte_size>0 AND byte_size<=5242880 AND version>0),
 CONSTRAINT chk_sku_asset_mime CHECK(mime IN ('image/png','image/jpeg','image/webp'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_families (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 division_id BIGINT UNSIGNED NULL,
 category_id {{CATEGORY_ID_TYPE}} NULL,
 name VARCHAR(100) NOT NULL,
 description TEXT NOT NULL,
 slug VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 main_asset_id BIGINT UNSIGNED NULL,
 content_layout JSON NULL,
 product_kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'manual_review',
 fulfillment_profile JSON NULL,
 status ENUM('draft','active','inactive') NOT NULL DEFAULT 'draft',
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 created_by {{USER_ID_TYPE}} NOT NULL,
 updated_by {{USER_ID_TYPE}} NOT NULL,
 created_at DATETIME(3) NOT NULL,
 updated_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_sku_family_slug(slug),
 KEY idx_sku_family_catalog(division_id,status,category_id,id),
 CONSTRAINT fk_sku_family_division FOREIGN KEY(division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_family_category FOREIGN KEY(category_id) REFERENCES product_categories(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_family_category_division FOREIGN KEY(division_id,category_id)
   REFERENCES product_categories(division_id,id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_family_main_asset FOREIGN KEY(main_asset_id) REFERENCES product_media_assets(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_family_creator FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_family_actor FOREIGN KEY(updated_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_sku_family_kind CHECK(product_kind IN ('fixed_physical','service','manual_review')),
 CONSTRAINT chk_sku_family_version CHECK(version>0),
 CONSTRAINT chk_sku_family_active CHECK(status<>'active' OR
   (division_id IS NOT NULL AND category_id IS NOT NULL AND main_asset_id IS NOT NULL)),
 CONSTRAINT chk_sku_family_profile CHECK(fulfillment_profile IS NULL OR JSON_TYPE(fulfillment_profile)='OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Cross-table active taxonomy/assets, at least one SKU and fulfillment readiness need repository checks.

ALTER TABLE products
 ADD COLUMN family_id BIGINT UNSIGNED NULL,
 ADD COLUMN options_json JSON NULL,
 ADD COLUMN spec_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN variant_asset_id BIGINT UNSIGNED NULL,
 ADD COLUMN sort_order INT NOT NULL DEFAULT 0,
 ADD COLUMN sku_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
 ADD COLUMN stock_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
 ADD COLUMN sku_updated_at DATETIME(3) NULL,
 ADD UNIQUE KEY uq_sku_family_spec(family_id,spec_key),
 ADD KEY idx_sku_family_options(family_id,status,sort_order,id),
 ADD CONSTRAINT fk_sku_product_family FOREIGN KEY(family_id) REFERENCES product_families(id) ON DELETE RESTRICT,
 ADD CONSTRAINT fk_sku_product_asset FOREIGN KEY(variant_asset_id) REFERENCES product_media_assets(id) ON DELETE RESTRICT,
 ADD CONSTRAINT chk_sku_product_sort CHECK(sort_order>=0),
 ADD CONSTRAINT chk_sku_product_options CHECK(options_json IS NULL OR JSON_TYPE(options_json)='OBJECT'),
 ADD CONSTRAINT chk_sku_product_mapped CHECK(family_id IS NULL OR
   (product_code IS NOT NULL AND variant_label IS NOT NULL AND options_json IS NOT NULL AND
    spec_key IS NOT NULL AND sku_version>0 AND sku_updated_at IS NOT NULL AND
    stock IS NOT NULL AND stock>=0 AND price IS NOT NULL AND price>=0));
-- sku_version=0 is a migration baseline, not an accepted v2 metadata version.
-- No ON UPDATE clock: application must update versions/timestamp explicitly and atomically.
-- Existing 020 uq_products_product_code/uq_products_variant/chk_products_variant_pair stay intact.
-- No UPDATE mapping or stock statement is included; even a draft-family mapping needs approved inputs.

CREATE TABLE product_family_media (
 family_id BIGINT UNSIGNED NOT NULL,
 asset_id BIGINT UNSIGNED NOT NULL,
 kind VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'detail',
 sort_order INT NOT NULL,
 PRIMARY KEY(family_id,asset_id), UNIQUE KEY uq_sku_family_media_order(family_id,kind,sort_order),
 CONSTRAINT fk_sku_media_family FOREIGN KEY(family_id) REFERENCES product_families(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_media_asset FOREIGN KEY(asset_id) REFERENCES product_media_assets(id) ON DELETE RESTRICT,
 CONSTRAINT chk_sku_media_order CHECK(sort_order>=0 AND kind='detail')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE catalog_admin_audit (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 actor_user_id {{USER_ID_TYPE}} NOT NULL,
 action VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 family_id BIGINT UNSIGNED NULL,
 product_id {{PRODUCT_ID_TYPE}} NULL,
 request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 before_version BIGINT UNSIGNED NULL,
 after_version BIGINT UNSIGNED NULL,
 before_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 after_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 reason VARCHAR(200) NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), KEY idx_sku_catalog_audit_family(family_id,id),
 KEY idx_sku_catalog_audit_product(product_id,id),
 CONSTRAINT fk_sku_catalog_audit_actor FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_catalog_audit_family FOREIGN KEY(family_id) REFERENCES product_families(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_catalog_audit_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE sku_inventory_movements (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 product_id {{PRODUCT_ID_TYPE}} NOT NULL,
 movement_type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 delta INT NOT NULL,
 stock_before INT NOT NULL,
 stock_after INT NOT NULL,
 stock_version_after BIGINT UNSIGNED NOT NULL,
 order_item_id {{ORDER_ITEM_ID_TYPE}} NULL,
 event_key VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 actor_user_id {{USER_ID_TYPE}} NULL,
 reason VARCHAR(200) NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_sku_inventory_event(event_key),
 UNIQUE KEY uq_sku_inventory_version(product_id,stock_version_after),
 KEY idx_sku_inventory_order_item(order_item_id),
 CONSTRAINT fk_sku_inventory_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_inventory_item FOREIGN KEY(order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT,
 CONSTRAINT fk_sku_inventory_actor FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_sku_inventory_values CHECK(stock_before>=0 AND stock_after>=0 AND stock_after=stock_before+delta AND stock_version_after>0),
 CONSTRAINT chk_sku_inventory_kind CHECK(movement_type IN ('opening','sale','adjustment','legacy_cancel','approved_return'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Audit only: no writer may quote availability from movement sums.
-- An order_item -> product cross-check is required in the repository; this single-column FK alone does not prove it.
-- No cart unique key is added here: duplicate cart rows require a separately approved cleanup decision.
-- No product_sales_channels table: dual-channel inventory policy remains unapproved.
