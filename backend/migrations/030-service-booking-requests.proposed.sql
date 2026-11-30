-- PROPOSAL ONLY. Requires reviewed 029 first. Not authorized for execution.
CREATE TABLE cosmetic_e2e_phase4_20261108.service_booking_requests (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, order_id INT NOT NULL, user_id INT NOT NULL,
 slot_id BIGINT UNSIGNED NOT NULL, starts_at DATETIME(3) NOT NULL, ends_at DATETIME(3) NOT NULL,
 expected_appointment_version BIGINT UNSIGNED NULL DEFAULT NULL,
 status ENUM('pending','approved','rejected','cancelled','expired') NOT NULL DEFAULT 'pending',
 expires_at DATETIME(3) NOT NULL, created_at DATETIME(3) NOT NULL, updated_at DATETIME(3) NOT NULL,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1, decision_reason VARCHAR(300) NULL DEFAULT NULL,
 appointment_id BIGINT UNSIGNED NULL DEFAULT NULL,
 active_order_id INT GENERATED ALWAYS AS (CASE WHEN status='pending' THEN order_id ELSE NULL END) STORED,
 PRIMARY KEY(id), UNIQUE KEY uq_booking_pending_order(active_order_id),
 KEY idx_booking_slot_hold(slot_id,status,expires_at), KEY idx_booking_member(user_id,id),
 CONSTRAINT fk_booking_request_order FOREIGN KEY(order_id) REFERENCES cosmetic_e2e_phase4_20261108.service_entitlements(order_id) ON DELETE RESTRICT,
 CONSTRAINT fk_booking_request_user FOREIGN KEY(user_id) REFERENCES cosmetic_e2e_phase4_20261108.users(id) ON DELETE RESTRICT,
 CONSTRAINT fk_booking_request_slot FOREIGN KEY(slot_id) REFERENCES cosmetic_e2e_phase4_20261108.service_schedule_slots(id) ON DELETE RESTRICT,
 CONSTRAINT fk_booking_request_appointment FOREIGN KEY(appointment_id) REFERENCES cosmetic_e2e_phase4_20261108.service_appointments(id) ON DELETE RESTRICT,
 CONSTRAINT chk_booking_request_time CHECK(ends_at>starts_at AND expires_at>created_at AND version>0),
 CONSTRAINT chk_booking_request_approved CHECK((status='approved' AND appointment_id IS NOT NULL) OR (status<>'approved' AND appointment_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
