-- REVIEW ONLY; no execution approval. Depends on reviewed 011/012, 021 and complete 022 FK checkpoint.
-- Does not seed offers, map products, duplicate stock, modify ledgers or authorize dual channels.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='D2-E REVIEW ONLY - no migration approval';
ALTER TABLE points_redemption_items
 ADD COLUMN member_limit_unit VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN per_member_limit INT UNSIGNED NULL,
 ADD COLUMN member_limit_scope VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD CONSTRAINT chk_sku_offer_member_limit CHECK(
   (member_limit_unit IS NULL AND per_member_limit IS NULL AND member_limit_scope IS NULL) OR
   (member_limit_unit IS NOT NULL AND member_limit_scope IS NOT NULL AND member_limit_scope='sku_lifetime' AND
    ((member_limit_unit='unlimited' AND per_member_limit IS NULL) OR
     (member_limit_unit IN ('requests','units') AND per_member_limit IS NOT NULL AND per_member_limit>0))));
-- Check actual indexes first; do not add a duplicate of an equivalent covering index.
ALTER TABLE points_redemption_orders
 ADD KEY idx_sku_redemption_member_limit(user_id,product_id,quantity);
-- NULL = unreviewed/blocked, never silently unlimited.
-- 'requests' counts committed sidecars; 'units' sums quantity; neither resets on offer version changes.
-- Unit, scope and limit values require company approval. Existing P3 history is never rewritten.
