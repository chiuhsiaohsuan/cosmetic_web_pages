-- PROPOSAL ONLY. No execution authorized. No historic appointments are assigned.
CREATE TABLE cosmetic_e2e_phase4_20261108.service_schedule_rules (
 product_id INT NOT NULL, duration_minutes INT NOT NULL,
 buffer_before_minutes INT NOT NULL DEFAULT 0, buffer_after_minutes INT NOT NULL DEFAULT 0,
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(product_id),
 CONSTRAINT fk_service_rule_product FOREIGN KEY(product_id) REFERENCES cosmetic_e2e_phase4_20261108.products(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_rule_minutes CHECK(duration_minutes BETWEEN 5 AND 480 AND buffer_before_minutes BETWEEN 0 AND 120 AND buffer_after_minutes BETWEEN 0 AND 120 AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE cosmetic_e2e_phase4_20261108.service_schedule_resources (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, name VARCHAR(100) NOT NULL,
 PRIMARY KEY(id), UNIQUE KEY uq_service_resource_name(name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE cosmetic_e2e_phase4_20261108.service_schedule_slots (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, resource_id BIGINT UNSIGNED NOT NULL,
 starts_at DATETIME(3) NOT NULL, ends_at DATETIME(3) NOT NULL,
 capacity INT NOT NULL, status ENUM('open','closed') NOT NULL DEFAULT 'open',
 version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(id), KEY idx_service_slot_resource(resource_id,starts_at,ends_at),
 CONSTRAINT fk_service_slot_resource FOREIGN KEY(resource_id) REFERENCES cosmetic_e2e_phase4_20261108.service_schedule_resources(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_slot_values CHECK(ends_at>starts_at AND capacity BETWEEN 1 AND 20 AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
ALTER TABLE cosmetic_e2e_phase4_20261108.service_appointments
 ADD COLUMN slot_id BIGINT UNSIGNED NULL DEFAULT NULL,
 ADD KEY idx_service_appointment_slot(slot_id,status),
 ADD CONSTRAINT fk_service_appointment_slot FOREIGN KEY(slot_id) REFERENCES cosmetic_e2e_phase4_20261108.service_schedule_slots(id) ON DELETE RESTRICT;
