-- DRAFT ONLY. Not executed. Requires 008 address snapshots and 011 points schema.
-- Do not apply to existing acceptance instances, historical P3 data or production.
-- Review actual SHOW CREATE TABLE / backup first. No new stock/order/ledger table.
ALTER TABLE orders MODIFY COLUMN payment_method ENUM('bank_transfer','cash_on_delivery','points') NOT NULL DEFAULT 'bank_transfer';
-- API free_over_points maps to the existing persisted threshold_free value. No enum,
-- CHECK or existing row rewrite is necessary; readers accept that legacy alias.
-- Redemption execution in this phase supports only free; other modes fail closed.
ALTER TABLE points_redemption_orders ADD COLUMN product_name_snapshot VARCHAR(255) NULL;
-- Nullable only for legacy rows; every P3 service INSERT requires a nonempty snapshot.
-- Existing orders already own receiver/address/delivery snapshots; sidecar already owns
-- quantity, points_each/points_spent, debit_txn_id, shipping mode/fee/payment status.
-- order_requests owns member-scoped idempotency + result_json; points_allocations owns FEFO.
-- Future cancellation/compensation must append ledger/audit records, never overwrite them.
