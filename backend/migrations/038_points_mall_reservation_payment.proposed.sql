-- REVIEW-ONLY CANDIDATE. Never execute, force, or remove this first-statement guard.
-- Depends on reviewed 011, 021, 022, 025, 032, 034, 035 and 036 definitions.
-- Endpoint types below are copied from those SQL definitions and fresh-install-001.sql;
-- before approval, verify every referenced column type/index and all CHECK/trigger metadata
-- in the exact isolated target. Stop on any mismatch or pre-existing invalid row.
-- No backfill, runner authorization, feature enablement, external sender or DML is included.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall reservation/payment REVIEW ONLY - no execution approval';

-- Harden the nullable lot expiry check from 011. The original CHECK can evaluate UNKNOWN
-- when effective_at is set and expires_at is NULL; MySQL accepts UNKNOWN CHECK results.
-- This additional named CHECK rejects that state without rewriting existing rows.
ALTER TABLE points_lots
 ADD CONSTRAINT chk_points_lot_expiry_strict CHECK(
   (effective_at IS NULL AND expires_at IS NULL) OR
   (effective_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at>effective_at));

-- payments already stores payer name, account_last5, amount, status and each report attempt.
-- Keep it as the report source; add millisecond-precision mall facts and a report-kind key.
-- payer_name becomes optional for mall reports only: the CHECK below keeps it NOT NULL for
-- order_payment rows so legacy payment behaviour is unchanged. Every report is a new row;
-- the pin trigger below makes a submitted report immutable, so a rejected report is never reused.
ALTER TABLE payments
 MODIFY COLUMN payer_name VARCHAR(200) NULL,
 ADD COLUMN payment_kind ENUM('order_payment','points_mall_shipping') NOT NULL DEFAULT 'order_payment',
 ADD COLUMN mall_submitted_at DATETIME(3) NULL,
 ADD COLUMN mall_transfer_at DATETIME(3) NULL,
 ADD COLUMN mall_review_due_at DATETIME(3) NULL,
 ADD UNIQUE KEY uq_payments_id_order_kind(id,order_id,payment_kind),
 ADD KEY idx_payments_mall_review(payment_kind,status,mall_review_due_at,id),
 ADD CONSTRAINT chk_payments_mall_report CHECK(
   (payment_kind='order_payment' AND payer_name IS NOT NULL AND mall_submitted_at IS NULL AND
     mall_transfer_at IS NULL AND mall_review_due_at IS NULL) OR
   (payment_kind='points_mall_shipping' AND
     (payer_name IS NULL OR CHAR_LENGTH(TRIM(payer_name))>0) AND mall_submitted_at IS NOT NULL AND
     mall_transfer_at IS NOT NULL AND mall_review_due_at IS NOT NULL AND amount>0 AND
     account_last5 IS NOT NULL AND account_last5 REGEXP '^[0-9]{5}$' AND
     mall_review_due_at>mall_submitted_at));

