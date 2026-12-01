-- Additive MySQL 8 migration. Run during a reviewed maintenance window, on a local copy first.
-- Canonical names use the supplied products.category collation: utf8mb4_general_ci.
-- Trim boundary whitespace only. Case/accent variants are AMBIGUOUS and remain unmapped.
CREATE TABLE IF NOT EXISTS product_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
  slug VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  show_in_nav BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_product_categories_name(name),
  UNIQUE KEY uq_product_categories_slug(slug),
  INDEX idx_product_categories_display(is_active,sort_order,id),
  CONSTRAINT chk_category_sort CHECK(sort_order >= 0),
  CONSTRAINT chk_category_active CHECK(is_active IN (0,1)),
  CONSTRAINT chk_category_nav CHECK(show_in_nav IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
DROP PROCEDURE IF EXISTS migrate_product_categories_002;
DELIMITER //
CREATE PROCEDURE migrate_product_categories_002()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='product_categories' AND column_name='name' AND column_type='varchar(50)' AND collation_name='utf8mb4_general_ci')
    OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='product_categories' AND column_name='id' AND column_type='bigint unsigned') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Existing product_categories schema differs; review manually';
  END IF;
  IF NOT EXISTS (SELECT index_name FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='product_categories' AND non_unique=0 GROUP BY index_name HAVING COUNT(*)=1 AND MAX(column_name)='name')
    OR NOT EXISTS (SELECT index_name FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='product_categories' AND non_unique=0 GROUP BY index_name HAVING COUNT(*)=1 AND MAX(column_name)='slug') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Category unique name and slug constraints required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='products' AND column_name='category_id') THEN
    ALTER TABLE products ADD COLUMN category_id BIGINT UNSIGNED NULL,
      ADD INDEX idx_products_category(category_id),
      ADD CONSTRAINT fk_products_category FOREIGN KEY(category_id) REFERENCES product_categories(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='products' AND column_name='category_id' AND column_type='bigint unsigned')
    OR NOT EXISTS (SELECT 1 FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND table_name='products' AND column_name='category_id' AND referenced_table_name='product_categories' AND referenced_column_name='id') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Existing category_id type or foreign key differs; review manually';
  END IF;
  -- Temporary snapshot prevents MySQL target-table reads during updates.
  DROP TEMPORARY TABLE IF EXISTS category_candidates_002;
  CREATE TEMPORARY TABLE category_candidates_002 (
    name VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
    slug VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
  );
  INSERT INTO category_candidates_002(name,slug)
  SELECT MIN(normalized),CONCAT('legacy-',LEFT(SHA2(MIN(normalized),256),32)) FROM (
    SELECT REGEXP_REPLACE(CONVERT(category USING utf8mb4),'^[[:space:]]+|[[:space:]]+$','') COLLATE utf8mb4_general_ci AS normalized
    FROM products WHERE category_id IS NULL
  ) names
  WHERE CHAR_LENGTH(normalized) BETWEEN 1 AND 50 AND normalized NOT REGEXP '[[:cntrl:]]'
  GROUP BY normalized HAVING COUNT(DISTINCT BINARY normalized)=1;
  INSERT INTO product_categories(name,slug)
  SELECT x.name,x.slug FROM category_candidates_002 x
  WHERE NOT EXISTS (SELECT 1 FROM product_categories c WHERE c.name=x.name OR c.slug=x.slug);
  -- Exact normalized spelling required even if collation compares names equal.
  SET @category_update_002=CONCAT('UPDATE products p JOIN category_candidates_002 x
    ON BINARY x.name=BINARY REGEXP_REPLACE(CONVERT(p.category USING utf8mb4),''^[[:space:]]+|[[:space:]]+$'','''')
    JOIN product_categories c ON BINARY c.name=BINARY x.name
    SET p.category_id=c.id,p.category=c.name',
    IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='products' AND column_name='updated_at'),',p.updated_at=p.updated_at',''),
    ' WHERE p.category_id IS NULL');
  PREPARE category_stmt_002 FROM @category_update_002;
  EXECUTE category_stmt_002;
  DEALLOCATE PREPARE category_stmt_002;
  DROP TEMPORARY TABLE category_candidates_002;
END//
CALL migrate_product_categories_002()//
DROP PROCEDURE migrate_product_categories_002//
DELIMITER ;
-- REQUIRED review output: blank, ambiguous, control-character or colliding names.
-- Never assign a guessed default category. Rerun does not touch linked products or admin edits.
SELECT id AS unresolved_product_id,category AS original_category,
  CASE WHEN category IS NULL OR NOT REGEXP_LIKE(category,'[^[:space:]]') THEN 'blank'
    WHEN CHAR_LENGTH(REGEXP_REPLACE(category,'^[[:space:]]+|[[:space:]]+$',''))>50 THEN 'name exceeds 50 characters'
    WHEN REGEXP_REPLACE(category,'^[[:space:]]+|[[:space:]]+$','') REGEXP '[[:cntrl:]]' THEN 'control character'
    ELSE 'ambiguous collation or existing name/slug conflict' END AS review_reason
FROM products WHERE category_id IS NULL ORDER BY id;
