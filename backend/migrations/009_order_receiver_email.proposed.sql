-- PROPOSAL ONLY: do not execute without separate approval and live SHOW CREATE TABLE.
-- Scope: existing synthetic 33308 database ONLY. No production target is assumed.
-- Archived source metadata: VARCHAR(200), utf8mb4_0900_ai_ci, NULL DEFAULT NULL.
-- Confirm the same attributes on 33308 before applying. DDL implicitly commits;
-- metadata locking/rebuild behavior must be checked before an approved execution.
ALTER TABLE `cosmetic_test_member_20261022_64c9ab31`.`orders`
  MODIFY COLUMN `receiver_email` VARCHAR(254)
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL DEFAULT NULL;