-- Preserve existing debited sidecars as legacy rows. New reservations have no debit until
-- successful bank verification (or, for free shipping, until the same-transaction debit);
-- payment state and due time live on this existing sidecar.
-- Multi-SKU: a non-legacy sidecar is the ORDER-level identity. Its single-product columns
-- (product_id, quantity, points_each, order_item_id) become NULL and the order_items rows plus
-- one points_mall_stock_holds row per item carry the lines; points_spent is the order total and
-- is bound to the point hold by FK below. Legacy rows keep the original single-product contract.
ALTER TABLE points_redemption_orders
 MODIFY COLUMN debit_txn_id BIGINT UNSIGNED NULL,
 MODIFY COLUMN product_id INT NULL,
 MODIFY COLUMN quantity INT NULL,
 MODIFY COLUMN points_each INT UNSIGNED NULL,
 DROP CHECK chk_points_redemption_values,
 ADD COLUMN payment_due_at DATETIME(3) NULL,
 ADD COLUMN payment_state ENUM('legacy','awaiting_payment','awaiting_review','paid','cancelled','expired',
   'no_payment_required','reserving_no_payment') NOT NULL DEFAULT 'legacy',
 ADD COLUMN active_payment_id INT NULL,
 ADD COLUMN active_payment_kind ENUM('order_payment','points_mall_shipping') NULL,
 ADD UNIQUE KEY uq_points_redemption_order_owner(order_id,user_id),
 ADD UNIQUE KEY uq_points_redemption_owner_debit(order_id,user_id,debit_txn_id),
 ADD UNIQUE KEY uq_points_redemption_owner_points(order_id,user_id,points_spent),
 ADD CONSTRAINT chk_points_redemption_values_v2 CHECK(
   (payment_state='legacy' AND product_id IS NOT NULL AND quantity IS NOT NULL AND quantity>0 AND
     points_each IS NOT NULL AND points_spent=points_each*quantity) OR
   (payment_state<>'legacy' AND product_id IS NULL AND quantity IS NULL AND points_each IS NULL AND
     order_item_id IS NULL AND points_spent>0)),
 ADD KEY idx_points_redemption_payment_due(payment_state,payment_due_at,order_id),
 ADD KEY idx_points_redemption_active_payment(payment_state,active_payment_id,order_id),
 ADD KEY idx_points_redemption_active_payment_fk(active_payment_id,order_id,active_payment_kind),
 ADD CONSTRAINT chk_points_redemption_payment_state CHECK(
   (payment_state='legacy' AND payment_due_at IS NULL AND active_payment_id IS NULL AND
     active_payment_kind IS NULL AND debit_txn_id IS NOT NULL) OR
   (payment_state='awaiting_payment' AND shipping_fee>0 AND payment_due_at IS NOT NULL AND
     payment_due_at=DATE_ADD(created_at,INTERVAL 24 HOUR) AND active_payment_id IS NULL AND
     active_payment_kind IS NULL AND
     debit_txn_id IS NULL AND shipping_payment_status='unpaid') OR
   (payment_state='awaiting_review' AND shipping_fee>0 AND payment_due_at IS NOT NULL AND
     payment_due_at=DATE_ADD(created_at,INTERVAL 24 HOUR) AND active_payment_id IS NOT NULL AND
     active_payment_kind='points_mall_shipping' AND
     debit_txn_id IS NULL AND shipping_payment_status='unpaid') OR
   (payment_state='reserving_no_payment' AND shipping_fee=0 AND shipping_payment_status='not_required' AND
     shipping_mode IN ('free','threshold_free') AND payment_due_at IS NULL AND active_payment_id IS NULL AND
     active_payment_kind IS NULL AND debit_txn_id IS NULL) OR
   (payment_state='no_payment_required' AND shipping_fee=0 AND shipping_payment_status='not_required' AND
     shipping_mode IN ('free','threshold_free') AND payment_due_at IS NULL AND active_payment_id IS NULL AND
     active_payment_kind IS NULL AND debit_txn_id IS NOT NULL) OR
   (payment_state='paid' AND shipping_fee>0 AND payment_due_at IS NOT NULL AND
     payment_due_at=DATE_ADD(created_at,INTERVAL 24 HOUR) AND active_payment_id IS NOT NULL AND
     active_payment_kind='points_mall_shipping' AND
     debit_txn_id IS NOT NULL AND shipping_payment_status='paid') OR
   (payment_state IN ('cancelled','expired') AND shipping_fee>0 AND payment_due_at IS NOT NULL AND
     payment_due_at=DATE_ADD(created_at,INTERVAL 24 HOUR) AND active_payment_id IS NULL AND
     active_payment_kind IS NULL AND
     debit_txn_id IS NULL AND shipping_payment_status='unpaid')),
 ADD CONSTRAINT fk_points_redemption_active_payment
   FOREIGN KEY(active_payment_id,order_id,active_payment_kind)
   REFERENCES payments(id,order_id,payment_kind) ON DELETE RESTRICT;

