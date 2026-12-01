-- Empty-database baseline for the existing Cosmetic site and the Family/SKU repository.
-- Apply only to a newly created, isolated database. This file contains no seeds or backfill.
-- Existing migrations remain additive upgrade artifacts and are not part of this bootstrap.
SET NAMES utf8mb4;

CREATE TABLE users (
  id INT NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(254) NOT NULL,
  email_canonical VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin GENERATED ALWAYS AS (LOWER(TRIM(email))) STORED,
  password VARCHAR(255) NOT NULL,
  phone VARCHAR(30) NULL,
  birthday DATE NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'user',
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  reset_token VARCHAR(255) NULL,
  reset_token_expiry DATETIME NULL,
  email_verified_at DATETIME(3) NULL,
  auth_version INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_email_canonical (email_canonical),
  KEY idx_users_reset_token (reset_token),
  CONSTRAINT chk_users_email_nonblank CHECK (CHAR_LENGTH(TRIM(email)) > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE business_divisions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  name VARCHAR(100) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 0,
  show_in_nav TINYINT(1) NOT NULL DEFAULT 0,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  updated_by INT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sku_division_code (code),
  KEY idx_sku_division_display (is_active, sort_order, id),
  CONSTRAINT fk_sku_division_actor FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_sku_division_flags CHECK (is_active IN (0,1) AND show_in_nav IN (0,1)),
  CONSTRAINT chk_sku_division_values CHECK (sort_order >= 0 AND version > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_category_groups (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  division_id BIGINT UNSIGNED NULL,
  name VARCHAR(50) NOT NULL,
  slug VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  show_in_nav TINYINT(1) NOT NULL DEFAULT 1,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_category_groups_name (name),
  UNIQUE KEY uq_category_groups_slug (slug),
  UNIQUE KEY uq_sku_group_division_id (division_id, id),
  KEY idx_category_groups_display (is_active, sort_order, id),
  CONSTRAINT fk_sku_group_division FOREIGN KEY (division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT,
  CONSTRAINT chk_category_groups_version CHECK (version > 0),
  CONSTRAINT chk_category_groups_sort CHECK (sort_order >= 0),
  CONSTRAINT chk_category_groups_active CHECK (is_active IN (0,1)),
  CONSTRAINT chk_category_groups_nav CHECK (show_in_nav IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE product_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  division_id BIGINT UNSIGNED NULL,
  group_id BIGINT UNSIGNED NULL,
  name VARCHAR(100) NOT NULL,
  slug VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  show_in_nav TINYINT(1) NOT NULL DEFAULT 1,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_categories_name (name),
  UNIQUE KEY uq_product_categories_slug (slug),
  UNIQUE KEY uq_sku_category_division_id (division_id, id),
  KEY idx_product_categories_group (group_id, sort_order, id),
  KEY idx_product_categories_division (division_id),
  CONSTRAINT fk_product_categories_group FOREIGN KEY (group_id) REFERENCES product_category_groups(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_category_division FOREIGN KEY (division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_category_group_division FOREIGN KEY (division_id, group_id) REFERENCES product_category_groups(division_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_product_categories_values CHECK (sort_order >= 0 AND is_active IN (0,1) AND show_in_nav IN (0,1)),
  CONSTRAINT chk_product_categories_version CHECK (version > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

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
  PRIMARY KEY (id),
  UNIQUE KEY uq_sku_asset_path (stored_path),
  UNIQUE KEY uq_sku_asset_request (created_by, upload_request_key),
  KEY idx_sku_asset_retire (status, retire_after, id),
  CONSTRAINT fk_sku_asset_actor FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_sku_asset_values CHECK (byte_size > 0 AND byte_size <= 5242880 AND version > 0),
  CONSTRAINT chk_sku_asset_mime CHECK (mime IN ('image/png','image/jpeg','image/webp'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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
  PRIMARY KEY (id),
  UNIQUE KEY uq_sku_family_slug (slug),
  KEY idx_sku_family_catalog (division_id, status, category_id, id),
  KEY idx_sku_family_category_division (division_id, category_id),
  CONSTRAINT fk_sku_family_division FOREIGN KEY (division_id) REFERENCES business_divisions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_family_category FOREIGN KEY (category_id) REFERENCES product_categories(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_family_category_division FOREIGN KEY (division_id, category_id) REFERENCES product_categories(division_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_family_main_asset FOREIGN KEY (main_asset_id) REFERENCES product_media_assets(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_family_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_family_actor FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_sku_family_kind CHECK (product_kind IN ('fixed_physical','service','manual_review')),
  CONSTRAINT chk_sku_family_version CHECK (version > 0),
  CONSTRAINT chk_sku_family_active CHECK (status <> 'active' OR (division_id IS NOT NULL AND category_id IS NOT NULL AND main_asset_id IS NOT NULL)),
  CONSTRAINT chk_sku_family_profile CHECK (fulfillment_profile IS NULL OR JSON_TYPE(fulfillment_profile) = 'OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE products (
  id INT NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  price DECIMAL(12,2) NOT NULL,
  member_price DECIMAL(12,2) NULL,
  stock INT NOT NULL DEFAULT 0,
  image VARCHAR(255) NOT NULL DEFAULT '',
  category VARCHAR(100) NOT NULL,
  category_id BIGINT UNSIGNED NULL,
  isHot TINYINT(1) NOT NULL DEFAULT 0,
  specification TEXT NULL,
  storage TEXT NULL,
  `usage` TEXT NULL,
  notice TEXT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  catalog_visibility ENUM('public','points_only') NOT NULL DEFAULT 'public',
  fulfillment_type ENUM('physical','manual_review') NOT NULL DEFAULT 'physical',
  content_layout JSON NULL,
  product_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
  variant_group VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
  variant_label VARCHAR(80) NULL,
  family_id BIGINT UNSIGNED NULL,
  options_json JSON NULL,
  spec_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  variant_asset_id BIGINT UNSIGNED NULL,
  sort_order INT NOT NULL DEFAULT 0,
  sku_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  sku_updated_at DATETIME(3) NULL,
  created_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_product_code (product_code),
  UNIQUE KEY uq_products_variant (variant_group, category_id, variant_label),
  UNIQUE KEY uq_sku_family_spec (family_id, spec_key),
  KEY idx_products_category (category_id),
  KEY idx_sku_family_options (family_id, status, sort_order, id),
  CONSTRAINT fk_products_category FOREIGN KEY (category_id) REFERENCES product_categories(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_product_family FOREIGN KEY (family_id) REFERENCES product_families(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_product_asset FOREIGN KEY (variant_asset_id) REFERENCES product_media_assets(id) ON DELETE RESTRICT,
  CONSTRAINT chk_products_member_price CHECK (member_price IS NULL OR (member_price >= 0 AND member_price <= price)),
  CONSTRAINT chk_products_variant_pair CHECK ((variant_group IS NULL AND variant_label IS NULL) OR (variant_group IS NOT NULL AND variant_label IS NOT NULL AND CHAR_LENGTH(variant_group) > 0 AND CHAR_LENGTH(TRIM(variant_label)) > 0)),
  CONSTRAINT chk_sku_product_sort CHECK (sort_order >= 0),
  CONSTRAINT chk_sku_product_options CHECK (options_json IS NULL OR JSON_TYPE(options_json) = 'OBJECT'),
  CONSTRAINT chk_sku_product_mapped CHECK (family_id IS NULL OR (product_code IS NOT NULL AND variant_label IS NOT NULL AND options_json IS NOT NULL AND spec_key IS NOT NULL AND sku_version > 0 AND sku_updated_at IS NOT NULL AND stock IS NOT NULL AND stock >= 0 AND price IS NOT NULL AND price >= 0)),
  CONSTRAINT chk_sku_inventory_values CHECK (stock >= 0 AND price >= 0),
  CONSTRAINT chk_product_manual_channel CHECK (fulfillment_type = 'physical' OR catalog_visibility = 'points_only')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_family_media (
  family_id BIGINT UNSIGNED NOT NULL,
  asset_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'detail',
  sort_order INT NOT NULL,
  PRIMARY KEY (family_id, asset_id),
  UNIQUE KEY uq_sku_family_media_order (family_id, kind, sort_order),
  CONSTRAINT fk_sku_media_family FOREIGN KEY (family_id) REFERENCES product_families(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_media_asset FOREIGN KEY (asset_id) REFERENCES product_media_assets(id) ON DELETE RESTRICT,
  CONSTRAINT chk_sku_media_order CHECK (sort_order >= 0 AND kind = 'detail')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_detail_images (
  id INT NOT NULL AUTO_INCREMENT,
  product_id INT NOT NULL,
  image VARCHAR(255) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_product_detail_images_order (product_id, sort_order, id),
  CONSTRAINT fk_product_detail_images_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE skin_types (
  id INT NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_skin_types_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_skin_types (
  product_id INT NOT NULL,
  skin_type_id INT NOT NULL,
  PRIMARY KEY (product_id, skin_type_id),
  CONSTRAINT fk_product_skin_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_product_skin_type FOREIGN KEY (skin_type_id) REFERENCES skin_types(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE cart_item (
  id INT NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  product_id INT NOT NULL,
  quantity INT NOT NULL,
  PRIMARY KEY (id),
  KEY idx_cart_user (user_id),
  KEY idx_cart_product (product_id),
  CONSTRAINT fk_cart_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_cart_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT chk_cart_quantity CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE orders (
  id INT NOT NULL AUTO_INCREMENT,
  user_id INT NULL,
  receiver_name VARCHAR(50) NOT NULL,
  receiver_phone VARCHAR(20) NOT NULL,
  receiver_email VARCHAR(254) NOT NULL DEFAULT '',
  receiver_address VARCHAR(255) NOT NULL,
  receiver_county VARCHAR(12) NULL,
  receiver_district VARCHAR(12) NULL,
  receiver_postal_code CHAR(3) NULL,
  receiver_address_detail VARCHAR(150) NULL,
  receiver_address_data_version VARCHAR(64) NULL,
  total_amount DECIMAL(12,2) NOT NULL,
  points_earn_policy JSON NULL,
  payment_method ENUM('bank_transfer','cash_on_delivery','points') NOT NULL DEFAULT 'bank_transfer',
  order_status VARCHAR(30) NOT NULL,
  payment_status VARCHAR(30) NOT NULL,
  cancel_reason VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at DATETIME NULL,
  cancelled_at DATETIME NULL,
  completed_at DATETIME NULL,
  customer_received_at DATETIME NULL,
  shipped_at DATETIME(3) NULL DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_orders_user_created (user_id, created_at, id),
  KEY idx_orders_created (created_at, id),
  KEY idx_orders_payment_created (payment_method, created_at, id, order_status),
  KEY idx_orders_created_filter (created_at, id, payment_method, order_status),
  KEY idx_orders_status_created (order_status, created_at, id, payment_method),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_orders_total CHECK (total_amount >= 0),
  CONSTRAINT chk_order_earn_policy CHECK (points_earn_policy IS NULL OR JSON_TYPE(points_earn_policy) = 'OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE order_items (
  id INT NOT NULL AUTO_INCREMENT,
  order_id INT NOT NULL,
  product_id INT NOT NULL,
  quantity INT NOT NULL,
  price DECIMAL(12,2) NOT NULL,
  snapshot_version SMALLINT UNSIGNED NULL,
  family_id_snapshot BIGINT UNSIGNED NULL,
  product_name_snapshot VARCHAR(100) NULL,
  sku_code_snapshot VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  sku_label_snapshot VARCHAR(80) NULL,
  family_version_snapshot BIGINT UNSIGNED NULL,
  sku_version_snapshot BIGINT UNSIGNED NULL,
  regular_price_snapshot DECIMAL(12,2) NULL,
  member_price_snapshot DECIMAL(12,2) NULL,
  price_basis VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  product_snapshot JSON NULL,
  PRIMARY KEY (id),
  KEY idx_order_items_order (order_id),
  KEY idx_order_items_product (product_id),
  UNIQUE KEY uq_sku_order_item_identity (id, order_id, product_id),
  CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_order_items_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT chk_order_items_values CHECK (quantity > 0 AND price >= 0),
  CONSTRAINT chk_sku_order_snapshot CHECK (snapshot_version IS NULL OR (snapshot_version = 1 AND family_id_snapshot IS NOT NULL AND product_name_snapshot IS NOT NULL AND CHAR_LENGTH(TRIM(product_name_snapshot)) > 0 AND sku_code_snapshot IS NOT NULL AND CHAR_LENGTH(sku_code_snapshot) > 0 AND sku_label_snapshot IS NOT NULL AND CHAR_LENGTH(TRIM(sku_label_snapshot)) > 0 AND family_version_snapshot IS NOT NULL AND family_version_snapshot > 0 AND sku_version_snapshot IS NOT NULL AND sku_version_snapshot > 0 AND product_snapshot IS NOT NULL AND JSON_TYPE(product_snapshot) = 'OBJECT' AND price_basis IS NOT NULL AND price_basis IN ('regular','member','points') AND ((price_basis = 'points' AND price = 0) OR (price_basis IN ('regular','member') AND regular_price_snapshot IS NOT NULL AND member_price_snapshot IS NOT NULL AND member_price_snapshot >= 0 AND regular_price_snapshot >= member_price_snapshot AND ((price_basis = 'regular' AND price = regular_price_snapshot) OR (price_basis = 'member' AND price = member_price_snapshot))))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE order_requests (
  scope VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  result_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (scope, request_key),
  KEY idx_order_requests_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payments (
  id INT NOT NULL AUTO_INCREMENT,
  order_id INT NOT NULL,
  payer_name VARCHAR(200) NOT NULL,
  account_last5 CHAR(5) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  status VARCHAR(30) NOT NULL,
  submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_payments_order (order_id, id),
  CONSTRAINT fk_payments_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT chk_payments_amount CHECK (amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE shipments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id INT NOT NULL,
  carrier_name VARCHAR(200) NULL,
  carrier_code VARCHAR(200) NULL,
  tracking_number VARCHAR(200) NULL,
  tracking_url VARCHAR(2048) NULL,
  source VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL,
  status_updated_at DATETIME(3) NULL DEFAULT NULL,
  logistics_status VARCHAR(30) NOT NULL DEFAULT '待交寄',
  shipped_at DATETIME(3) NULL,
  delivered_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_shipments_order (order_id, id),
  KEY idx_shipments_tracking (tracking_number),
  CONSTRAINT fk_shipments_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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
  PRIMARY KEY (id),
  KEY idx_sku_catalog_audit_family (family_id, id),
  KEY idx_sku_catalog_audit_product (product_id, id),
  CONSTRAINT fk_sku_catalog_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_catalog_audit_family FOREIGN KEY (family_id) REFERENCES product_families(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_catalog_audit_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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
  PRIMARY KEY (id),
  UNIQUE KEY uq_sku_inventory_event (event_key),
  UNIQUE KEY uq_sku_inventory_version (product_id, stock_version_after),
  KEY idx_sku_inventory_order_item (order_item_id),
  CONSTRAINT fk_sku_inventory_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_inventory_item FOREIGN KEY (order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_inventory_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_sku_inventory_movement_values CHECK (stock_before >= 0 AND stock_after >= 0 AND stock_after = stock_before + delta AND stock_version_after > 0),
  CONSTRAINT chk_sku_inventory_kind CHECK (movement_type IN ('opening','sale','adjustment','legacy_cancel','approved_return'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_content_templates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(80) NOT NULL,
  layout JSON NOT NULL,
  created_by INT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_content_template_name (name),
  CONSTRAINT fk_product_content_template_actor FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE home_banners (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  image_path VARCHAR(255) NOT NULL,
  alt_text VARCHAR(150) NOT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_by INT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_home_banners_public (is_active, sort_order, id),
  CONSTRAINT fk_home_banners_actor FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_home_banner_active CHECK (is_active IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE articles (
  id INT NOT NULL AUTO_INCREMENT,
  date DATE NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NULL,
  context LONGTEXT NULL,
  category VARCHAR(100) NULL,
  image VARCHAR(255) NULL,
  PRIMARY KEY (id),
  KEY idx_articles_date (date, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE news (
  id INT NOT NULL AUTO_INCREMENT,
  date DATE NOT NULL,
  title VARCHAR(200) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_news_date (date, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE skin_analysis_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  age VARCHAR(20) NOT NULL,
  feel VARCHAR(100) NOT NULL,
  problem JSON NOT NULL,
  routine JSON NOT NULL,
  skin_type VARCHAR(100) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_skin_analysis_user (user_id, created_at),
  CONSTRAINT fk_skin_analysis_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_addresses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  recipient_name VARCHAR(50) NOT NULL,
  phone VARCHAR(24) NOT NULL,
  county VARCHAR(12) NOT NULL,
  district VARCHAR(12) NOT NULL,
  address_detail VARCHAR(150) NOT NULL,
  postal_code CHAR(3) NOT NULL,
  address_data_version VARCHAR(64) NOT NULL,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_member_address_owner (user_id, id),
  CONSTRAINT fk_member_address_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_member_address_version CHECK (version > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_address_defaults (
  user_id INT NOT NULL,
  address_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_member_address_default_owner FOREIGN KEY (user_id, address_id) REFERENCES member_addresses(user_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_address_requests (
  user_id INT NOT NULL,
  request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  result_json JSON NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (user_id, request_key),
  CONSTRAINT fk_member_address_request_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_email_change_requests (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id INT NOT NULL,
  purpose ENUM('email_change') NOT NULL,
  previous_email VARCHAR(254) NOT NULL,
  new_email_canonical VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  code_hmac CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  auth_version INT UNSIGNED NOT NULL,
  failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at DATETIME(3) NOT NULL,
  resend_after DATETIME(3) NOT NULL,
  reauthenticated_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  invalidated_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_email_change_user (user_id, created_at, id),
  KEY idx_email_change_expiry (expires_at),
  CONSTRAINT fk_email_change_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_security_rates (
  scope_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  window_start DATETIME(3) NOT NULL,
  attempts INT UNSIGNED NOT NULL,
  PRIMARY KEY (scope_hash, window_start)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_security_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  action VARCHAR(60) NOT NULL,
  reference_id CHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_member_audit (user_id, created_at),
  CONSTRAINT fk_member_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_mail_jobs (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id INT NOT NULL,
  event_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind ENUM('email_change_code','email_changed_notice') NOT NULL,
  challenge_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  payload_cipher TEXT NULL,
  status ENUM('queued','processing','sent','suppressed','uncertain') NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_member_mail_event (event_key),
  KEY idx_member_mail (status, created_at),
  CONSTRAINT fk_member_mail_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_member_mail_challenge FOREIGN KEY (challenge_id) REFERENCES member_email_change_requests(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE member_notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  event_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind VARCHAR(40) NOT NULL,
  category VARCHAR(20) NOT NULL,
  reference_id VARCHAR(64) NOT NULL,
  title VARCHAR(100) NOT NULL,
  summary VARCHAR(300) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  read_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_member_notification_event (user_id, event_key),
  KEY idx_member_notification_unread (user_id, read_at, id),
  KEY idx_member_notification_list (user_id, id),
  KEY idx_member_notification_category (user_id, category, id),
  CONSTRAINT fk_member_notification_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_member_notification_category CHECK (category IN ('order','payment','shipment','security','points'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE line_bindings (
  user_id INT NOT NULL,
  line_user_id VARCHAR(33) CHARACTER SET ascii COLLATE ascii_bin NULL,
  binding_version CHAR(36) CHARACTER SET ascii NOT NULL,
  notifications_enabled TINYINT(1) NOT NULL DEFAULT 0,
  consent_at DATETIME(3) NULL,
  consent_version VARCHAR(40) NULL,
  bound_at DATETIME(3) NULL,
  blocked TINYINT(1) NOT NULL DEFAULT 0,
  friendship_confirmed_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_line_user_id (line_user_id),
  CONSTRAINT fk_line_binding_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE line_link_requests (
  state_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  user_id INT NOT NULL,
  session_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  nonce VARCHAR(64) CHARACTER SET ascii NOT NULL,
  code_verifier VARCHAR(128) CHARACTER SET ascii NOT NULL,
  expected_version CHAR(36) CHARACTER SET ascii NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (state_hash),
  KEY idx_line_link_expiry (expires_at),
  KEY idx_line_link_user (user_id),
  CONSTRAINT fk_line_link_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE line_binding_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  binding_version CHAR(36) CHARACTER SET ascii NOT NULL,
  action VARCHAR(30) NOT NULL,
  consent_version VARCHAR(40) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_binding_audit (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE notification_outbox (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_key VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  order_id INT NOT NULL,
  user_id INT NULL,
  recipient_id VARCHAR(33) CHARACTER SET ascii COLLATE ascii_bin NULL,
  binding_version CHAR(36) CHARACTER SET ascii NULL,
  payload JSON NOT NULL,
  sender_mode ENUM('mock','line') NOT NULL DEFAULT 'mock',
  status ENUM('pending','processing','retry','simulated','accepted','cancelled','dead','uncertain') NOT NULL,
  retry_key CHAR(36) CHARACTER SET ascii NOT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  lease_token CHAR(36) CHARACTER SET ascii NULL,
  lease_until DATETIME(3) NULL,
  first_attempt_at DATETIME(3) NULL,
  finished_at DATETIME(3) NULL,
  last_result VARCHAR(80) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_notification_event_key (event_key),
  UNIQUE KEY uq_notification_retry_key (retry_key),
  KEY idx_outbox_ready (status, available_at, id),
  KEY idx_outbox_lease (status, lease_until),
  KEY idx_outbox_user (user_id, status),
  CONSTRAINT fk_outbox_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_outbox_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE notification_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  outbox_id BIGINT UNSIGNED NOT NULL,
  lease_token CHAR(36) CHARACTER SET ascii NOT NULL,
  sender_mode ENUM('mock','line') NOT NULL,
  outcome VARCHAR(40) NOT NULL DEFAULT 'started',
  http_status INT NULL,
  request_id VARCHAR(100) NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at DATETIME(3) NULL,
  phase VARCHAR(24) NOT NULL DEFAULT 'claimed',
  retry_key CHAR(36) CHARACTER SET ascii NULL,
  error_class VARCHAR(40) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_notification_attempt_lease (lease_token),
  KEY idx_attempt_event (outbox_id, id),
  CONSTRAINT fk_notification_attempt_outbox FOREIGN KEY (outbox_id) REFERENCES notification_outbox(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE notification_send_reservations (
  retry_key CHAR(36) CHARACTER SET ascii NOT NULL,
  outbox_id BIGINT UNSIGNED NOT NULL,
  lease_token CHAR(36) CHARACTER SET ascii NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (retry_key),
  UNIQUE KEY uq_notification_reservation_outbox (outbox_id),
  UNIQUE KEY uq_notification_reservation_lease (lease_token),
  CONSTRAINT fk_notification_reservation_outbox FOREIGN KEY (outbox_id) REFERENCES notification_outbox(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE line_webhook_receipts (
  event_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE notification_mock_receipts (
  retry_key CHAR(36) CHARACTER SET ascii NOT NULL,
  request_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  request_id CHAR(36) CHARACTER SET ascii NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (retry_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Points schema is present for explicit future enablement; all points flags remain off by default.
CREATE TABLE points_rules (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  status ENUM('draft','active','retired') NOT NULL DEFAULT 'draft',
  earn_points INT UNSIGNED NOT NULL,
  per_amount INT UNSIGNED NOT NULL,
  min_order_amount INT UNSIGNED NOT NULL DEFAULT 0,
  grant_event ENUM('payment_confirmed','order_completed') NOT NULL,
  maturity_days SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_by INT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  activated_at DATETIME(3) NULL,
  retired_at DATETIME(3) NULL,
  active_slot TINYINT GENERATED ALWAYS AS (IF(status='active',1,NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_points_rule_active (active_slot),
  CONSTRAINT fk_points_rule_actor FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_points_rule_values CHECK (earn_points > 0 AND per_amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_lots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  source_type ENUM('order_earn','admin_grant') NOT NULL,
  source_ref VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  rule_id BIGINT UNSIGNED NULL,
  points INT UNSIGNED NOT NULL,
  matures_at DATETIME(3) NOT NULL,
  effective_at DATETIME(3) NULL,
  expires_at DATETIME(3) NULL,
  voided_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_points_lot_source (source_type, source_ref),
  KEY idx_points_lot_fefo (user_id, expires_at, id),
  KEY idx_points_lot_due (effective_at, matures_at),
  KEY idx_points_lot_expiry (expires_at, id),
  CONSTRAINT fk_points_lot_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_lot_rule FOREIGN KEY (rule_id) REFERENCES points_rules(id) ON DELETE RESTRICT,
  CONSTRAINT chk_points_lot_values CHECK (points > 0 AND ((effective_at IS NULL AND expires_at IS NULL) OR (effective_at IS NOT NULL AND expires_at > effective_at)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  type ENUM('earn','activate','redeem','expire','revoke','adjust','reversal') NOT NULL,
  pending_delta INT NOT NULL DEFAULT 0,
  available_delta INT NOT NULL DEFAULT 0,
  debt_delta INT NOT NULL DEFAULT 0,
  lot_id BIGINT UNSIGNED NULL,
  order_id INT NULL,
  idem_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reason VARCHAR(200) NULL,
  actor_user_id INT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_points_txn_idem (idem_key),
  KEY idx_points_txn_user (user_id, id),
  KEY idx_points_txn_order (order_id),
  CONSTRAINT fk_points_txn_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_txn_lot FOREIGN KEY (lot_id) REFERENCES points_lots(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_txn_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_txn_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_points_txn_earn CHECK (type <> 'earn' OR (pending_delta > 0 AND available_delta = 0)),
  CONSTRAINT chk_points_txn_activate CHECK (type <> 'activate' OR (pending_delta < 0 AND available_delta = -pending_delta)),
  CONSTRAINT chk_points_txn_redeem CHECK (type <> 'redeem' OR (available_delta < 0 AND pending_delta = 0 AND debt_delta = 0)),
  CONSTRAINT chk_points_txn_expire CHECK (type <> 'expire' OR (available_delta < 0 AND pending_delta = 0 AND debt_delta = 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  txn_id BIGINT UNSIGNED NOT NULL,
  lot_id BIGINT UNSIGNED NOT NULL,
  points INT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_points_alloc (txn_id, lot_id),
  KEY idx_points_alloc_lot (lot_id),
  CONSTRAINT fk_points_alloc_txn FOREIGN KEY (txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_alloc_lot FOREIGN KEY (lot_id) REFERENCES points_lots(id) ON DELETE RESTRICT,
  CONSTRAINT chk_points_alloc_nonzero CHECK (points <> 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_accounts (
  user_id INT NOT NULL,
  pending_points INT UNSIGNED NOT NULL DEFAULT 0,
  available_points INT UNSIGNED NOT NULL DEFAULT 0,
  debt_points INT UNSIGNED NOT NULL DEFAULT 0,
  version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_points_account_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_redemption_items (
  product_id INT NOT NULL,
  points_cost INT UNSIGNED NOT NULL,
  status ENUM('draft','active','paused') NOT NULL DEFAULT 'draft',
  per_order_limit SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  shipping_mode ENUM('free','fixed','threshold_free','restricted') NOT NULL DEFAULT 'restricted',
  shipping_fee INT UNSIGNED NULL,
  free_shipping_min_points INT UNSIGNED NULL,
  starts_at DATETIME(3) NULL,
  ends_at DATETIME(3) NULL,
  updated_by INT NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  offer_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  member_limit_unit VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL,
  per_member_limit INT UNSIGNED NULL DEFAULT NULL,
  member_limit_scope VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL,
  PRIMARY KEY (product_id),
  CONSTRAINT fk_points_item_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_item_actor FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_sku_offer_member_limit CHECK (
    (member_limit_unit IS NULL AND per_member_limit IS NULL AND member_limit_scope IS NULL)
    OR (member_limit_unit IS NOT NULL AND member_limit_scope IS NOT NULL
      AND member_limit_scope = 'sku_lifetime'
      AND ((member_limit_unit = 'unlimited' AND per_member_limit IS NULL)
        OR (member_limit_unit IN ('requests','units') AND per_member_limit IS NOT NULL AND per_member_limit > 0)))
  ),
  CONSTRAINT chk_points_item_values CHECK (points_cost > 0 AND per_order_limit > 0),
  CONSTRAINT chk_points_item_shipping_fee CHECK ((shipping_mode IN ('fixed','threshold_free')) = (shipping_fee IS NOT NULL)),
  CONSTRAINT chk_points_item_free_min CHECK ((shipping_mode = 'threshold_free') = (free_shipping_min_points IS NOT NULL)),
  CONSTRAINT chk_points_item_dates CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_redemption_orders (
  order_id INT NOT NULL,
  user_id INT NOT NULL,
  product_id INT NOT NULL,
  product_name_snapshot VARCHAR(255) NULL,
  quantity INT NOT NULL,
  points_each INT UNSIGNED NOT NULL,
  points_spent INT UNSIGNED NOT NULL,
  shipping_mode ENUM('free','fixed','threshold_free') NOT NULL,
  shipping_fee INT UNSIGNED NOT NULL,
  shipping_payment_status ENUM('not_required','unpaid','paid') NOT NULL,
  debit_txn_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL,
  order_item_id INT NULL,
  PRIMARY KEY (order_id),
  UNIQUE KEY uq_points_redemption_debit (debit_txn_id),
  UNIQUE KEY uq_sku_redemption_order_item (order_item_id),
  KEY idx_points_redemption_user (user_id, order_id),
  KEY idx_sku_redemption_member_limit (user_id, product_id, quantity),
  CONSTRAINT fk_points_redemption_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_redemption_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_redemption_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_points_redemption_txn FOREIGN KEY (debit_txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sku_redemption_item_identity FOREIGN KEY (order_item_id, order_id, product_id) REFERENCES order_items(id, order_id, product_id) ON DELETE RESTRICT,
  CONSTRAINT chk_points_redemption_values CHECK (quantity > 0 AND points_spent = points_each * quantity),
  CONSTRAINT chk_points_redemption_shipping CHECK ((shipping_fee = 0) = (shipping_payment_status = 'not_required'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_admin_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_user_id INT NOT NULL,
  action VARCHAR(40) NOT NULL,
  target_type VARCHAR(30) NOT NULL,
  target_ref VARCHAR(64) NOT NULL,
  before_hash CHAR(64) NULL,
  after_hash CHAR(64) NULL,
  reason VARCHAR(200) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_points_audit_target (target_type, target_ref, id),
  CONSTRAINT fk_points_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER trg_points_lot_pin BEFORE UPDATE ON points_lots FOR EACH ROW SET
  NEW.user_id=OLD.user_id, NEW.source_type=OLD.source_type, NEW.source_ref=OLD.source_ref,
  NEW.rule_id=OLD.rule_id, NEW.points=OLD.points, NEW.matures_at=OLD.matures_at,
  NEW.created_at=OLD.created_at, NEW.effective_at=COALESCE(OLD.effective_at,NEW.effective_at),
  NEW.expires_at=COALESCE(OLD.expires_at,NEW.expires_at), NEW.voided_at=COALESCE(OLD.voided_at,NEW.voided_at);
CREATE TRIGGER trg_points_txn_no_update BEFORE UPDATE ON points_transactions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points ledger is append-only';
CREATE TRIGGER trg_points_txn_no_delete BEFORE DELETE ON points_transactions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points ledger is append-only';
CREATE TRIGGER trg_points_alloc_no_update BEFORE UPDATE ON points_allocations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points allocations are append-only';
CREATE TRIGGER trg_points_alloc_no_delete BEFORE DELETE ON points_allocations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points allocations are append-only';
CREATE TRIGGER trg_points_audit_no_update BEFORE UPDATE ON points_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points audit is append-only';
CREATE TRIGGER trg_points_audit_no_delete BEFORE DELETE ON points_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points audit is append-only';