-- PROPOSAL ONLY. Not executed anywhere. Never run against production or existing P3 / 33308-33312
-- acceptance databases. Requires a new, separately approved synthetic schema that already contains
-- users(id INT), products(id INT), orders(id INT) as InnoDB and 010_member_notifications.
-- Syntax is not yet verified on a real server; the first InnoDB acceptance run must do that.
-- No backfill, no scheduler, no triggers that call out. All feature flags default to false.

-- Earn rules (admin console). Content is never edited after creation; a change is a new version.
-- Exactly one rule may be active at a time (active_slot UNIQUE).
CREATE TABLE points_rules (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 name VARCHAR(100) NOT NULL,
 status ENUM('draft','active','retired') NOT NULL DEFAULT 'draft',
 earn_points INT UNSIGNED NOT NULL,
 per_amount INT UNSIGNED NOT NULL,
 min_order_amount INT UNSIGNED NOT NULL DEFAULT 0,
 grant_event ENUM('payment_confirmed','order_completed') NOT NULL,
 maturity_days SMALLINT UNSIGNED NOT NULL DEFAULT 0,
 created_by INT NOT NULL,
 created_at DATETIME(3) NOT NULL,
 activated_at DATETIME(3) NULL,
 retired_at DATETIME(3) NULL,
 active_slot TINYINT GENERATED ALWAYS AS (IF(status='active',1,NULL)) STORED,
 PRIMARY KEY (id),
 UNIQUE KEY uq_points_rule_active (active_slot),
 CONSTRAINT fk_points_rule_actor FOREIGN KEY (created_by) REFERENCES users(id),
 CHECK (earn_points > 0 AND per_amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One batch (lot) per earn / grant. points never change. A lot is pending until effective_at is
-- set; expires_at is set at the same moment (effective_at + 12 calendar months, Asia/Taipei).
-- Remaining balance = points - SUM(points_allocations.points).
CREATE TABLE points_lots (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 user_id INT NOT NULL,
 source_type ENUM('order_earn','admin_grant') NOT NULL,
 source_ref VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 rule_id BIGINT UNSIGNED NULL,
 points INT UNSIGNED NOT NULL,
 matures_at DATETIME(3) NOT NULL,
 effective_at DATETIME(3) NULL,
 expires_at DATETIME(3) NULL,
 voided_at DATETIME(3) NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY (id),
 UNIQUE KEY uq_points_lot_source (source_type,source_ref),
 KEY idx_points_lot_fefo (user_id,expires_at,id),
 KEY idx_points_lot_due (effective_at,matures_at),
 KEY idx_points_lot_expiry (expires_at,id),
 CONSTRAINT fk_points_lot_user FOREIGN KEY (user_id) REFERENCES users(id),
 CONSTRAINT fk_points_lot_rule FOREIGN KEY (rule_id) REFERENCES points_rules(id),
 CHECK (points > 0),
 CHECK ((effective_at IS NULL AND expires_at IS NULL) OR (effective_at IS NOT NULL AND expires_at > effective_at))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Append-only ledger. idem_key is the sole duplicate guard: a replay returns the stored row and a
-- different request_hash under the same key is a conflict, never a second posting.
-- 'reversal' is reserved; no code path may write it until the refund / return policy is decided.
CREATE TABLE points_transactions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 user_id INT NOT NULL,
 type ENUM('earn','activate','redeem','expire','revoke','adjust','reversal') NOT NULL,
 pending_delta INT NOT NULL DEFAULT 0,
 available_delta INT NOT NULL DEFAULT 0,
 debt_delta INT NOT NULL DEFAULT 0,
 lot_id BIGINT UNSIGNED NULL,
 order_id INT NULL,
 idem_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 reason VARCHAR(200) NULL,
 actor_user_id INT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY (id),
 UNIQUE KEY uq_points_txn_idem (idem_key),
 KEY idx_points_txn_user (user_id,id),
 KEY idx_points_txn_order (order_id),
 CONSTRAINT fk_points_txn_user FOREIGN KEY (user_id) REFERENCES users(id),
 CONSTRAINT fk_points_txn_lot FOREIGN KEY (lot_id) REFERENCES points_lots(id),
 CONSTRAINT fk_points_txn_order FOREIGN KEY (order_id) REFERENCES orders(id),
 CONSTRAINT fk_points_txn_actor FOREIGN KEY (actor_user_id) REFERENCES users(id),
 CHECK (type <> 'earn' OR (pending_delta > 0 AND available_delta = 0)),
 CHECK (type <> 'activate' OR (pending_delta < 0 AND available_delta = -pending_delta)),
 CHECK (type <> 'redeem' OR (available_delta < 0 AND pending_delta = 0 AND debt_delta = 0)),
 CHECK (type <> 'expire' OR (available_delta < 0 AND pending_delta = 0 AND debt_delta = 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Which lots a debit consumed (FEFO). Signed so a future approved reversal can be a new
-- negative row; rows are never edited. (txn_id,lot_id) is unique.
CREATE TABLE points_allocations (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 txn_id BIGINT UNSIGNED NOT NULL,
 lot_id BIGINT UNSIGNED NOT NULL,
 points INT NOT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY (id),
 UNIQUE KEY uq_points_alloc (txn_id,lot_id),
 KEY idx_points_alloc_lot (lot_id),
 CONSTRAINT fk_points_alloc_txn FOREIGN KEY (txn_id) REFERENCES points_transactions(id),
 CONSTRAINT fk_points_alloc_lot FOREIGN KEY (lot_id) REFERENCES points_lots(id),
 CHECK (points <> 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Balance cache and lock anchor. Every posting locks this row first (after the users row), so
-- postings for one member are serialized. It is verified against the ledger, never trusted.
CREATE TABLE points_accounts (
 user_id INT NOT NULL,
 pending_points INT UNSIGNED NOT NULL DEFAULT 0,
 available_points INT UNSIGNED NOT NULL DEFAULT 0,
 debt_points INT UNSIGNED NOT NULL DEFAULT 0,
 version BIGINT UNSIGNED NOT NULL DEFAULT 0,
 updated_at DATETIME(3) NOT NULL,
 PRIMARY KEY (user_id),
 CONSTRAINT fk_points_account_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Redeemable products. Stock is NOT stored here: products.stock stays the single source.
-- v1 redemption is one product line per order, so shipping is a single product-level setting.
-- shipping_mode 'restricted' means "not redeemable online" until special delivery limits are defined.
CREATE TABLE points_redemption_items (
 product_id INT NOT NULL,
 points_cost INT UNSIGNED NOT NULL,
 status ENUM('draft','active','paused') NOT NULL DEFAULT 'draft',
 per_order_limit SMALLINT UNSIGNED NOT NULL DEFAULT 1,
 shipping_mode ENUM('free','fixed','threshold_free','restricted') NOT NULL DEFAULT 'restricted',
 shipping_fee INT UNSIGNED NULL,
 free_shipping_min_points INT UNSIGNED NULL,
 starts_at DATETIME(3) NULL,
 ends_at DATETIME(3) NULL,
 updated_by INT NOT NULL,
 updated_at DATETIME(3) NOT NULL,
 PRIMARY KEY (product_id),
 CONSTRAINT fk_points_item_product FOREIGN KEY (product_id) REFERENCES products(id),
 CONSTRAINT fk_points_item_actor FOREIGN KEY (updated_by) REFERENCES users(id),
 CHECK (points_cost > 0 AND per_order_limit > 0),
 CHECK ((shipping_mode IN ('fixed','threshold_free')) = (shipping_fee IS NOT NULL)),
 CHECK ((shipping_mode = 'threshold_free') = (free_shipping_min_points IS NOT NULL)),
 CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Redemption order sidecar. The normal orders row carries the shipping fee as total_amount with
-- payment_method 'bank_transfer' (cash on delivery is not offered). Points deduction and
-- shipping-fee payment are separate facts: debit_txn_id vs shipping_payment_status.
-- Item/fee values are snapshots so later admin edits never change a placed order.
CREATE TABLE points_redemption_orders (
 order_id INT NOT NULL,
 user_id INT NOT NULL,
 product_id INT NOT NULL,
 quantity INT NOT NULL,
 points_each INT UNSIGNED NOT NULL,
 points_spent INT UNSIGNED NOT NULL,
 shipping_mode ENUM('free','fixed','threshold_free') NOT NULL,
 shipping_fee INT UNSIGNED NOT NULL,
 shipping_payment_status ENUM('not_required','unpaid','paid') NOT NULL,
 debit_txn_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY (order_id),
 UNIQUE KEY uq_points_redemption_debit (debit_txn_id),
 KEY idx_points_redemption_user (user_id,order_id),
 CONSTRAINT fk_points_redemption_order FOREIGN KEY (order_id) REFERENCES orders(id),
 CONSTRAINT fk_points_redemption_user FOREIGN KEY (user_id) REFERENCES users(id),
 CONSTRAINT fk_points_redemption_product FOREIGN KEY (product_id) REFERENCES products(id),
 CONSTRAINT fk_points_redemption_txn FOREIGN KEY (debit_txn_id) REFERENCES points_transactions(id),
 CHECK (quantity > 0 AND points_spent = points_each * quantity),
 CHECK ((shipping_fee = 0) = (shipping_payment_status = 'not_required'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Admin change audit (rules, items, manual grant / revoke). Hashes only, no personal data.
CREATE TABLE points_admin_audit (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 actor_user_id INT NOT NULL,
 action VARCHAR(40) NOT NULL,
 target_type VARCHAR(30) NOT NULL,
 target_ref VARCHAR(64) NOT NULL,
 before_hash CHAR(64) NULL,
 after_hash CHAR(64) NULL,
 reason VARCHAR(200) NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY (id),
 KEY idx_points_audit_target (target_type,target_ref,id),
 CONSTRAINT fk_points_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Immutability enforced in the database, independent of application code. Single-statement
-- triggers only (no DELIMITER needed). Lots: identity columns are pinned and the activation /
-- void timestamps are write-once.
CREATE TRIGGER trg_points_lot_pin BEFORE UPDATE ON points_lots FOR EACH ROW SET
 NEW.user_id=OLD.user_id,NEW.source_type=OLD.source_type,NEW.source_ref=OLD.source_ref,
 NEW.rule_id=OLD.rule_id,NEW.points=OLD.points,NEW.matures_at=OLD.matures_at,
 NEW.created_at=OLD.created_at,NEW.effective_at=COALESCE(OLD.effective_at,NEW.effective_at),
 NEW.expires_at=COALESCE(OLD.expires_at,NEW.expires_at),NEW.voided_at=COALESCE(OLD.voided_at,NEW.voided_at);
CREATE TRIGGER trg_points_txn_no_update BEFORE UPDATE ON points_transactions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points ledger is append-only';
CREATE TRIGGER trg_points_txn_no_delete BEFORE DELETE ON points_transactions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points ledger is append-only';
CREATE TRIGGER trg_points_alloc_no_update BEFORE UPDATE ON points_allocations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points allocations are append-only';
CREATE TRIGGER trg_points_alloc_no_delete BEFORE DELETE ON points_allocations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points allocations are append-only';
CREATE TRIGGER trg_points_audit_no_update BEFORE UPDATE ON points_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points audit is append-only';
CREATE TRIGGER trg_points_audit_no_delete BEFORE DELETE ON points_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points audit is append-only';

-- Application account (no DELETE, no DDL, no GRANT OPTION anywhere):
--   points_rules:             SELECT, INSERT, UPDATE(status, activated_at, retired_at)
--   points_lots:              SELECT, INSERT, UPDATE(effective_at, expires_at, voided_at)
--   points_transactions:      SELECT, INSERT
--   points_allocations:       SELECT, INSERT
--   points_accounts:          SELECT, INSERT, UPDATE(pending_points, available_points, debt_points, version, updated_at)
--   points_redemption_items:  SELECT, INSERT, UPDATE(points_cost, status, per_order_limit, shipping_mode,
--                             shipping_fee, free_shipping_min_points, starts_at, ends_at, updated_by, updated_at)
--   points_redemption_orders: SELECT, INSERT, UPDATE(shipping_payment_status)
--   points_admin_audit:       SELECT, INSERT
--   plus existing grants on users / products / orders / order_items / order_requests / shipments.
-- Read-only account: SELECT on the points tables only.
-- Every posting runs in ONE transaction on ONE connection with the source event, locking in this
-- order: order_requests row -> users row -> points_accounts row -> products (by id) -> lots (FEFO order).
