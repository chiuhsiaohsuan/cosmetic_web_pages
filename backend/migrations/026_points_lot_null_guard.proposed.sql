-- PREPARED ONLY. Inspect violating rows read-only before authorizing this DDL.
-- Do not auto-edit invalid rows or disable CHECK enforcement.
ALTER TABLE points_lots DROP CHECK chk_points_lot_values,
 ADD CONSTRAINT chk_points_lot_values CHECK (
  points>0 AND (
   (effective_at IS NULL AND expires_at IS NULL) OR
   (effective_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at>effective_at)
  )
 ) ENFORCED;
