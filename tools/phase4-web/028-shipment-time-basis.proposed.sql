-- PROPOSAL ONLY. NOT AUTHORIZED FOR EXECUTION.
-- Two ALTER statements; DDL implicitly commits. No rollback/retry/cleanup.
-- Stop services, verify target/privileges and absence of these columns first.
-- Existing timestamps are not converted or labelled UTC: all new flags default NULL.
-- A single row-level flag is insufficient when an old shipment is updated later.
ALTER TABLE cosmetic_e2e_phase4_20261108.orders
  ADD COLUMN shipped_at_basis ENUM('UTC') NULL DEFAULT NULL,
  ADD CONSTRAINT chk_order_shipped_basis CHECK (
    shipped_at_basis IS NULL OR (shipped_at_basis='UTC' AND shipped_at IS NOT NULL)
  ) ENFORCED;

ALTER TABLE cosmetic_e2e_phase4_20261108.shipments
  ADD COLUMN shipped_at_basis ENUM('UTC') NULL DEFAULT NULL,
  ADD COLUMN delivered_at_basis ENUM('UTC') NULL DEFAULT NULL,
  ADD COLUMN status_updated_at_basis ENUM('UTC') NULL DEFAULT NULL,
  ADD CONSTRAINT chk_shipment_shipped_basis CHECK (
    shipped_at_basis IS NULL OR (shipped_at_basis='UTC' AND shipped_at IS NOT NULL)
  ) ENFORCED,
  ADD CONSTRAINT chk_shipment_delivered_basis CHECK (
    delivered_at_basis IS NULL OR (delivered_at_basis='UTC' AND delivered_at IS NOT NULL)
  ) ENFORCED,
  ADD CONSTRAINT chk_shipment_status_basis CHECK (
    status_updated_at_basis IS NULL OR (status_updated_at_basis='UTC' AND status_updated_at IS NOT NULL)
  ) ENFORCED;
