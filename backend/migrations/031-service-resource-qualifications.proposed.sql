-- PROPOSAL ONLY. Requires reviewed 029; never executed automatically.
-- No resource is implicitly qualified and no historic booking is reassigned.
CREATE TABLE cosmetic_e2e_phase4_20261108.service_resource_qualifications (
 resource_id BIGINT UNSIGNED NOT NULL, product_id INT NOT NULL,
 is_active TINYINT NOT NULL DEFAULT 0, version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(resource_id,product_id),
 CONSTRAINT fk_service_qualification_resource FOREIGN KEY(resource_id) REFERENCES cosmetic_e2e_phase4_20261108.service_schedule_resources(id) ON DELETE RESTRICT,
 CONSTRAINT fk_service_qualification_product FOREIGN KEY(product_id) REFERENCES cosmetic_e2e_phase4_20261108.products(id) ON DELETE RESTRICT,
 CONSTRAINT chk_service_qualification_values CHECK(is_active IN (0,1) AND version>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
