-- REVIEW TEMPLATE ONLY. NOT APPLIED / NOT AN EXECUTABLE MIGRATION.
-- Separate service increment. Does not edit 021/022, products.stock or existing orders/enums.
-- Requires: reviewed typed 021/022, service-kind CHECK increment reviewed SEPARATELY,
-- mixed-stock reservation movement semantics reviewed SEPARATELY, and approved policies.
-- {{USER_ID_TYPE}}, {{PRODUCT_ID_TYPE}}, {{ORDER_ID_TYPE}}, {{ORDER_ITEM_ID_TYPE}}
-- MUST match current Schema signedness/width. Tokens intentionally unresolved.
-- No seed, DML/backfill, trigger, worker, payment or booking execution is included.
-- DDL is not a multi-statement rollback unit. NEVER use --force past this guard.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='SERVICE DESIGN REVIEW ONLY - NOT APPROVED FOR EXECUTION';

CREATE TABLE service_locations (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 name VARCHAR(100) NOT NULL,
 timezone VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status ENUM('draft','active','inactive') NOT NULL DEFAULT 'draft',
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), CONSTRAINT chk_service_location_version CHECK(version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- First release permits ONE approved active location in repository policy, not a seeded real store.

CREATE TABLE service_booking_policies (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 location_id BIGINT UNSIGNED NOT NULL,
 version BIGINT UNSIGNED NOT NULL,
 settings JSON NOT NULL,
 status ENUM('draft','approved','retired') NOT NULL DEFAULT 'draft',
 approved_by {{USER_ID_TYPE}} NULL,
 approved_at DATETIME(3) NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_service_policy_version(location_id,version),
 CONSTRAINT fk_service_policy_location FOREIGN KEY(location_id) REFERENCES service_locations(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_policy_approver FOREIGN KEY(approved_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_policy_json CHECK(JSON_TYPE(settings)='OBJECT'),
 CONSTRAINT chk_service_policy_approval CHECK(status<>'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Required settings validated by future repository: lead mode/bounds, booking window,
-- hours/closures, buffer, capacity rules, hold expiry, cancellation/refund/package policies.
-- NO numeric defaults: two days/14-day directions are insufficient to make executable slots.

CREATE TABLE service_definitions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 family_id BIGINT UNSIGNED NOT NULL,
 name VARCHAR(100) NOT NULL,
 status ENUM('draft','active','inactive') NOT NULL DEFAULT 'draft',
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), UNIQUE KEY uq_service_definition_family(family_id),
 CONSTRAINT fk_service_definition_family FOREIGN KEY(family_id) REFERENCES product_families(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE service_sku_plans (
 product_id {{PRODUCT_ID_TYPE}} NOT NULL,
 service_id BIGINT UNSIGNED NOT NULL,
 duration_minutes SMALLINT UNSIGNED NOT NULL,
 buffer_minutes SMALLINT UNSIGNED NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(product_id), KEY idx_service_plan_service(service_id,product_id),
 CONSTRAINT fk_service_plan_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_plan_definition FOREIGN KEY(service_id) REFERENCES service_definitions(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_plan_duration CHECK(duration_minutes>0 AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Repository must prove products.family_id matches service_definitions.family_id.
-- Price is products.price/member_price. Capacity is NOT products.stock.

CREATE TABLE service_capacity_resources (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 location_id BIGINT UNSIGNED NOT NULL,
 name VARCHAR(100) NOT NULL,
 resource_kind ENUM('pool','room','staff') NOT NULL,
 staff_user_id {{USER_ID_TYPE}} NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), KEY idx_service_resource_location(location_id,id),
 CONSTRAINT fk_service_resource_location FOREIGN KEY(location_id) REFERENCES service_locations(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_resource_staff FOREIGN KEY(staff_user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Internal capacity resources do NOT expose a customer-selected beautician.
-- Staffing/qualifications/schedules need approved rules; never assume all services have independent staff.

CREATE TABLE service_calendar_exceptions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 location_id BIGINT UNSIGNED NOT NULL,
 starts_at DATETIME(3) NOT NULL,
 ends_at DATETIME(3) NOT NULL,
 reason VARCHAR(200) NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), KEY idx_service_exception_time(location_id,starts_at,ends_at),
 CONSTRAINT fk_service_exception_location FOREIGN KEY(location_id) REFERENCES service_locations(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_exception_time CHECK(ends_at>starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE service_slots (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 resource_id BIGINT UNSIGNED NOT NULL,
 policy_id BIGINT UNSIGNED NOT NULL,
 starts_at DATETIME(3) NOT NULL,
 ends_at DATETIME(3) NOT NULL,
 capacity INT NOT NULL,
 held INT NOT NULL DEFAULT 0,
 confirmed INT NOT NULL DEFAULT 0,
 is_open BOOLEAN NOT NULL DEFAULT FALSE,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), UNIQUE KEY uq_service_resource_bucket(resource_id,starts_at),
 KEY idx_service_slot_availability(resource_id,is_open,starts_at,id),
 CONSTRAINT fk_service_slot_resource FOREIGN KEY(resource_id) REFERENCES service_capacity_resources(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_slot_policy FOREIGN KEY(policy_id) REFERENCES service_booking_policies(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_slot_capacity CHECK(capacity>=0 AND held>=0 AND confirmed>=0 AND held+confirmed<=capacity AND version>0),
 CONSTRAINT chk_service_slot_time CHECK(ends_at>starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Canonical non-overlapping resource buckets, NOT independent 60/90-minute service capacities.
-- Future slot generation locks the resource row and validates no overlapping buckets.
-- A service+buffer may reserve multiple adjacent buckets/resources, all locked in numeric order.

CREATE TABLE service_booking_holds (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 owner_id {{USER_ID_TYPE}} NOT NULL,
 order_item_id {{ORDER_ITEM_ID_TYPE}} NOT NULL,
 product_id {{PRODUCT_ID_TYPE}} NOT NULL,
 expires_at DATETIME(3) NOT NULL,
 status ENUM('held','confirmed','released','expired','review_required') NOT NULL DEFAULT 'held',
 request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), KEY idx_service_hold_expiry(status,expires_at,id),
 KEY idx_service_hold_owner(owner_id,id), KEY idx_service_hold_item(order_item_id,id),
 CONSTRAINT fk_service_hold_owner FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_hold_item FOREIGN KEY(order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_hold_plan FOREIGN KEY(product_id) REFERENCES service_sku_plans(product_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE service_hold_slot_units (
 hold_id BIGINT UNSIGNED NOT NULL,
 slot_id BIGINT UNSIGNED NOT NULL,
 units INT NOT NULL,
 PRIMARY KEY(hold_id,slot_id), KEY idx_service_slot_holds(slot_id,hold_id),
 CONSTRAINT fk_service_hold_units_hold FOREIGN KEY(hold_id) REFERENCES service_booking_holds(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_hold_units_slot FOREIGN KEY(slot_id) REFERENCES service_slots(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_hold_units CHECK(units>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE service_package_plans (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 product_id {{PRODUCT_ID_TYPE}} NOT NULL,
 version BIGINT UNSIGNED NOT NULL,
 total_uses INT NOT NULL,
 terms JSON NOT NULL,
 status ENUM('draft','active','inactive') NOT NULL DEFAULT 'draft',
 PRIMARY KEY(id), UNIQUE KEY uq_service_package_version(product_id,version),
 CONSTRAINT fk_service_package_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_package_uses CHECK(total_uses>0 AND version>0 AND JSON_TYPE(terms)='OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- terms includes approved validity start/expiry, applicability, cancellation/no-show/refund rules.
-- No default duration, price, transfer option or unapproved refund formula.

CREATE TABLE service_package_applicability (
 plan_id BIGINT UNSIGNED NOT NULL,
 service_id BIGINT UNSIGNED NOT NULL,
 PRIMARY KEY(plan_id,service_id),
 CONSTRAINT fk_service_package_apply_plan FOREIGN KEY(plan_id) REFERENCES service_package_plans(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_package_apply_service FOREIGN KEY(service_id) REFERENCES service_definitions(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE member_service_entitlements (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 owner_id {{USER_ID_TYPE}} NOT NULL,
 order_item_id {{ORDER_ITEM_ID_TYPE}} NOT NULL,
 grant_no INT NOT NULL,
 plan_id BIGINT UNSIGNED NOT NULL,
 granted INT NOT NULL,
 reserved INT NOT NULL DEFAULT 0,
 used INT NOT NULL DEFAULT 0,
 expired INT NOT NULL DEFAULT 0,
 valid_from DATETIME(3) NULL,
 expires_at DATETIME(3) NULL,
 terms_snapshot JSON NOT NULL,
 status ENUM('active','suspended','expired','cancelled') NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), UNIQUE KEY uq_service_entitlement_grant(order_item_id,grant_no),
 KEY idx_service_entitlement_owner(owner_id,status,id),
 CONSTRAINT fk_service_entitlement_owner FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_entitlement_item FOREIGN KEY(order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_entitlement_plan FOREIGN KEY(plan_id) REFERENCES service_package_plans(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_entitlement_counts CHECK(granted>0 AND reserved>=0 AND used>=0 AND expired>=0 AND reserved+used+expired<=granted AND grant_no>0 AND version>0),
 CONSTRAINT chk_service_entitlement_term CHECK(expires_at IS NULL OR valid_from IS NULL OR expires_at>valid_from)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Owner immutable after creation. Grant only from confirmed payment; no transfer endpoint/grant.
-- Available = granted - reserved - used - expired. Not points, not products.stock.

CREATE TABLE service_appointments (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 owner_id {{USER_ID_TYPE}} NOT NULL,
 order_item_id {{ORDER_ITEM_ID_TYPE}} NOT NULL,
 occurrence_no INT NOT NULL,
 hold_id BIGINT UNSIGNED NOT NULL,
 entitlement_id BIGINT UNSIGNED NULL,
 starts_at DATETIME(3) NOT NULL,
 ends_at DATETIME(3) NOT NULL,
 snapshot JSON NOT NULL,
 status VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), UNIQUE KEY uq_service_appointment_occurrence(order_item_id,occurrence_no),
 UNIQUE KEY uq_service_appointment_hold(hold_id), KEY idx_service_appointment_owner(owner_id,starts_at,id),
 CONSTRAINT fk_service_appointment_owner FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_appointment_item FOREIGN KEY(order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_appointment_hold FOREIGN KEY(hold_id) REFERENCES service_booking_holds(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_appointment_entitlement FOREIGN KEY(entitlement_id) REFERENCES member_service_entitlements(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_appointment_state CHECK(status IN ('held','confirmed','expired','cancelled','review_required','completed','cancellation_requested','reschedule_requested')),
 CONSTRAINT chk_service_appointment_time CHECK(ends_at>starts_at AND occurrence_no>0 AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Snapshot stores location/policy/plan versions and reserved bucket/resource list.
-- Future package-backed booking must define its original-order/item funding relation explicitly;
-- this template does NOT create a second purchase or force another cash checkout.

CREATE TABLE service_entitlement_events (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 entitlement_id BIGINT UNSIGNED NOT NULL,
 appointment_id BIGINT UNSIGNED NULL,
 event_key VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 event_type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 granted_delta INT NOT NULL,
 reserved_delta INT NOT NULL,
 used_delta INT NOT NULL,
 expired_delta INT NOT NULL,
 version_after BIGINT UNSIGNED NOT NULL,
 counts_after JSON NOT NULL,
 actor_id {{USER_ID_TYPE}} NULL,
 reason VARCHAR(200) NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_service_entitlement_event(event_key),
 UNIQUE KEY uq_service_entitlement_version(entitlement_id,version_after),
 CONSTRAINT fk_service_use_entitlement FOREIGN KEY(entitlement_id) REFERENCES member_service_entitlements(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_use_appointment FOREIGN KEY(appointment_id) REFERENCES service_appointments(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_use_actor FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_use_type CHECK(event_type IN ('grant','reserve','consume','release','expire','approved_correction')),
 CONSTRAINT chk_service_grant_event CHECK((event_type='grant' AND granted_delta>0) OR (event_type<>'grant' AND granted_delta=0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Append-only. Counter + event + receipt updated in one caller-owned short transaction.

CREATE TABLE service_attendance_credentials (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 appointment_id BIGINT UNSIGNED NOT NULL,
 token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 epoch BIGINT UNSIGNED NOT NULL,
 expires_at DATETIME(3) NOT NULL,
 revoked_at DATETIME(3) NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_service_credential_hash(token_hash),
 UNIQUE KEY uq_service_credential_epoch(appointment_id,epoch),
 CONSTRAINT fk_service_credential_appointment FOREIGN KEY(appointment_id) REFERENCES service_appointments(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE service_attendance_receipts (
 appointment_id BIGINT UNSIGNED NOT NULL,
 credential_id BIGINT UNSIGNED NULL,
 actor_id {{USER_ID_TYPE}} NOT NULL,
 method ENUM('qr','manual') NOT NULL,
 reason VARCHAR(200) NULL,
 request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(appointment_id),
 CONSTRAINT fk_service_receipt_appointment FOREIGN KEY(appointment_id) REFERENCES service_appointments(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_receipt_credential FOREIGN KEY(credential_id) REFERENCES service_attendance_credentials(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_receipt_actor FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_receipt_proof CHECK((method='qr' AND credential_id IS NOT NULL) OR (method='manual' AND reason IS NOT NULL AND CHAR_LENGTH(TRIM(reason))>0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Credential alone cannot authorize attendance. Store role/scope + owner/funding/time checks mandatory.
-- Manual and QR paths lock the same appointment and insert the SAME unique receipt.

CREATE TABLE order_item_fulfillment_controls (
 order_item_id {{ORDER_ITEM_ID_TYPE}} NOT NULL,
 fulfillment_kind ENUM('shipping','appointment','entitlement_grant') NOT NULL,
 resolution ENUM('pending','ready','completed','review_required','cancelled') NOT NULL DEFAULT 'pending',
 snapshot JSON NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(order_item_id),
 CONSTRAINT fk_service_item_control FOREIGN KEY(order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Sidecar projection; does NOT replace orders.order_status/payment_status or LINE outbox.

CREATE TABLE mixed_order_controls (
 order_id {{ORDER_ID_TYPE}} NOT NULL,
 resolution ENUM('pending','reported','confirmed','review_required') NOT NULL DEFAULT 'pending',
 confirmation_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NULL,
 bank_evidence_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(order_id), UNIQUE KEY uq_service_bank_evidence(bank_evidence_hash),
 CONSTRAINT fk_service_mixed_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Confirmed here is an operation resolution, NEVER independent proof of paid funds.
-- Future payment repository must atomically keep original payment truth/evidence/events consistent.
-- Bank evidence uniqueness granularity/partial remittance needs finance review, not inferred from names.

CREATE TABLE service_adjustment_requests (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 order_item_id {{ORDER_ITEM_ID_TYPE}} NOT NULL,
 appointment_id BIGINT UNSIGNED NULL,
 owner_id {{USER_ID_TYPE}} NOT NULL,
 kind ENUM('cancel','reschedule','refund','attendance_correction') NOT NULL,
 status ENUM('requested','reviewing','approved','rejected','completed','review_required') NOT NULL DEFAULT 'requested',
 proposal JSON NOT NULL,
 request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), UNIQUE KEY uq_service_adjustment_request(owner_id,request_key),
 CONSTRAINT fk_service_adjustment_item FOREIGN KEY(order_item_id) REFERENCES order_items(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_adjustment_appointment FOREIGN KEY(appointment_id) REFERENCES service_appointments(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_adjustment_owner FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Approval != paid refund. Actual bank-refund evidence, amount allocations/limits and compensation
-- schema are deliberately NOT finalized until finance rules are approved. No executable refund API.

CREATE TABLE service_admin_events (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 actor_id {{USER_ID_TYPE}} NOT NULL,
 order_id {{ORDER_ID_TYPE}} NULL,
 appointment_id BIGINT UNSIGNED NULL,
 event_key VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 action VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 evidence_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 reason VARCHAR(200) NOT NULL,
 created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_service_admin_event(event_key),
 KEY idx_service_admin_booking(appointment_id,id),
 CONSTRAINT fk_service_admin_actor FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_admin_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_admin_appointment FOREIGN KEY(appointment_id) REFERENCES service_appointments(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Proposed permissions: caller-role-specific SELECT/INSERT and approved column UPDATE only;
-- no DELETE/DDL/GRANT OPTION. Append-only audit/events/receipts, separate migration account.
-- SELECT FOR UPDATE requirements, CHECK/FK behavior, non-overlap/resource locks and EXPLAIN:
-- all real InnoDB/least-grants tests remain NOT RUN. No claim of DB READY from this file.
