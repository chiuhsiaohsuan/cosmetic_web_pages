-- PROPOSED ONLY. Not executed. Review production schema, backups, DDL recovery and grants first.
-- Presentation metadata only. Does not change price, stock, order, fulfillment or points rules.
ALTER TABLE products ADD COLUMN content_layout JSON NULL;
-- Existing rows remain NULL and continue to use specification/storage/usage/notice.
-- Review SELECT/UPDATE privileges for this column before enabling the new editor.
