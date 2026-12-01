-- Draft only. Apply through an approved migration process; not executed by the app.
CREATE TABLE home_banners (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  image_path VARCHAR(255) NOT NULL,
  alt_text VARCHAR(150) NOT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_home_banners_public (is_active, sort_order, id),
  CONSTRAINT chk_home_banner_active CHECK (is_active IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Preserve the current homepage when management is first provisioned.
INSERT INTO home_banners(image_path,alt_text,sort_order,is_active) VALUES
('2026海報(1).png','承檍品牌主視覺 1',10,TRUE),
('2026海報(2).png','承檍品牌主視覺 2',20,TRUE),
('2026海報(3).png','承檍品牌主視覺 3',30,TRUE),
('2026海報(4).png','承檍品牌主視覺 4',40,TRUE),
('海鑽石KV.jpg','海鑽石系列',50,TRUE);
-- Application grants required on this table only: SELECT, INSERT, UPDATE, DELETE.
-- Migration account owns DDL. Do not grant DDL or GRANT OPTION to the application.
