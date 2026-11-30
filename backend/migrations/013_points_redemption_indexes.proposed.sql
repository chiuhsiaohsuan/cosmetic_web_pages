-- DRAFT ONLY. NOT EXECUTED. Follow-up to P3 run 61397441-4c95-416a-bf35-6afb21961f1a.
-- Keep the already-verified 012 unchanged. No backfill, rows, stock, ledger or grants change.
-- Failure evidence: admin points filter EXPLAIN on 33319 estimated 3033 orders,
-- type=ALL, possible_keys=NULL, key=NULL, Extra='Using where; Using filesort'.
-- Revised before the dedicated query-plan run: three distinct access prefixes.
-- payment: points equality + date/id ordering; status suffix covers status/count checks.
-- date: all/cash/ongoing ordering; filter suffixes avoid fetching every base row on OFFSET.
-- status: exact completed/cancelled scopes + ordering, with cash/points filter coverage.
-- No extra (payment,status,date,id) index: the existing three paths can filter the second
-- condition; verify actual rows/cost instead of adding every possible permutation.
-- Preserve idx_orders_user_created and all historical cash/member indexes verbatim.
-- Apply only in the separately authorized new synthetic instance. No FORCE INDEX.
ALTER TABLE orders
 ADD INDEX idx_orders_payment_created (payment_method,created_at,id,order_status),
 ADD INDEX idx_orders_created_filter (created_at,id,payment_method,order_status),
 ADD INDEX idx_orders_status_created (order_status,created_at,id,payment_method);
