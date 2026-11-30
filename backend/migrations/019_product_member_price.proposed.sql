-- Draft only; not executed. Legacy NULL member price means no member discount.
ALTER TABLE products
  ADD COLUMN member_price DECIMAL(12,2) NULL AFTER price,
  ADD CONSTRAINT chk_products_member_price CHECK (member_price IS NULL OR (member_price >= 0 AND member_price <= price));
-- Application needs SELECT and UPDATE(member_price) on products.
-- Keep order_items.price as the immutable charged unit-price snapshot.
