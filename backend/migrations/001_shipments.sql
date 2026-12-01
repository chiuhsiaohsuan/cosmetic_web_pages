-- Run against a backed-up LOCAL copy, never the production database.
-- Existing users/products/cart_item/orders/order_items/payments are prerequisites.
-- No existing rows are rewritten. Inspect SHOW CREATE TABLE first.
SET NAMES utf8mb4;
DROP PROCEDURE IF EXISTS migrate_order_delivery_001;
DELIMITER //
CREATE PROCEDURE migrate_order_delivery_001()
BEGIN
  DECLARE order_id_type VARCHAR(100);
  IF (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()
    AND table_name IN ('users','products','cart_item','orders','order_items','payments')) <> 6 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Existing store tables are required; do not use this as a baseline schema';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE()
    AND table_name IN ('users','products','cart_item','orders','order_items','payments') AND engine <> 'InnoDB') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Transaction tables must use InnoDB; review and convert on a local copy first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='id') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Existing orders schema is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='paid_at') THEN
    ALTER TABLE orders ADD COLUMN paid_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='shipped_at') THEN
    ALTER TABLE orders ADD COLUMN shipped_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='completed_at') THEN
    ALTER TABLE orders ADD COLUMN completed_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='customer_received_at') THEN
    ALTER TABLE orders ADD COLUMN customer_received_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='cancelled_at') THEN
    ALTER TABLE orders ADD COLUMN cancelled_at DATETIME NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='cancel_reason') THEN
    ALTER TABLE orders ADD COLUMN cancel_reason TEXT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='payments' AND column_name='confirmed_at') THEN
    ALTER TABLE payments ADD COLUMN confirmed_at DATETIME NULL;
  END IF;
  SELECT column_type INTO order_id_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='id';
  -- Match the actual parent key type, including signed/unsigned.
  SET @ddl=CONCAT('CREATE TABLE IF NOT EXISTS shipments (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    order_id ',order_id_type,' NOT NULL,
    carrier_name VARCHAR(200) NOT NULL DEFAULT '''',
    carrier_code VARCHAR(200) NOT NULL DEFAULT '''',
    tracking_number VARCHAR(200) NOT NULL DEFAULT '''',
    tracking_url VARCHAR(2048) NOT NULL DEFAULT '''',
    logistics_status ENUM(''待交寄'',''運送中'',''配送中'',''已送達'',''配送異常'',''退回'') NOT NULL DEFAULT ''待交寄'',
    shipped_at DATETIME NULL,
    delivered_at DATETIME NULL,
    status_updated_at DATETIME NULL,
    source ENUM(''manual'',''integration'') NOT NULL DEFAULT ''manual'',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_shipments_order (order_id,id),
    INDEX idx_shipments_tracking (tracking_number),
    CONSTRAINT fk_shipments_order FOREIGN KEY (order_id) REFERENCES orders(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='orders' AND index_name='idx_orders_user_created') THEN
    CREATE INDEX idx_orders_user_created ON orders(user_id,created_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='order_items' AND index_name='idx_order_items_order') THEN
    CREATE INDEX idx_order_items_order ON order_items(order_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='cart_item' AND index_name='idx_cart_user_product') THEN
    CREATE INDEX idx_cart_user_product ON cart_item(user_id,product_id);
  END IF;
END//
CALL migrate_order_delivery_001()//
DROP PROCEDURE migrate_order_delivery_001//
DELIMITER ;

CREATE TABLE IF NOT EXISTS order_requests (
  scope VARCHAR(100) NOT NULL,
  request_key VARCHAR(100) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  result_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scope,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
