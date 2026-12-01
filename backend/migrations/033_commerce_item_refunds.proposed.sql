-- REVIEW-ONLY migration proposal. Do not execute until the isolated target
-- schema, current migration state, lock impact, and rollback plan are reviewed.
ALTER TABLE order_items
  ADD COLUMN goods_paid_snapshot DECIMAL(12,2) NULL AFTER price,
  ADD UNIQUE KEY uq_order_items_order_item (order_id,id),
  ADD CONSTRAINT chk_order_items_goods_paid_snapshot
    CHECK (goods_paid_snapshot IS NULL OR goods_paid_snapshot >= 0);

ALTER TABLE commerce_order_terms
  MODIFY goods_paid DECIMAL(12,2) UNSIGNED NOT NULL,
  MODIFY refunded_goods DECIMAL(12,2) UNSIGNED NOT NULL DEFAULT 0;

ALTER TABLE commerce_refunds
  MODIFY goods_amount DECIMAL(12,2) UNSIGNED NOT NULL,
  ADD UNIQUE KEY uq_commerce_refund_order (id,order_id);

CREATE TABLE commerce_refund_items (
  refund_id BIGINT UNSIGNED NOT NULL,
  order_id INT NOT NULL,
  order_item_id INT NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  goods_amount DECIMAL(12,2) UNSIGNED NOT NULL,
  PRIMARY KEY (refund_id,order_item_id),
  KEY idx_commerce_refund_items_refund_order (refund_id,order_id),
  KEY idx_commerce_refund_items_order_item (order_id,order_item_id),
  CONSTRAINT fk_commerce_refund_items_refund
    FOREIGN KEY (refund_id,order_id)
    REFERENCES commerce_refunds(id,order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_commerce_refund_items_order_item
    FOREIGN KEY (order_id,order_item_id)
    REFERENCES order_items(order_id,id) ON DELETE RESTRICT,
  CONSTRAINT chk_commerce_refund_items_values
    CHECK (quantity > 0 AND goods_amount >= 0)
) ENGINE=InnoDB;
