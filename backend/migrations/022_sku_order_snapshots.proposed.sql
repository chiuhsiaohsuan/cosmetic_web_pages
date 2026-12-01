-- REVIEW TEMPLATE ONLY. NOT EXECUTABLE, NOT APPLIED, NO HISTORICAL BACKFILL.
-- {{ORDER_ITEM_ID_TYPE}} and existing FK endpoints must be confirmed from current schema.
-- Requires reviewed 021 + actual order_items identity + 011/012 sidecars.
-- Does NOT modify orders, payment states, existing order_items.price or stock/ledger rows.
-- Original price may be INT (historical supplied schema) or DECIMAL (fixtures); do not assume either.
-- Do not run DDL in a transaction expecting multi-statement rollback.

SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='SKU D1 REVIEW ONLY - no execution approval';
-- Deliberate stop. Never use --force; only a separately reviewed future artifact may remove this guard.

ALTER TABLE order_items
 ADD COLUMN snapshot_version SMALLINT UNSIGNED NULL,
 ADD COLUMN family_id_snapshot BIGINT UNSIGNED NULL,
 ADD COLUMN product_name_snapshot VARCHAR(100) NULL,
 ADD COLUMN sku_code_snapshot VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN sku_label_snapshot VARCHAR(80) NULL,
 ADD COLUMN family_version_snapshot BIGINT UNSIGNED NULL,
 ADD COLUMN sku_version_snapshot BIGINT UNSIGNED NULL,
 ADD COLUMN regular_price_snapshot DECIMAL(12,2) NULL,
 ADD COLUMN member_price_snapshot DECIMAL(12,2) NULL,
 ADD COLUMN price_basis VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN product_snapshot JSON NULL,
 ADD CONSTRAINT chk_sku_order_snapshot CHECK(snapshot_version IS NULL OR
   (snapshot_version=1 AND family_id_snapshot IS NOT NULL AND
    product_name_snapshot IS NOT NULL AND CHAR_LENGTH(TRIM(product_name_snapshot))>0 AND
    sku_code_snapshot IS NOT NULL AND CHAR_LENGTH(sku_code_snapshot)>0 AND
    sku_label_snapshot IS NOT NULL AND CHAR_LENGTH(TRIM(sku_label_snapshot))>0 AND
    family_version_snapshot IS NOT NULL AND family_version_snapshot>0 AND
    sku_version_snapshot IS NOT NULL AND sku_version_snapshot>0 AND
    product_snapshot IS NOT NULL AND JSON_TYPE(product_snapshot)='OBJECT' AND
    price_basis IS NOT NULL AND price_basis IN ('regular','member','points') AND
    quantity IS NOT NULL AND quantity>0 AND price IS NOT NULL AND
    ((price_basis='points' AND price=0) OR
     (price_basis IN ('regular','member') AND regular_price_snapshot IS NOT NULL AND
      member_price_snapshot IS NOT NULL AND member_price_snapshot>=0 AND
      regular_price_snapshot>=member_price_snapshot AND
      ((price_basis='regular' AND price=regular_price_snapshot) OR
       (price_basis='member' AND price=member_price_snapshot))))));
-- snapshot_version NULL explicitly means legacy/unknown, not a generated historical SKU fact.
-- family_id_snapshot is an immutable historical identifier, deliberately NOT a live-family FK.
-- Existing product_id remains the SKU FK; do not add a parallel sku_id or rewrite old items.
-- No triggers: append-only snapshot behavior needs repository policy + narrowly scoped privileges.

ALTER TABLE points_redemption_items
 ADD COLUMN offer_version BIGINT UNSIGNED NOT NULL DEFAULT 0;
-- Version 0 is legacy baseline; old writers do not increment it.
-- This column does not make P3's legacy writer/POST SKU-ready or authorize any policy change.

-- Apply the following association-only checkpoint only after proving endpoint types,
-- non-null order_items.id/order_id/product_id, index equivalence and sidecar applicability.
-- It may be deferred until D2-E. Do not add if an equivalent index already exists.
ALTER TABLE order_items
 ADD UNIQUE KEY uq_sku_order_item_identity(id,order_id,product_id);

ALTER TABLE points_redemption_orders
 ADD COLUMN order_item_id {{ORDER_ITEM_ID_TYPE}} NULL,
 ADD UNIQUE KEY uq_sku_redemption_order_item(order_item_id),
 ADD CONSTRAINT fk_sku_redemption_item_identity FOREIGN KEY(order_item_id,order_id,product_id)
   REFERENCES order_items(id,order_id,product_id) ON DELETE RESTRICT;
-- NULL sidecar order_item_id is legacy; future v2 service requires a matching item in the same transaction.
-- Existing points snapshot, debit ID, allocations, grants, request results and 013 order indexes remain intact.
