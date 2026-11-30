-- G1 CP00-CP04 TEST_ONLY REVIEW. Never source this file. Original migrations unchanged.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='G1 REVIEW ONLY - no execution authorization';

-- @statement CP00-01 BEGIN
CREATE TABLE users (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL, email VARCHAR(254) NOT NULL, role VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active', is_deleted TINYINT NOT NULL DEFAULT 0, auth_version INT NOT NULL DEFAULT 1) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
-- @statement CP00-01 END

-- @statement CP00-02 BEGIN
CREATE TABLE products (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL, price INT NOT NULL, image VARCHAR(255) NOT NULL, category VARCHAR(50) NOT NULL, isHot TINYINT(1) NOT NULL DEFAULT 0, stock INT NOT NULL DEFAULT 0, created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP, specification TEXT NULL, storage TEXT NULL, `usage` TEXT NULL, notice TEXT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
-- @statement CP00-02 END

-- @statement CP00-03 BEGIN
CREATE TABLE orders (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id INT NULL, KEY idx_g1_orders_user(user_id), CONSTRAINT fk_g1_orders_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE NO ACTION ON UPDATE NO ACTION) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
-- @statement CP00-03 END

-- @statement CP00-04 BEGIN
CREATE TABLE order_items (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, order_id INT NOT NULL, product_id INT NOT NULL, quantity INT NOT NULL, price INT NOT NULL, KEY idx_g1_items_order(order_id), KEY idx_g1_items_product(product_id), CONSTRAINT fk_g1_items_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE NO ACTION ON UPDATE NO ACTION, CONSTRAINT fk_g1_items_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE NO ACTION ON UPDATE NO ACTION) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
-- @statement CP00-04 END

-- @statement CP00-05 BEGIN
CREATE TABLE cart_item (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, product_id INT NOT NULL, quantity INT NOT NULL, KEY idx_g1_cart_user(user_id), KEY idx_g1_cart_product(product_id), CONSTRAINT fk_g1_cart_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE NO ACTION ON UPDATE NO ACTION, CONSTRAINT fk_g1_cart_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE NO ACTION ON UPDATE NO ACTION) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
-- @statement CP00-05 END

-- @statement CP01-01 BEGIN
CREATE TABLE order_requests (
  scope VARCHAR(100) NOT NULL,
  request_key VARCHAR(100) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  result_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scope,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- @statement CP01-01 END

-- @statement CP02-01 BEGIN
CREATE TABLE product_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
  slug VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  show_in_nav BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_product_categories_name(name),
  UNIQUE KEY uq_product_categories_slug(slug),
  INDEX idx_product_categories_display(is_active,sort_order,id),
  CONSTRAINT chk_category_sort CHECK(sort_order >= 0),
  CONSTRAINT chk_category_active CHECK(is_active IN (0,1)),
  CONSTRAINT chk_category_nav CHECK(show_in_nav IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
-- @statement CP02-01 END

-- @statement CP02-02 BEGIN
ALTER TABLE products ADD COLUMN category_id BIGINT UNSIGNED NULL, ADD INDEX idx_products_category(category_id), ADD CONSTRAINT fk_products_category FOREIGN KEY(category_id) REFERENCES product_categories(id);
-- @statement CP02-02 END

-- @statement CP02-03 BEGIN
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
-- @statement CP02-03 END

-- @statement CP02-04 BEGIN
ALTER TABLE product_categories
  ADD COLUMN group_id BIGINT UNSIGNED NULL,
  ADD KEY idx_product_categories_group(group_id,sort_order,id),
  ADD CONSTRAINT fk_product_categories_group FOREIGN KEY(group_id)
    REFERENCES product_category_groups(id) ON DELETE RESTRICT;
-- @statement CP02-04 END

-- @statement CP03-01 BEGIN
ALTER TABLE products
  ADD COLUMN catalog_visibility ENUM('public','points_only') NOT NULL DEFAULT 'public',
  ADD COLUMN fulfillment_type ENUM('physical','manual_review') NOT NULL DEFAULT 'physical',
  ADD CONSTRAINT chk_product_manual_channel CHECK(fulfillment_type='physical' OR catalog_visibility='points_only');
-- @statement CP03-01 END

-- @statement CP03-02 BEGIN
ALTER TABLE products ADD COLUMN content_layout JSON NULL;
-- @statement CP03-02 END

-- @statement CP03-03 BEGIN
ALTER TABLE products
  ADD COLUMN member_price DECIMAL(12,2) NULL AFTER price,
  ADD CONSTRAINT chk_products_member_price CHECK (member_price IS NULL OR (member_price >= 0 AND member_price <= price));
-- @statement CP03-03 END

-- @statement CP03-04 BEGIN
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
-- @statement CP03-04 END

-- @statement CP04-01 BEGIN
CREATE TABLE business_divisions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 name VARCHAR(100) NOT NULL,
 sort_order INT NOT NULL DEFAULT 0,
 is_active BOOLEAN NOT NULL DEFAULT FALSE,
 show_in_nav BOOLEAN NOT NULL DEFAULT FALSE,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 updated_by INT NULL,
 created_at DATETIME(3) NOT NULL,
 updated_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_sku_division_code(code),
 KEY idx_sku_division_display(is_active,sort_order,id),
 CONSTRAINT fk_sku_division_actor FOREIGN KEY(updated_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_sku_division_flags CHECK(is_active IN (0,1) AND show_in_nav IN (0,1)),
 CONSTRAINT chk_sku_division_values CHECK(sort_order>=0 AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- @statement CP04-01 END

-- @statement CP04-02 BEGIN
ALTER TABLE product_category_groups
 ADD COLUMN division_id BIGINT UNSIGNED NULL,
 ADD UNIQUE KEY uq_sku_group_division_id(division_id,id),
 ADD CONSTRAINT fk_sku_group_division FOREIGN KEY(division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT;
-- @statement CP04-02 END

-- @statement CP04-03 BEGIN
ALTER TABLE product_categories
 ADD COLUMN division_id BIGINT UNSIGNED NULL,
 ADD UNIQUE KEY uq_sku_category_division_id(division_id,id),
 ADD CONSTRAINT fk_sku_category_division FOREIGN KEY(division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT,
 ADD CONSTRAINT fk_sku_category_group_division FOREIGN KEY(division_id,group_id)
   REFERENCES product_category_groups(division_id,id) ON DELETE RESTRICT;
-- @statement CP04-03 END

-- @statement CP04-04 BEGIN
CREATE TABLE product_media_assets (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 stored_path VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
 mime VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 byte_size INT UNSIGNED NOT NULL,
 sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status ENUM('staged','attached','retired') NOT NULL DEFAULT 'staged',
 created_by INT NOT NULL,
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
) ENGINE=InnoDB AUTO_INCREMENT=9007199254740993 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- @statement CP04-04 END

-- @statement CP04-05 BEGIN
CREATE TABLE product_families (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 division_id BIGINT UNSIGNED NULL,
 category_id BIGINT UNSIGNED NULL,
 name VARCHAR(100) NOT NULL,
 description TEXT NOT NULL,
 slug VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 main_asset_id BIGINT UNSIGNED NULL,
 content_layout JSON NULL,
 product_kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'manual_review',
 fulfillment_profile JSON NULL,
 status ENUM('draft','active','inactive') NOT NULL DEFAULT 'draft',
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 created_by INT NOT NULL,
 updated_by INT NOT NULL,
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
) ENGINE=InnoDB AUTO_INCREMENT=9007199254740993 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- @statement CP04-05 END

-- @statement CP04-06 BEGIN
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
-- @statement CP04-06 END

-- @statement CP04-07 BEGIN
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
-- @statement CP04-07 END

-- @statement CP04-08 BEGIN
CREATE TABLE catalog_admin_audit (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 actor_user_id INT NOT NULL,
 action VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 family_id BIGINT UNSIGNED NULL,
 product_id INT NULL,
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
-- @statement CP04-08 END

-- @statement CP04-09 BEGIN
CREATE TABLE sku_inventory_movements (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 product_id INT NOT NULL,
 movement_type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 delta INT NOT NULL,
 stock_before INT NOT NULL,
 stock_after INT NOT NULL,
 stock_version_after BIGINT UNSIGNED NOT NULL,
 order_item_id INT NULL,
 event_key VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 actor_user_id INT NULL,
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
-- @statement CP04-09 END
