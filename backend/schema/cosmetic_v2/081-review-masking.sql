-- cosmetic_v2 081 :: 評論敏感字遮蔽. Applied after 080, as the same local DBA account.
-- A written review is no longer sent back for a word or two: the storefront shows those words as * (one per character)
-- and the member's own text stays as written (kept for 後台 records). Two sources of words:
--   review_masked_terms       敏感字詞清單 kept in 後台, used on every review (adding a word masks published reviews too);
--   product_reviews.mask_terms the extra words 後台 picked out of that one review while checking it (JSON array).
-- Grants: the site account gets SELECT, INSERT, DELETE on review_masked_terms; its existing UPDATE on product_reviews
-- covers the new column. The mall account gets nothing. Existing reviews are kept (mask_terms NULL).

CREATE TABLE `cosmetic_v2`.`review_masked_terms` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `term` varchar(30) NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_review_masked_term` (`term`),
  CONSTRAINT `chk_review_masked_term` CHECK (CHAR_LENGTH(TRIM(`term`)) BETWEEN 1 AND 30)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE `cosmetic_v2`.`product_reviews`
  ADD COLUMN `mask_terms` json DEFAULT NULL;

-- Starting list (療效用語 a cosmetic review may not carry); 後台 can add or delete words. Written only when empty.
INSERT INTO `cosmetic_v2`.`review_masked_terms` (`term`, `created_at`)
SELECT t.term, UTC_TIMESTAMP(3) FROM (
  SELECT '治療' AS term UNION ALL SELECT '治癒' UNION ALL SELECT '根治' UNION ALL SELECT '療效' UNION ALL SELECT '消炎'
  UNION ALL SELECT '抗發炎' UNION ALL SELECT '殺菌' UNION ALL SELECT '藥效' UNION ALL SELECT '痊癒' UNION ALL SELECT '醫治'
) t WHERE NOT EXISTS (SELECT 1 FROM `cosmetic_v2`.`review_masked_terms`);

GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`review_masked_terms` TO 'cosmetic_v2_app'@'127.0.0.1';