-- Bind every point hold to its redemption owner and points total. The hold service creates the
-- debit itself (hold-store consume), so the hold row cannot reference a sidecar debit that does
-- not exist yet. The sidecar debit is bound afterwards by trg_points_redemption_bind_debit,
-- which requires a consumed hold with exactly that debit; stock holds then reference the hold.
ALTER TABLE points_mall_point_holds
 ADD UNIQUE KEY uq_mall_point_hold_owner_debit(order_id,user_id,debit_txn_id),
 ADD CONSTRAINT fk_mall_point_hold_redemption_owner
   FOREIGN KEY(order_id,user_id) REFERENCES points_redemption_orders(order_id,user_id) ON DELETE RESTRICT,
 ADD CONSTRAINT fk_mall_point_hold_redemption_points
   FOREIGN KEY(order_id,user_id,points)
   REFERENCES points_redemption_orders(order_id,user_id,points_spent) ON DELETE RESTRICT;

-- The release event is order-level; every item's own release movement stays on its stock hold.
-- A nullable release_order_id makes the composite FK apply (MATCH SIMPLE) only to released rows.
-- 022 supplies uq_sku_order_item_identity(id,order_id,product_id). This FK proves that the
-- stock reservation's item belongs to the same order and product, not merely that the IDs exist.
-- A consumed stock hold records the point debit but never emits a second stock decrement.
-- debit_txn_id is nullable: the composite debit FK is skipped while it is NULL, and the
-- state CHECK (consumed <=> debit NOT NULL) is what makes that safe. The DB cannot prove the
-- debit is a 'redeem' of this order, allocation totals, that every item of the order is
-- consumed/released together, or that quantity equals order_items.quantity; the service must
-- verify these in the same transaction.
ALTER TABLE points_mall_stock_holds
 ADD KEY idx_mall_stock_hold_item_identity(order_item_id,order_id,product_id),
 ADD KEY idx_mall_stock_hold_debit_identity(order_id,user_id,debit_txn_id),
 ADD CONSTRAINT fk_mall_stock_hold_item_identity
   FOREIGN KEY(order_item_id,order_id,product_id)
   REFERENCES order_items(id,order_id,product_id) ON DELETE RESTRICT,
 ADD CONSTRAINT fk_mall_stock_hold_debit_identity
   FOREIGN KEY(order_id,user_id,debit_txn_id)
   REFERENCES points_mall_point_holds(order_id,user_id,debit_txn_id) ON DELETE RESTRICT,
 ADD CONSTRAINT fk_mall_stock_hold_release_event
   FOREIGN KEY(release_order_id,user_id)
   REFERENCES points_mall_hold_release_events(order_id,user_id) ON DELETE RESTRICT;

