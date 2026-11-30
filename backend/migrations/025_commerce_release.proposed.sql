-- PREPARED ONLY. Not applied. Requires fresh-install-001 / compatible signed INT keys.
-- Explicit target selection and identity/backup review are required before manual execution.
-- Do not --force, rerun, disable constraints, or assume DDL can be rolled back.
-- No production data backfill or existing order rewrite is included.
CREATE TABLE commerce_order_terms (
 order_id INT NOT NULL,
 policy_version VARCHAR(40) NOT NULL,
 kind ENUM('physical','service') NOT NULL,
 pricing JSON NOT NULL,
 goods_paid INT UNSIGNED NOT NULL,
 shipping_paid INT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL,
 payment_due_at DATETIME(3) NOT NULL,
 reported_at DATETIME(3) NULL,
 bank_received_at DATETIME(3) NULL,
 completed_at DATETIME(3) NULL,
 refund_state ENUM('none','requested','processing','partial','full') NOT NULL DEFAULT 'none',
 refunded_goods INT UNSIGNED NOT NULL DEFAULT 0,
 refunded_shipping INT UNSIGNED NOT NULL DEFAULT 0,
 points_recovered INT UNSIGNED NOT NULL DEFAULT 0,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(order_id), KEY idx_commerce_due(payment_due_at,order_id),
 CONSTRAINT fk_commerce_terms_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE RESTRICT,
 CONSTRAINT chk_commerce_pricing CHECK(JSON_TYPE(pricing)='OBJECT'),
 CONSTRAINT chk_commerce_refunded CHECK(refunded_goods<=goods_paid AND refunded_shipping<=shipping_paid AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE commerce_refunds (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, order_id INT NOT NULL, user_id INT NOT NULL,
 request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 goods_amount INT UNSIGNED NOT NULL, shipping_amount INT UNSIGNED NOT NULL,
 reason VARCHAR(255) NOT NULL, status ENUM('requested','approved','rejected') NOT NULL DEFAULT 'requested',
 refund_reference VARCHAR(100) NULL, decided_by INT NULL,
 created_at DATETIME(3) NOT NULL, decided_at DATETIME(3) NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_commerce_refund_key(order_id,request_key), KEY idx_commerce_refund_state(order_id,status,id),
 CONSTRAINT fk_commerce_refund_order FOREIGN KEY(order_id) REFERENCES commerce_order_terms(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_commerce_refund_member FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_commerce_refund_actor FOREIGN KEY(decided_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_commerce_refund_positive CHECK(goods_amount+shipping_amount>0),
 CONSTRAINT chk_commerce_refund_decided CHECK(status='requested' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
 CONSTRAINT chk_commerce_refund_reference CHECK(status<>'approved' OR (refund_reference IS NOT NULL AND CHAR_LENGTH(TRIM(refund_reference))>0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE service_entitlements (
 order_id INT NOT NULL, order_item_id INT NOT NULL, product_id INT NOT NULL, user_id INT NOT NULL,
 status ENUM('unpaid','available','booked','completed','refunded','cancelled') NOT NULL DEFAULT 'unpaid',
 PRIMARY KEY(order_id), UNIQUE KEY uq_service_entitlement_item(order_item_id),
 CONSTRAINT fk_service_entitlement_order FOREIGN KEY(order_id) REFERENCES commerce_order_terms(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_entitlement_identity FOREIGN KEY(order_item_id,order_id,product_id) REFERENCES order_items(id,order_id,product_id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_entitlement_member FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE service_appointments (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, order_id INT NOT NULL, user_id INT NOT NULL,
 starts_at DATETIME(3) NOT NULL, ends_at DATETIME(3) NOT NULL,
 status ENUM('scheduled','cancelled','completed') NOT NULL DEFAULT 'scheduled',
 version BIGINT UNSIGNED NOT NULL DEFAULT 1, created_by INT NOT NULL, updated_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_service_appointment_order(order_id), KEY idx_service_appointment_due(status,starts_at,id),
 CONSTRAINT fk_service_appointment_order FOREIGN KEY(order_id) REFERENCES service_entitlements(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_appointment_member FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_appointment_actor FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_appointment_time CHECK(ends_at>starts_at AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE commerce_notifications (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, user_id INT NOT NULL,
 event_key VARCHAR(150) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 kind VARCHAR(40) NOT NULL, payload JSON NOT NULL, not_before DATETIME(3) NOT NULL,
 appointment_id BIGINT UNSIGNED NULL, appointment_version BIGINT UNSIGNED NULL,
 status ENUM('pending','processing','sent','mock_sent','suppressed','unknown','failed') NOT NULL DEFAULT 'pending',
 provider_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_at DATETIME(3) NOT NULL, finished_at DATETIME(3) NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_commerce_notification_event(event_key), UNIQUE KEY uq_commerce_provider_key(provider_key),
 KEY idx_commerce_notification_pick(status,not_before,id),
 CONSTRAINT fk_commerce_notice_member FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_commerce_notice_appointment FOREIGN KEY(appointment_id) REFERENCES service_appointments(id) ON DELETE RESTRICT,
 CONSTRAINT chk_commerce_notice_payload CHECK(JSON_TYPE(payload)='OBJECT'),
 CONSTRAINT chk_commerce_notice_version CHECK((appointment_id IS NULL AND appointment_version IS NULL) OR (appointment_id IS NOT NULL AND appointment_version IS NOT NULL AND appointment_version>0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE commerce_admin_audit (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, actor_id INT NOT NULL,
 order_id INT NULL, action VARCHAR(40) NOT NULL, details JSON NOT NULL, created_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id), KEY idx_commerce_audit_order(order_id,id),
 CONSTRAINT fk_commerce_audit_actor FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_commerce_audit_order FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE RESTRICT,
 CONSTRAINT chk_commerce_audit_details CHECK(JSON_TYPE(details)='OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Requires a separately approved migration account with TRIGGER permission.
-- ERROR 1419 / any DDL error: stop; do not change global settings or retry.
DELIMITER $$
CREATE TRIGGER commerce_audit_no_update BEFORE UPDATE ON commerce_admin_audit FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END$$
CREATE TRIGGER commerce_audit_no_delete BEFORE DELETE ON commerce_admin_audit FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END$$
DELIMITER ;
