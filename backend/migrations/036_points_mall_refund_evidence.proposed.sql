-- REVIEW TEMPLATE ONLY. NOT EXECUTABLE OR APPROVED. Never remove this guard in-place or use --force.
-- Depends on the unexecuted 035 proposal and existing points and commerce tables. Resolve every
-- endpoint type and index against reviewed target metadata in a separate artifact.
-- No DDL, backfill, grants, cancellation, refund, settlement, worker or feature authorization.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall refund evidence REVIEW ONLY - no execution approval';

-- A record is needed for every approved refund, including zero point recovery, to distinguish a
-- verified absence of impact from missing attribution. It must be inserted in the same transaction
-- as approval and the original point recovery. Its values are evidence, not authority to refund.
CREATE TABLE points_mall_refund_evaluations (
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 source_order_id {{ORDER_ID_TYPE}} NOT NULL,
 user_id {{USER_ID_TYPE}} NOT NULL,
 source_lot_id {{POINTS_LOT_ID_TYPE}} NULL,
 revoke_txn_id {{POINTS_TXN_ID_TYPE}} NULL,
 outcome ENUM('no_earned_lot','no_recovery','posted') NOT NULL,
 recovered_points INT UNSIGNED NOT NULL,
 debt_points INT UNSIGNED NOT NULL,
 evaluated_at DATETIME(3) NOT NULL,
 PRIMARY KEY(refund_id),
 UNIQUE KEY uq_mall_refund_source(refund_id,source_lot_id),
 UNIQUE KEY uq_mall_refund_revoke(refund_id,revoke_txn_id),
 UNIQUE KEY uq_mall_refund_revoke_txn(revoke_txn_id),
 KEY idx_mall_refund_user(user_id,refund_id),
 CONSTRAINT fk_mall_refund_order FOREIGN KEY(refund_id,source_order_id)
   REFERENCES commerce_refunds(id,order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_refund_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_refund_lot FOREIGN KEY(source_lot_id) REFERENCES points_lots(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_refund_txn FOREIGN KEY(revoke_txn_id) REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_refund_evaluation CHECK(
   (outcome='no_earned_lot' AND source_lot_id IS NULL AND revoke_txn_id IS NULL AND recovered_points=0 AND debt_points=0) OR
   (outcome='no_recovery' AND source_lot_id IS NOT NULL AND revoke_txn_id IS NULL AND recovered_points=0 AND debt_points=0) OR
   (outcome='posted' AND source_lot_id IS NOT NULL AND revoke_txn_id IS NOT NULL AND recovered_points BETWEEN 1 AND 2147483647 AND debt_points<=recovered_points))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A refund may have an account debt portion that cannot be attributed to proven redeemed or
-- active-hold allocations. Preserve it for manual handling instead of inventing a debt part.
CREATE TABLE points_mall_refund_reconciliation_cases (
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 source_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 revoke_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 unresolved_points INT UNSIGNED NOT NULL,
 reason ENUM('source_allocation_unclassified') NOT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(refund_id),
 UNIQUE KEY uq_mall_refund_case_source(refund_id,source_lot_id),
 KEY idx_mall_refund_case_pending(created_at,refund_id),
 KEY idx_mall_refund_case_source(source_lot_id,created_at),
 CONSTRAINT fk_mall_refund_case_source FOREIGN KEY(refund_id,source_lot_id)
   REFERENCES points_mall_refund_evaluations(refund_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_refund_case_recovery FOREIGN KEY(refund_id,revoke_txn_id)
   REFERENCES points_mall_refund_evaluations(refund_id,revoke_txn_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_refund_case_points CHECK(unresolved_points BETWEEN 1 AND 2147483647)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Classification events are append-only and never change the member's debt balance. The open
-- amount is derived from the case total minus these rows; callers lock the account and case and
-- reject a classification total above the original unresolved amount.
CREATE TABLE points_mall_refund_case_resolutions (
id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
refund_id {{REFUND_ID_TYPE}} NOT NULL,
source_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
classification ENUM('redeemed','reserved') NOT NULL,
hold_order_id {{ORDER_ID_TYPE}} NULL,
points INT UNSIGNED NOT NULL,
actor_user_id {{USER_ID_TYPE}} NOT NULL,
reason VARCHAR(500) NOT NULL,
created_at DATETIME(3) NOT NULL,
PRIMARY KEY(id),
KEY idx_mall_refund_case_resolution_refund(refund_id,id),
KEY idx_mall_refund_case_resolution_source(source_lot_id,classification,created_at),
KEY idx_mall_refund_case_resolution_hold(hold_order_id,source_lot_id,classification),
CONSTRAINT fk_mall_case_resolution_case FOREIGN KEY(refund_id,source_lot_id)
  REFERENCES points_mall_refund_reconciliation_cases(refund_id,source_lot_id) ON DELETE RESTRICT,
CONSTRAINT fk_mall_case_resolution_hold FOREIGN KEY(hold_order_id,source_lot_id)
  REFERENCES points_mall_point_hold_lots(order_id,lot_id) ON DELETE RESTRICT,
CONSTRAINT fk_mall_case_resolution_actor FOREIGN KEY(actor_user_id)
  REFERENCES users(id) ON DELETE RESTRICT,
CONSTRAINT chk_mall_case_resolution_points CHECK(points BETWEEN 1 AND 2147483647 AND
  ((classification='redeemed' AND hold_order_id IS NULL) OR
   (classification='reserved' AND hold_order_id IS NOT NULL)) AND CHAR_LENGTH(TRIM(reason))>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Each impact identifies a portion of one held source lot affected by one refund. The split
-- records debt and substitute recovery caused by that portion, not the member's aggregate debt.
CREATE TABLE points_mall_refund_hold_impacts (
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 hold_order_id {{ORDER_ID_TYPE}} NOT NULL,
 source_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 debt_points INT UNSIGNED NOT NULL,
 substitute_points INT UNSIGNED NOT NULL,
 PRIMARY KEY(refund_id,hold_order_id,source_lot_id),
 KEY idx_mall_refund_impact_hold(hold_order_id,source_lot_id,refund_id),
 CONSTRAINT fk_mall_impact_refund FOREIGN KEY(refund_id)
   REFERENCES points_mall_refund_evaluations(refund_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_impact_hold FOREIGN KEY(hold_order_id,source_lot_id)
   REFERENCES points_mall_point_hold_lots(order_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_impact_points CHECK(
   debt_points<=2147483647 AND substitute_points<=2147483647 AND
   debt_points+substitute_points BETWEEN 1 AND 2147483647)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Multiple impacts can share one original allocation; the locked aggregate may never exceed it.
CREATE TABLE points_mall_refund_substitutes (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 hold_order_id {{ORDER_ID_TYPE}} NOT NULL,
 source_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 revoke_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 substitute_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 points INT UNSIGNED NOT NULL,
 PRIMARY KEY(id),
 UNIQUE KEY uq_mall_substitute_impact(refund_id,hold_order_id,source_lot_id,substitute_lot_id),
 UNIQUE KEY uq_mall_substitute_release_source(id,refund_id,hold_order_id,source_lot_id,revoke_txn_id,substitute_lot_id),
 KEY idx_mall_substitute_original(revoke_txn_id,substitute_lot_id),
 CONSTRAINT fk_mall_substitute_impact FOREIGN KEY(refund_id,hold_order_id,source_lot_id)
   REFERENCES points_mall_refund_hold_impacts(refund_id,hold_order_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_substitute_refund_txn FOREIGN KEY(refund_id,revoke_txn_id)
   REFERENCES points_mall_refund_evaluations(refund_id,revoke_txn_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_substitute_allocation FOREIGN KEY(revoke_txn_id,substitute_lot_id)
   REFERENCES points_allocations(txn_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_substitute_points CHECK(points BETWEEN 1 AND 2147483647)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A part belongs to one refund. Reserved parts also point to a specific hold impact. The
-- service must serialize creation and prevent duplicate redeemed parts: MySQL UNIQUE permits
-- multiple NULLs. A source must be proven redeemed, not merely inferred from the account debt.
CREATE TABLE points_mall_refund_debt_parts (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 kind ENUM('redeemed','reserved') NOT NULL,
 hold_order_id {{ORDER_ID_TYPE}} NULL,
 source_lot_id {{POINTS_LOT_ID_TYPE}} NULL,
 redeemed_guard TINYINT GENERATED ALWAYS AS (CASE WHEN kind='redeemed' THEN 1 ELSE NULL END) STORED,
 original_points INT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id),
 UNIQUE KEY uq_mall_debt_part_refund_id(refund_id,id),
 UNIQUE KEY uq_mall_debt_part_impact(refund_id,kind,hold_order_id,source_lot_id),
 UNIQUE KEY uq_mall_debt_part_redeemed_guard(refund_id,redeemed_guard),
 KEY idx_mall_debt_part_order(refund_id,kind,created_at,id),
 CONSTRAINT fk_mall_debt_refund FOREIGN KEY(refund_id)
   REFERENCES points_mall_refund_evaluations(refund_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_debt_impact FOREIGN KEY(refund_id,hold_order_id,source_lot_id)
   REFERENCES points_mall_refund_hold_impacts(refund_id,hold_order_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_debt_part CHECK(original_points BETWEEN 1 AND 2147483647 AND
   ((kind='redeemed' AND hold_order_id IS NULL AND source_lot_id IS NULL) OR
    (kind='reserved' AND hold_order_id IS NOT NULL AND source_lot_id IS NOT NULL)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_mall_debt_settlements (
 part_id BIGINT UNSIGNED NOT NULL,
 settlement_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 settlement_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 points INT UNSIGNED NOT NULL,
 PRIMARY KEY(part_id,settlement_txn_id,settlement_lot_id),
 KEY idx_mall_settlement_allocation(settlement_txn_id,settlement_lot_id),
 CONSTRAINT fk_mall_settlement_part FOREIGN KEY(part_id)
   REFERENCES points_mall_refund_debt_parts(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_settlement_allocation FOREIGN KEY(settlement_txn_id,settlement_lot_id)
   REFERENCES points_allocations(txn_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_settlement_points CHECK(points BETWEEN 1 AND 2147483647)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Release, stock movement, all ledger entries, corrections and order state are one transaction.
CREATE TABLE points_mall_hold_release_events (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 user_id {{USER_ID_TYPE}} NOT NULL,
 request_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 released_at DATETIME(3) NOT NULL,
 -- Order-level event. Each item's release movement lives on its points_mall_stock_holds row.
 PRIMARY KEY(order_id),
 UNIQUE KEY uq_mall_release_order_owner(order_id,user_id),
 UNIQUE KEY uq_mall_release_request(request_key),
 CONSTRAINT fk_mall_release_hold FOREIGN KEY(order_id,user_id)
   REFERENCES points_mall_point_holds(order_id,user_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE points_mall_refund_hold_corrections (
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 hold_order_id {{ORDER_ID_TYPE}} NOT NULL,
 source_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 source_recovery_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 debt_correction_txn_id {{POINTS_TXN_ID_TYPE}} NULL,
 corrected_debt_points INT UNSIGNED NOT NULL,
 outstanding_debt_points INT UNSIGNED NOT NULL,
 corrected_substitute_points INT UNSIGNED NOT NULL,
 PRIMARY KEY(refund_id,hold_order_id,source_lot_id),
 KEY idx_mall_correction_recovery(source_recovery_txn_id,hold_order_id,source_lot_id),
 UNIQUE KEY uq_mall_correction_debt(debt_correction_txn_id),
 KEY idx_mall_correction_release(hold_order_id),
 CONSTRAINT fk_mall_correction_impact FOREIGN KEY(refund_id,hold_order_id,source_lot_id)
   REFERENCES points_mall_refund_hold_impacts(refund_id,hold_order_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_correction_release FOREIGN KEY(hold_order_id)
   REFERENCES points_mall_hold_release_events(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_correction_recovery FOREIGN KEY(refund_id,source_recovery_txn_id)
   REFERENCES points_mall_refund_evaluations(refund_id,revoke_txn_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_correction_debt FOREIGN KEY(debt_correction_txn_id)
   REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_correction_points CHECK(
   corrected_debt_points<=2147483647 AND corrected_substitute_points<=2147483647 AND
   corrected_debt_points+corrected_substitute_points BETWEEN 1 AND 2147483647 AND
   outstanding_debt_points<=corrected_debt_points AND
   ((corrected_debt_points=0 AND debt_correction_txn_id IS NULL) OR
    (corrected_debt_points>0 AND debt_correction_txn_id IS NOT NULL)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A cancellation may proceed when an original settlement/substitute source is no longer safe
-- to reverse. Preserve each unresolved portion as an immutable admin-review case; never credit
-- an invalid source lot or turn an unverifiable correction into a success-shaped result.
CREATE TABLE points_mall_release_reconciliation_cases (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 release_order_id {{ORDER_ID_TYPE}} NOT NULL,
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 held_source_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 issue_kind ENUM('debt_settlement','substitute_recovery') NOT NULL,
 source_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 allocation_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 debt_part_id BIGINT UNSIGNED NULL,
 substitute_id BIGINT UNSIGNED NULL,
 debt_part_guard BIGINT UNSIGNED GENERATED ALWAYS AS (COALESCE(debt_part_id,0)) STORED NOT NULL,
 substitute_guard BIGINT UNSIGNED GENERATED ALWAYS AS (COALESCE(substitute_id,0)) STORED NOT NULL,
 unresolved_points INT UNSIGNED NOT NULL,
 reason ENUM('source_invalid') NOT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id),
 UNIQUE KEY uq_mall_release_case_source(release_order_id,refund_id,held_source_lot_id,issue_kind,source_txn_id,allocation_lot_id,debt_part_guard,substitute_guard),
 KEY idx_mall_release_case_pending(release_order_id,created_at),
 KEY idx_mall_release_case_allocation(source_txn_id,allocation_lot_id),
 CONSTRAINT fk_mall_release_case_event FOREIGN KEY(release_order_id)
   REFERENCES points_mall_hold_release_events(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_case_impact FOREIGN KEY(refund_id,release_order_id,held_source_lot_id)
   REFERENCES points_mall_refund_hold_impacts(refund_id,hold_order_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_case_allocation FOREIGN KEY(source_txn_id,allocation_lot_id)
   REFERENCES points_allocations(txn_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_case_debt_part FOREIGN KEY(refund_id,debt_part_id)
   REFERENCES points_mall_refund_debt_parts(refund_id,id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_case_settlement FOREIGN KEY(debt_part_id,source_txn_id,allocation_lot_id)
   REFERENCES points_mall_debt_settlements(part_id,settlement_txn_id,settlement_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_case_substitute FOREIGN KEY(substitute_id,refund_id,release_order_id,held_source_lot_id,source_txn_id,allocation_lot_id)
   REFERENCES points_mall_refund_substitutes(id,refund_id,hold_order_id,source_lot_id,revoke_txn_id,substitute_lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_release_case_points CHECK(unresolved_points BETWEEN 1 AND 2147483647 AND
   ((issue_kind='debt_settlement' AND debt_part_id IS NOT NULL AND substitute_id IS NULL) OR
    (issue_kind='substitute_recovery' AND debt_part_id IS NULL AND substitute_id IS NOT NULL)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Every signed correction allocation points to the exact original allocation and its matching
-- reversal allocation on the same lot. The service must verify the original transaction type,
-- owner, sign and still-reversible aggregate under locks; these FKs do not enforce those semantics.
CREATE TABLE points_mall_release_allocation_reversals (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 release_order_id {{ORDER_ID_TYPE}} NOT NULL,
 refund_id {{REFUND_ID_TYPE}} NOT NULL,
 held_source_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 reversal_kind ENUM('refund_recovery','debt_settlement','substitute_recovery') NOT NULL,
 source_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 correction_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 allocation_lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 debt_part_id BIGINT UNSIGNED NULL,
 refund_recovery_txn_id {{POINTS_TXN_ID_TYPE}} NULL,
 substitute_id BIGINT UNSIGNED NULL,
 debt_part_guard BIGINT UNSIGNED GENERATED ALWAYS AS (COALESCE(debt_part_id,0)) STORED NOT NULL,
 points INT UNSIGNED NOT NULL,
 PRIMARY KEY(id),
 UNIQUE KEY uq_mall_release_reversal_link(release_order_id,refund_id,held_source_lot_id,reversal_kind,source_txn_id,allocation_lot_id,debt_part_guard),
 KEY idx_mall_release_reversal_source(source_txn_id,allocation_lot_id),
 KEY idx_mall_release_reversal_correction(correction_txn_id,allocation_lot_id),
 KEY idx_mall_release_reversal_debt_part(debt_part_id),
 CONSTRAINT fk_mall_release_reversal_event FOREIGN KEY(release_order_id)
   REFERENCES points_mall_hold_release_events(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_impact FOREIGN KEY(refund_id,release_order_id,held_source_lot_id)
   REFERENCES points_mall_refund_hold_impacts(refund_id,hold_order_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_correction_link FOREIGN KEY(refund_id,release_order_id,held_source_lot_id)
   REFERENCES points_mall_refund_hold_corrections(refund_id,hold_order_id,source_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_source FOREIGN KEY(source_txn_id,allocation_lot_id)
   REFERENCES points_allocations(txn_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_correction FOREIGN KEY(correction_txn_id,allocation_lot_id)
   REFERENCES points_allocations(txn_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_debt_settlement FOREIGN KEY(debt_part_id,source_txn_id,allocation_lot_id)
   REFERENCES points_mall_debt_settlements(part_id,settlement_txn_id,settlement_lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_debt_part FOREIGN KEY(refund_id,debt_part_id)
   REFERENCES points_mall_refund_debt_parts(refund_id,id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_refund_recovery FOREIGN KEY(refund_id,refund_recovery_txn_id)
   REFERENCES points_mall_refund_evaluations(refund_id,revoke_txn_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_reversal_substitute FOREIGN KEY(substitute_id,refund_id,release_order_id,held_source_lot_id,source_txn_id,allocation_lot_id)
   REFERENCES points_mall_refund_substitutes(id,refund_id,hold_order_id,source_lot_id,revoke_txn_id,substitute_lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_release_reversal_points CHECK(points BETWEEN 1 AND 2147483647 AND
   ((reversal_kind='refund_recovery' AND debt_part_id IS NULL AND refund_recovery_txn_id=source_txn_id AND substitute_id IS NULL) OR
    (reversal_kind='debt_settlement' AND debt_part_id IS NOT NULL AND refund_recovery_txn_id IS NULL AND substitute_id IS NULL) OR
    (reversal_kind='substitute_recovery' AND debt_part_id IS NULL AND refund_recovery_txn_id IS NULL AND substitute_id IS NOT NULL)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A released expired reservation may need expiry after the original lot-level expiry event has
-- already been posted. Give each release/lot pair its own immutable ledger/allocation reference
-- and idempotency key; never reuse expire(user,lot). The transaction and allocation signs/type,
-- amount, owner and key derivation still require locked service validation.
CREATE TABLE points_mall_release_expiries (
 release_order_id {{ORDER_ID_TYPE}} NOT NULL,
 lot_id {{POINTS_LOT_ID_TYPE}} NOT NULL,
 expiry_txn_id {{POINTS_TXN_ID_TYPE}} NOT NULL,
 points INT UNSIGNED NOT NULL,
 request_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 expired_at DATETIME(3) NOT NULL,
 PRIMARY KEY(release_order_id,lot_id),
 UNIQUE KEY uq_mall_release_expiry_txn(expiry_txn_id),
 UNIQUE KEY uq_mall_release_expiry_request(request_key),
 KEY idx_mall_release_expiry_lot(lot_id,expired_at),
 CONSTRAINT fk_mall_release_expiry_event FOREIGN KEY(release_order_id)
   REFERENCES points_mall_hold_release_events(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_expiry_hold_lot FOREIGN KEY(release_order_id,lot_id)
   REFERENCES points_mall_point_hold_lots(order_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_expiry_txn FOREIGN KEY(expiry_txn_id)
   REFERENCES points_transactions(id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_release_expiry_allocation FOREIGN KEY(expiry_txn_id,lot_id)
   REFERENCES points_allocations(txn_id,lot_id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_release_expiry_points CHECK(points BETWEEN 1 AND 2147483647)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER trg_mall_release_reversal_no_update BEFORE UPDATE ON points_mall_release_allocation_reversals FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reversal evidence is immutable';
CREATE TRIGGER trg_mall_release_reversal_no_delete BEFORE DELETE ON points_mall_release_allocation_reversals FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reversal evidence is immutable';
CREATE TRIGGER trg_mall_release_expiry_no_update BEFORE UPDATE ON points_mall_release_expiries FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release expiry evidence is immutable';
CREATE TRIGGER trg_mall_release_expiry_no_delete BEFORE DELETE ON points_mall_release_expiries FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release expiry evidence is immutable';
CREATE TRIGGER trg_mall_refund_evaluation_no_update BEFORE UPDATE ON points_mall_refund_evaluations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund evaluation is immutable';
CREATE TRIGGER trg_mall_refund_evaluation_no_delete BEFORE DELETE ON points_mall_refund_evaluations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund evaluation is immutable';
CREATE TRIGGER trg_mall_refund_case_no_update BEFORE UPDATE ON points_mall_refund_reconciliation_cases FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund reconciliation case is immutable';
CREATE TRIGGER trg_mall_refund_case_no_delete BEFORE DELETE ON points_mall_refund_reconciliation_cases FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund reconciliation case is immutable';
CREATE TRIGGER trg_mall_refund_case_resolution_no_update BEFORE UPDATE ON points_mall_refund_case_resolutions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund case resolution is immutable';
CREATE TRIGGER trg_mall_refund_case_resolution_no_delete BEFORE DELETE ON points_mall_refund_case_resolutions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund case resolution is immutable';
CREATE TRIGGER trg_mall_refund_impact_no_update BEFORE UPDATE ON points_mall_refund_hold_impacts FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold impact is immutable';
CREATE TRIGGER trg_mall_refund_impact_no_delete BEFORE DELETE ON points_mall_refund_hold_impacts FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold impact is immutable';
CREATE TRIGGER trg_mall_refund_substitute_no_update BEFORE UPDATE ON points_mall_refund_substitutes FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund substitute is immutable';
CREATE TRIGGER trg_mall_refund_substitute_no_delete BEFORE DELETE ON points_mall_refund_substitutes FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund substitute is immutable';
CREATE TRIGGER trg_mall_debt_part_no_update BEFORE UPDATE ON points_mall_refund_debt_parts FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt part is immutable';
CREATE TRIGGER trg_mall_debt_part_no_delete BEFORE DELETE ON points_mall_refund_debt_parts FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt part is immutable';
CREATE TRIGGER trg_mall_debt_settlement_no_update BEFORE UPDATE ON points_mall_debt_settlements FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='debt settlement is immutable';
CREATE TRIGGER trg_mall_debt_settlement_no_delete BEFORE DELETE ON points_mall_debt_settlements FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='debt settlement is immutable';
CREATE TRIGGER trg_mall_release_event_no_update BEFORE UPDATE ON points_mall_hold_release_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold release event is immutable';
CREATE TRIGGER trg_mall_release_event_no_delete BEFORE DELETE ON points_mall_hold_release_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold release event is immutable';
CREATE TRIGGER trg_mall_correction_no_update BEFORE UPDATE ON points_mall_refund_hold_corrections FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold correction is immutable';
CREATE TRIGGER trg_mall_correction_no_delete BEFORE DELETE ON points_mall_refund_hold_corrections FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold correction is immutable';
CREATE TRIGGER trg_mall_release_case_no_update BEFORE UPDATE ON points_mall_release_reconciliation_cases FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reconciliation case is immutable';
CREATE TRIGGER trg_mall_release_case_no_delete BEFORE DELETE ON points_mall_release_reconciliation_cases FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reconciliation case is immutable';

-- The tables above are a proposal only. The model still needs independent schema review,
-- disposable MySQL FK/CHECK/trigger verification and a complete transaction implementation.
-- Refund reversals, subsequent source refunds/voids, and classification of every debt origin
-- need a complete deterministic accounting design; do not infer them from account totals.
--
-- Under account and source locks, verify ownership, order and refund authorization, event types,
-- amounts, timestamps, allocation signs, all detail sums and outstanding debt against ledger
-- and original allocations. Across refunds and holds, impact sums must not exceed held portions;
-- substitute and settlement sums must not exceed the corresponding original allocations; all
-- already-corrected portions must be excluded. These cross-row constraints are NOT enforced by
-- this template. A foreign key alone does not establish semantic ownership or completeness.
--
-- Settle refunds by refund creation time then numeric refund id. Within each refund settle
-- redeemed parts before reserved parts; order same-category parts by created_at then numeric id.
-- Review append-only triggers for all evidence, lock ordering across source and mall orders,
-- absent-row/first-write serialization, schema gates, least privilege and DDL recovery. Existing
-- live refund/activation/expiry code does not write these records and must not run with holds.