-- One immutable row per selected year and report. The composite FK pins the exact approved
-- selection event; digest and deadline are recomputed by points-mall-calendar-snapshot.js.
CREATE TABLE points_mall_payment_calendar_snapshots (
 payment_id INT NOT NULL,
 order_id INT NOT NULL,
 payment_kind ENUM('order_payment','points_mall_shipping') NOT NULL DEFAULT 'points_mall_shipping',
 calendar_year SMALLINT UNSIGNED NOT NULL,
 revision BIGINT UNSIGNED NOT NULL,
 version_id BIGINT UNSIGNED NOT NULL,
 PRIMARY KEY(payment_id,calendar_year),
 KEY idx_points_mall_payment_calendar_payment(payment_id,order_id,payment_kind),
 KEY idx_points_mall_payment_calendar_event(calendar_year,revision,version_id),
 CONSTRAINT fk_points_mall_payment_calendar_payment
   FOREIGN KEY(payment_id,order_id,payment_kind)
   REFERENCES payments(id,order_id,payment_kind) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_payment_calendar_event
   FOREIGN KEY(calendar_year,revision,version_id)
   REFERENCES points_mall_calendar_selection_events(calendar_year,revision,version_id) ON DELETE RESTRICT,
 CONSTRAINT chk_points_mall_payment_calendar_year
   CHECK(payment_kind='points_mall_shipping' AND calendar_year BETWEEN 2000 AND 9998 AND revision>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Append-only timeline for report, confirmation/rejection, overdue alert and no-debit release.
-- order_requests remains the command idempotency/result store; event_key deduplicates each event.
CREATE TABLE points_mall_payment_events (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 order_id INT NOT NULL,
 payment_id INT NULL,
 payment_kind ENUM('order_payment','points_mall_shipping') NOT NULL DEFAULT 'points_mall_shipping',
 event_type ENUM('report_submitted','payment_confirmed','report_rejected',
   'review_overdue_alerted','reservation_cancelled','payment_expired') NOT NULL,
 actor_user_id INT NULL,
 event_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 reason VARCHAR(200) NULL,
 occurred_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id),
 UNIQUE KEY uq_points_mall_payment_event_key(event_key),
 UNIQUE KEY uq_points_mall_payment_event_payment_type(payment_id,event_type),
 KEY idx_points_mall_payment_event_order(order_id,occurred_at,id),
 KEY idx_points_mall_payment_event_payment(payment_id,order_id,payment_kind),
 KEY idx_points_mall_payment_event_actor(actor_user_id,occurred_at,id),
 CONSTRAINT fk_points_mall_payment_event_order
   FOREIGN KEY(order_id) REFERENCES points_redemption_orders(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_payment_event_payment
   FOREIGN KEY(payment_id,order_id,payment_kind)
   REFERENCES payments(id,order_id,payment_kind) ON DELETE RESTRICT,
 CONSTRAINT fk_points_mall_payment_event_actor
   FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_points_mall_payment_event_identity CHECK(
   (payment_kind='points_mall_shipping' AND
    ((event_type IN ('report_submitted','payment_confirmed','report_rejected') AND
     payment_id IS NOT NULL AND actor_user_id IS NOT NULL) OR
   (event_type='review_overdue_alerted' AND payment_id IS NOT NULL AND actor_user_id IS NULL) OR
    (event_type='reservation_cancelled' AND payment_id IS NULL AND actor_user_id IS NOT NULL) OR
    (event_type='payment_expired' AND payment_id IS NULL AND actor_user_id IS NULL)))),
 CONSTRAINT chk_points_mall_payment_event_reason CHECK(
   (event_type IN ('report_rejected','reservation_cancelled') AND
     reason IS NOT NULL AND CHAR_LENGTH(TRIM(reason))>0) OR
   (event_type NOT IN ('report_rejected','reservation_cancelled') AND reason IS NULL)),
 CONSTRAINT chk_points_mall_payment_event_key CHECK(event_key REGEXP '^[a-f0-9]{64}$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A single report alert per payment is enforced by uq_points_mall_payment_event_payment_type.
-- The overdue alert is in-site only: the same transaction inserts one existing member_notifications
-- row per administrator (category 'payment', kind 'points_mall_review_overdue', reference_id=payment_id,
-- event_key=sha256 of payment id + administrator id; uq_member_notification_event dedupes).
-- commerce_notifications (external outbox) is deliberately not used; no parallel table is created.
CREATE TRIGGER trg_points_mall_payment_event_no_update BEFORE UPDATE ON points_mall_payment_events
 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment events are append-only';
CREATE TRIGGER trg_points_mall_payment_event_no_delete BEFORE DELETE ON points_mall_payment_events
 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment events are append-only';
CREATE TRIGGER trg_points_mall_calendar_snapshot_no_update BEFORE UPDATE ON points_mall_payment_calendar_snapshots
 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment calendar snapshots are immutable';
CREATE TRIGGER trg_points_mall_calendar_snapshot_no_delete BEFORE DELETE ON points_mall_payment_calendar_snapshots
 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment calendar snapshots are immutable';

-- Existing 036 release events and 035 hold states are the no-debit cancellation evidence.
-- These guards allow only active -> consumed/released once and prohibit deleting a hold.
DELIMITER $$
CREATE TRIGGER trg_mall_point_hold_transition BEFORE UPDATE ON points_mall_point_holds
FOR EACH ROW
BEGIN
 IF OLD.state<>'active' OR NEW.state NOT IN ('consumed','released') OR
    NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.user_id <=> OLD.user_id) OR
    NOT (NEW.points <=> OLD.points) OR NOT (NEW.created_at <=> OLD.created_at) OR
    OLD.finalized_at IS NOT NULL OR OLD.debit_txn_id IS NOT NULL OR
    NEW.finalized_at IS NULL OR NEW.finalized_at<OLD.created_at OR
    (NEW.state='consumed' AND NEW.debit_txn_id IS NULL) OR
    (NEW.state='released' AND NEW.debit_txn_id IS NOT NULL) THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid mall point hold transition';
 END IF;
END$$
CREATE TRIGGER trg_mall_point_hold_no_delete BEFORE DELETE ON points_mall_point_holds
FOR EACH ROW
BEGIN
 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall point holds cannot be deleted';
END$$
CREATE TRIGGER trg_mall_stock_hold_transition BEFORE UPDATE ON points_mall_stock_holds
FOR EACH ROW
BEGIN
 IF OLD.state<>'active' OR NEW.state NOT IN ('consumed','released') OR
    NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.user_id <=> OLD.user_id) OR
    NOT (NEW.order_item_id <=> OLD.order_item_id) OR NOT (NEW.product_id <=> OLD.product_id) OR
    NOT (NEW.quantity <=> OLD.quantity) OR NOT (NEW.hold_movement_id <=> OLD.hold_movement_id) OR
    NOT (NEW.created_at <=> OLD.created_at) OR
    OLD.finalized_at IS NOT NULL OR OLD.release_movement_id IS NOT NULL OR OLD.release_order_id IS NOT NULL OR OLD.debit_txn_id IS NOT NULL OR
    NEW.finalized_at IS NULL OR NEW.finalized_at<OLD.created_at OR
    (NEW.state='consumed' AND (NEW.release_movement_id IS NOT NULL OR NEW.release_order_id IS NOT NULL OR NEW.debit_txn_id IS NULL)) OR
    (NEW.state='released' AND (NEW.release_movement_id IS NULL OR NEW.release_order_id IS NULL OR NEW.debit_txn_id IS NOT NULL)) THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid mall stock hold transition';
 END IF;
END$$
CREATE TRIGGER trg_mall_stock_hold_no_delete BEFORE DELETE ON points_mall_stock_holds
FOR EACH ROW
BEGIN
 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall stock holds cannot be deleted';
END$$
CREATE TRIGGER trg_points_redemption_bind_debit BEFORE UPDATE ON points_redemption_orders
FOR EACH ROW
BEGIN
 IF (OLD.payment_state='legacy' AND NEW.payment_state<>'legacy') OR
    (OLD.payment_state<>'legacy' AND NEW.payment_state='legacy') OR
    (OLD.payment_state<>'legacy' AND
      (NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.user_id <=> OLD.user_id) OR
       NOT (NEW.shipping_fee <=> OLD.shipping_fee) OR NOT (NEW.points_spent <=> OLD.points_spent) OR
       NOT (NEW.created_at <=> OLD.created_at) OR NOT (NEW.payment_due_at <=> OLD.payment_due_at))) OR
    (OLD.payment_state<>'legacy' AND OLD.debit_txn_id IS NOT NULL AND NOT (NEW.debit_txn_id <=> OLD.debit_txn_id)) OR
    (OLD.payment_state<>'legacy' AND OLD.debit_txn_id IS NULL AND NEW.debit_txn_id IS NOT NULL AND
      NOT EXISTS (SELECT 1 FROM points_mall_point_holds h WHERE h.order_id=NEW.order_id AND
        h.user_id=NEW.user_id AND h.state='consumed' AND h.debit_txn_id=NEW.debit_txn_id)) OR
    (OLD.payment_state='reserving_no_payment' AND NEW.payment_state NOT IN ('reserving_no_payment','no_payment_required')) OR
    (NEW.payment_state='reserving_no_payment' AND OLD.payment_state<>'reserving_no_payment') THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid mall redemption sidecar transition';
 END IF;
END$$
CREATE TRIGGER trg_points_mall_payment_report_insert_guard BEFORE INSERT ON payments
FOR EACH ROW
BEGIN
 DECLARE v_state VARCHAR(30);
 DECLARE v_due DATETIME(3);
 DECLARE v_fee INT UNSIGNED;
 IF NEW.payment_kind='points_mall_shipping' THEN
   SET v_state=(SELECT payment_state FROM points_redemption_orders WHERE order_id=NEW.order_id);
   SET v_due=(SELECT payment_due_at FROM points_redemption_orders WHERE order_id=NEW.order_id);
   SET v_fee=(SELECT shipping_fee FROM points_redemption_orders WHERE order_id=NEW.order_id);
   -- Free-shipping (no_payment_required), awaiting_review, paid, cancelled and expired orders
   -- cannot accept a report. A resubmission after rejection is accepted only before the original
   -- 24-hour deadline, which is never reset because payment_due_at is pinned by the sidecar CHECK.
   IF v_state IS NULL OR v_state<>'awaiting_payment' OR v_due IS NULL OR v_fee IS NULL OR
      NEW.mall_submitted_at>=v_due OR NEW.amount<>v_fee THEN
     SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment report not accepted for this order';
   END IF;
 END IF;
END$$
CREATE TRIGGER trg_points_mall_payment_report_pin BEFORE UPDATE ON payments
FOR EACH ROW
BEGIN
 IF (OLD.payment_kind='points_mall_shipping' OR NEW.payment_kind='points_mall_shipping') AND
    (NOT (NEW.payment_kind <=> OLD.payment_kind) OR
     NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.payer_name <=> OLD.payer_name) OR
     NOT (NEW.account_last5 <=> OLD.account_last5) OR NOT (NEW.amount <=> OLD.amount) OR
     NOT (NEW.submitted_at <=> OLD.submitted_at) OR
     NOT (NEW.mall_submitted_at <=> OLD.mall_submitted_at) OR
     NOT (NEW.mall_transfer_at <=> OLD.mall_transfer_at) OR
     NOT (NEW.mall_review_due_at <=> OLD.mall_review_due_at)) THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment report facts are immutable';
 END IF;
