-- REVIEW TEMPLATE ONLY. NOT EXECUTABLE OR APPROVED. Never remove this guard in-place.
-- Resolve endpoint types and existing indexes against target metadata in a separate artifact.
-- Does not enable the mall or provide payment, refund or lifecycle integration.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall holds REVIEW ONLY - no execution approval';

CREATE TABLE points_mall_point_holds (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 user_id {{USER_ID_TYPE}} NOT NULL,
 points INT UNSIGNED NOT NULL,
 state ENUM('active','consumed','released') NOT NULL,
 created_at DATETIME(3) NOT NULL,
 finalized_at DATETIME(3) NULL,
 debit_txn_id {{POINTS_TXN_ID_TYPE}} NULL,
 PRIMARY KEY(order_id),
 UNIQUE KEY uq_mall_point_hold_owner(order_id,user_id),
 UNIQUE KEY uq_mall_point_hold_debit(debit_txn_id),
 KEY idx_mall_point_hold_user(user_id,state,order_id),
 CONSTRAINT fk_mall_point_hold_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_point_hold_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_point_hold_debit FOREIGN KEY(debit_txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_point_hold_points CHECK(points BETWEEN 1 AND 2147483647),
 CONSTRAINT chk_mall_point_hold_state CHECK(
   (state='active' AND finalized_at IS NULL AND debit_txn_id IS NULL) OR
   (state='consumed' AND finalized_at IS NOT NULL AND finalized_at>=created_at AND debit_txn_id IS NOT NULL) OR
   (state='released' AND finalized_at IS NOT NULL AND finalized_at>=created_at AND debit_txn_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_mall_point_hold_lots (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 user_id {{USER_ID_TYPE}} NOT NULL,
 lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 points INT UNSIGNED NOT NULL,
 PRIMARY KEY(order_id,lot_id),
 KEY idx_mall_point_hold_lot(lot_id,order_id),
 CONSTRAINT fk_mall_point_hold_lot_parent FOREIGN KEY(order_id,user_id)
   REFERENCES points_mall_point_holds(order_id,user_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_point_hold_lot FOREIGN KEY(lot_id) REFERENCES points_lots(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_point_hold_lot_points CHECK(points BETWEEN 1 AND 2147483647)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER trg_mall_point_hold_lot_no_update BEFORE UPDATE ON points_mall_point_hold_lots FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold allocation is immutable';
CREATE TRIGGER trg_mall_point_hold_lot_no_delete BEFORE DELETE ON points_mall_point_hold_lots FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold allocation is immutable';

-- A reserved quantity is removed from products.stock (the shared sellable quantity). It is not
-- a sale; consuming a hold does not decrement stock again. Existing movement consumers and schema
-- gates must be reviewed before extending this CHECK. DDL is not transactionally atomic.
ALTER TABLE sku_inventory_movements
 DROP CHECK chk_sku_inventory_kind,
 ADD CONSTRAINT chk_sku_inventory_kind CHECK(movement_type IN
   ('opening','sale','adjustment','legacy_cancel','approved_return','mall_hold','mall_hold_release'));

CREATE TABLE points_mall_stock_holds (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 user_id {{USER_ID_TYPE}} NOT NULL,
 order_item_id {{ORDER_ITEM_ID_TYPE}} NOT NULL,
 product_id {{PRODUCT_ID_TYPE}} NOT NULL,
 quantity INT UNSIGNED NOT NULL,
 hold_movement_id {{INVENTORY_MOVEMENT_ID_TYPE}} NOT NULL,
 release_movement_id {{INVENTORY_MOVEMENT_ID_TYPE}} NULL,
 release_order_id {{ORDER_ID_TYPE}} NULL,
 debit_txn_id {{POINTS_TXN_ID_TYPE}} NULL,
 state ENUM('active','consumed','released') NOT NULL,
 created_at DATETIME(3) NOT NULL,
 finalized_at DATETIME(3) NULL,
 -- One stock hold per order item: an order may hold many SKUs/items under one point hold.
 PRIMARY KEY(order_item_id),
 UNIQUE KEY uq_mall_stock_hold_movement(hold_movement_id),
 UNIQUE KEY uq_mall_stock_release_movement(release_movement_id),
 KEY idx_mall_stock_hold_order(order_id,user_id,state,order_item_id),
 KEY idx_mall_stock_hold_debit(debit_txn_id),
 KEY idx_mall_stock_hold_release_order(release_order_id,user_id),
 KEY idx_mall_stock_hold_product(product_id,state,order_id),
 CONSTRAINT fk_mall_stock_hold_points FOREIGN KEY(order_id,user_id)
   REFERENCES points_mall_point_holds(order_id,user_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_stock_hold_item FOREIGN KEY(order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_stock_hold_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_stock_hold_movement FOREIGN KEY(hold_movement_id) REFERENCES sku_inventory_movements(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_stock_release_movement FOREIGN KEY(release_movement_id) REFERENCES sku_inventory_movements(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_stock_hold_debit FOREIGN KEY(debit_txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_stock_hold_quantity CHECK(quantity BETWEEN 1 AND 2147483647),
 CONSTRAINT chk_mall_stock_hold_state CHECK(
   (state='active' AND finalized_at IS NULL AND release_movement_id IS NULL AND release_order_id IS NULL AND debit_txn_id IS NULL) OR
   (state='consumed' AND finalized_at IS NOT NULL AND finalized_at>=created_at AND release_movement_id IS NULL AND release_order_id IS NULL AND debit_txn_id IS NOT NULL) OR
   (state='released' AND finalized_at IS NOT NULL AND finalized_at>=created_at AND release_movement_id IS NOT NULL AND release_order_id IS NOT NULL AND release_order_id=order_id AND debit_txn_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Cross-table lot ownership, header totals, order identity and all lifecycle transitions require
-- transactional validation. The debit link does not by itself prove owner, order or allocation
-- identity. Released holds still need immutable evidence linking release, stock movement, expiry
-- and any refund/debt corrections. No old rows are rewritten, and no movement type is a sale.
-- Review all account/lot consumers, stock writers, historical compatibility, isolation and lock
-- order, least-privilege grants and DDL recovery before producing an executable migration.
