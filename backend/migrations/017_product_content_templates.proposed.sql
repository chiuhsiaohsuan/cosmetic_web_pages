-- PROPOSED ONLY. Not executed. Review schema, backup, DDL recovery and least privileges first.
-- Independent copies of presentation layouts, never product prices/stock/images or order settings.
CREATE TABLE product_content_templates (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(80) NOT NULL,
 layout JSON NOT NULL,
 created_by INT NOT NULL,
 created_at DATETIME(3) NOT NULL,
 UNIQUE KEY uq_product_content_template_name(name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Admin application needs SELECT, INSERT, DELETE on this table; no DDL/GRANT privilege.
-- Products copy layouts; deleting a template does not modify any product.