END$$
CREATE TRIGGER trg_points_mall_payment_report_no_delete BEFORE DELETE ON payments
FOR EACH ROW
BEGIN
 IF OLD.payment_kind='points_mall_shipping' THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment reports cannot be deleted';
 END IF;
END$$
DELIMITER ;

-- 036 currently permits UNKNOWN for a NULL refund_recovery_txn_id in this CHECK.
-- This additive CHECK makes every nullable branch explicit; it does not replace the original.
ALTER TABLE points_mall_release_allocation_reversals
 ADD CONSTRAINT chk_mall_release_reversal_kind_strict CHECK(
   points BETWEEN 1 AND 2147483647 AND
   ((reversal_kind='refund_recovery' AND debt_part_id IS NULL AND
     refund_recovery_txn_id IS NOT NULL AND refund_recovery_txn_id=source_txn_id AND substitute_id IS NULL) OR
    (reversal_kind='debt_settlement' AND debt_part_id IS NOT NULL AND
     refund_recovery_txn_id IS NULL AND substitute_id IS NULL) OR
    (reversal_kind='substitute_recovery' AND debt_part_id IS NULL AND
     refund_recovery_txn_id IS NULL AND substitute_id IS NOT NULL)));

-- A redeemed debt part is aggregate in 036 today. Preserve the exact source allocations that
-- created it so later settlement/release reversals cannot infer origin from account totals.
ALTER TABLE points_mall_refund_evaluations
 ADD UNIQUE KEY uq_mall_refund_evaluation_owner_source(refund_id,user_id,source_lot_id);
