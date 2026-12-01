-- REVIEW TEMPLATE ONLY. NOT APPLIED. Never execute with --force or remove this guard in-place.
-- Endpoint types must be filled from independently reviewed target metadata in a NEW artifact.
-- Requires reviewed 011/012/021/022/024/025/026/028 and their runtime privileges.
-- No historical backfill, existing order rewrite, shipments rewrite or feature enablement.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall 032 REVIEW ONLY - no execution approval';

CREATE TABLE points_mall_fulfillment (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 policy_version VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 delivery_code VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 envelope JSON NOT NULL,
 shipping_fee INT UNSIGNED NOT NULL,
 fulfillment_status ENUM('pending','shipped','cancelled') NOT NULL DEFAULT 'pending',
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 created_at DATETIME(3) NOT NULL,
 updated_at DATETIME(3) NOT NULL,
 cancelled_at DATETIME(3) NULL,
 PRIMARY KEY(order_id),
 KEY idx_points_mall_fulfillment_state(fulfillment_status,order_id),
 CONSTRAINT fk_points_mall_fulfillment_order FOREIGN KEY(order_id) REFERENCES points_redemption_orders(order_id) ON DELETE RESTRICT,
 CONSTRAINT chk_points_mall_policy CHECK(policy_version='points-mall-shipping-bank-v1'),
 CONSTRAINT chk_points_mall_delivery_fee CHECK(
   (delivery_code='pelican' AND shipping_fee=125) OR
   (delivery_code='post' AND shipping_fee=80) OR
   (delivery_code IN ('seven_eleven','family_mart') AND shipping_fee=60)),
 CONSTRAINT chk_points_mall_envelope CHECK(
   JSON_TYPE(envelope)='OBJECT' AND
   JSON_CONTAINS_PATH(envelope,'all','$.canonicalVersion','$.mode','$.policyVersion','$.deliveryCode','$.shippingFee','$.destination.kind')=1 AND
   JSON_TYPE(JSON_EXTRACT(envelope,'$.canonicalVersion'))='INTEGER' AND
   JSON_TYPE(JSON_EXTRACT(envelope,'$.mode'))='STRING' AND
   JSON_TYPE(JSON_EXTRACT(envelope,'$.policyVersion'))='STRING' AND
   JSON_TYPE(JSON_EXTRACT(envelope,'$.deliveryCode'))='STRING' AND
   JSON_TYPE(JSON_EXTRACT(envelope,'$.shippingFee'))='STRING' AND
   JSON_TYPE(JSON_EXTRACT(envelope,'$.destination.kind'))='STRING' AND
   JSON_EXTRACT(envelope,'$.canonicalVersion')=1 AND
   JSON_UNQUOTE(JSON_EXTRACT(envelope,'$.mode'))='points-mall-shipping-confirmation' AND
   JSON_UNQUOTE(JSON_EXTRACT(envelope,'$.policyVersion'))=policy_version AND
   JSON_UNQUOTE(JSON_EXTRACT(envelope,'$.deliveryCode'))=delivery_code AND
   JSON_UNQUOTE(JSON_EXTRACT(envelope,'$.shippingFee'))=CONCAT(shipping_fee,'.00') AND
   ((delivery_code IN ('pelican','post') AND JSON_UNQUOTE(JSON_EXTRACT(envelope,'$.destination.kind'))='address') OR
    (delivery_code IN ('seven_eleven','family_mart') AND JSON_UNQUOTE(JSON_EXTRACT(envelope,'$.destination.kind'))='store'))),
 CONSTRAINT chk_points_mall_state CHECK(version>0 AND updated_at>=created_at AND
   ((fulfillment_status='cancelled' AND cancelled_at IS NOT NULL AND cancelled_at>=created_at) OR
    (fulfillment_status IN ('pending','shipped') AND cancelled_at IS NULL)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_mall_shipping_receipts (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 amount INT UNSIGNED NOT NULL,
 reference VARCHAR(100) NOT NULL,
 confirmed_by {{USER_ID_TYPE}} NOT NULL,
 bank_received_at DATETIME(3) NOT NULL,
 confirmed_at DATETIME(3) NOT NULL,
 PRIMARY KEY(order_id),
 KEY idx_points_mall_receipt_actor(confirmed_by,confirmed_at,order_id),
 CONSTRAINT fk_points_mall_receipt_order FOREIGN KEY(order_id) REFERENCES points_mall_fulfillment(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_receipt_actor FOREIGN KEY(confirmed_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_points_mall_receipt CHECK(amount>0 AND CHAR_LENGTH(TRIM(reference))>0 AND bank_received_at<=confirmed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_mall_cancellations (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 debit_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 actor_id {{USER_ID_TYPE}} NOT NULL,
 reason VARCHAR(200) NOT NULL,
 restored_points INT UNSIGNED NOT NULL,
 expired_points INT UNSIGNED NOT NULL,
 cancelled_at DATETIME(3) NOT NULL,
 PRIMARY KEY(order_id),
 UNIQUE KEY uq_points_mall_cancel_identity(order_id,debit_txn_id),
 CONSTRAINT fk_points_mall_cancel_order FOREIGN KEY(order_id) REFERENCES points_mall_fulfillment(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_cancel_debit FOREIGN KEY(debit_txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_cancel_actor FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_points_mall_cancel CHECK(CHAR_LENGTH(TRIM(reason))>0 AND restored_points+expired_points>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_mall_cancellation_lots (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 original_debit_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 original_points INT UNSIGNED NOT NULL,
 restored_points INT UNSIGNED NOT NULL,
 expired_points INT UNSIGNED NOT NULL,
 original_expires_at DATETIME(3) NOT NULL,
 reversal_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 expiry_txn_id {{POINTS_TXN_ID_TYPE}} NULL,
 PRIMARY KEY(order_id,lot_id),
 UNIQUE KEY uq_points_mall_cancel_reversal(reversal_txn_id),
 UNIQUE KEY uq_points_mall_cancel_expiry(expiry_txn_id),
 CONSTRAINT fk_points_mall_cancel_lot_parent FOREIGN KEY(order_id,original_debit_txn_id)
   REFERENCES points_mall_cancellations(order_id,debit_txn_id) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_cancel_lot FOREIGN KEY(lot_id) REFERENCES points_lots(id) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_cancel_reversal FOREIGN KEY(reversal_txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_cancel_expiry FOREIGN KEY(expiry_txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT chk_points_mall_cancel_lot CHECK(original_points>0 AND
   ((restored_points=original_points AND expired_points=0 AND expiry_txn_id IS NULL) OR
    (restored_points=0 AND expired_points=original_points AND expiry_txn_id IS NOT NULL)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Cross-table order/user/debit/receipt/amount/state and exact ledger/allocation identity
-- are checked under transaction locks by the adapter; these CHECKs do not enforce joins.
-- Application grants: SELECT/INSERT on receipt/cancellation/lot audit tables; no UPDATE/DELETE.
-- Fulfillment UPDATE only fulfillment_status/version/updated_at/cancelled_at; never envelope or fee.
-- Existing audit append-only protection, inventory grants, signed allocation INSERT,
-- original ledger grants and UTC shipment columns must be independently verified.