ALTER TABLE points_mall_refund_debt_parts
 ADD UNIQUE KEY uq_mall_debt_part_refund_kind_id(refund_id,kind,id);
ALTER TABLE points_transactions
 ADD UNIQUE KEY uq_points_txn_source_identity(id,user_id,type);

CREATE TABLE points_mall_refund_debt_sources (
 refund_id BIGINT UNSIGNED NOT NULL,
 user_id INT NOT NULL,
 source_lot_id BIGINT UNSIGNED NOT NULL,
 debt_part_id BIGINT UNSIGNED NOT NULL,
 debt_kind ENUM('redeemed','reserved') NOT NULL DEFAULT 'redeemed',
 source_txn_id BIGINT UNSIGNED NOT NULL,
 source_type ENUM('earn','activate','redeem','expire','revoke','adjust','reversal') NOT NULL DEFAULT 'redeem',
 points INT UNSIGNED NOT NULL,
 PRIMARY KEY(refund_id,debt_part_id,source_txn_id,source_lot_id),
 KEY idx_mall_refund_debt_source_part(refund_id,debt_kind,debt_part_id),
 KEY idx_mall_refund_debt_source_evaluation(refund_id,user_id,source_lot_id),
 KEY idx_mall_refund_debt_source_txn(source_txn_id,user_id,source_type),
 KEY idx_mall_refund_debt_source_allocation(source_txn_id,source_lot_id),
 CONSTRAINT fk_mall_refund_debt_source_part
   FOREIGN KEY(refund_id,debt_kind,debt_part_id)
   REFERENCES points_mall_refund_debt_parts(refund_id,kind,id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_refund_debt_source_evaluation
   FOREIGN KEY(refund_id,user_id,source_lot_id)
   REFERENCES points_mall_refund_evaluations(refund_id,user_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_refund_debt_source_txn
   FOREIGN KEY(source_txn_id,user_id,source_type)
   REFERENCES points_transactions(id,user_id,type) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_refund_debt_source_allocation
   FOREIGN KEY(source_txn_id,source_lot_id)
   REFERENCES points_allocations(txn_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_refund_debt_source_points CHECK(
   debt_kind='redeemed' AND source_type='redeem' AND points BETWEEN 1 AND 2147483647)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER trg_mall_refund_debt_source_no_update BEFORE UPDATE ON points_mall_refund_debt_sources
 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt source evidence is immutable';
CREATE TRIGGER trg_mall_refund_debt_source_no_delete BEFORE DELETE ON points_mall_refund_debt_sources
 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt source evidence is immutable';

-- Cross-row sums, timestamp policy, order/payment kind, report status, same-user refund,
-- redeem transaction semantics, allocation signs and transition ordering remain service checks.
-- points-mall-recovery-plan/store must persist each redeemed source allocation; debt correction
-- must reverse only the exact linked settlement/source allocations under account/order locks.
-- review_overdue_alerted is an append-only event plus existing member_notifications rows
-- only. It must not update order, point-hold or stock-hold state.
-- Free-shipping order (one transaction, no commit between steps):
--  1 INSERT sidecar payment_state='reserving_no_payment', debit NULL (transaction-only state;
--    a committed row in this state is a defect that every read path must reject, never expose).
--  2 point-hold reserve, 3 stock reserveAll + assertComplete, 4 point-hold consume (the only
--    debit), 5 UPDATE sidecar debit_txn_id + state='no_payment_required' (trigger verifies the
--    consumed hold), 6 stock-hold consume (no stock movement), 7 audit/idempotency, COMMIT.
-- Service duties not provable by FK/CHECK: points_spent equals SUM(order_items qty*points); every
-- order_item has exactly one stock hold; the free-shipping path above runs in one transaction
-- and creates no payments/events/snapshots; a rejected report
-- returns the sidecar to awaiting_payment with active_payment_id NULL and a report_rejected event;
-- each report gets its own calendar snapshot rows.
-- DDL is not atomic; review each ALTER/trigger checkpoint and metadata contract independently.
