-- cosmetic_v2 053 :: 事業部副標 (business division page copy, edited in 後台 › 商品分類).
-- Each division page shows a small English eyebrow above its name and a one-line intro below it. They were fixed
-- in the front-end code; they are now two optional columns (NULL = not shown). Existing rows get the copy the
-- site showed so far, so nothing changes on screen until the admin edits it. No new table, FK, CHECK or grant
-- (the site account already has SELECT/INSERT/UPDATE on business_divisions). Applied after 052, as the same local
-- DBA account.
ALTER TABLE `cosmetic_v2`.`business_divisions`
  ADD COLUMN `eyebrow` varchar(60) DEFAULT NULL AFTER `name`,
  ADD COLUMN `intro` varchar(200) DEFAULT NULL AFTER `eyebrow`;

UPDATE `cosmetic_v2`.`business_divisions` SET `eyebrow` = 'BEAUTY & CARE', `intro` = '從每日保養到細緻護理，探索照顧自己的方式。'
  WHERE `code` = 'beauty' AND `eyebrow` IS NULL AND `intro` IS NULL;
UPDATE `cosmetic_v2`.`business_divisions` SET `eyebrow` = 'FOOD & WELLNESS', `intro` = '分享日常的美好滋味，認識食品與營養的多元選擇。'
  WHERE `code` = 'food' AND `eyebrow` IS NULL AND `intro` IS NULL;
UPDATE `cosmetic_v2`.`business_divisions` SET `eyebrow` = 'AGRICULTURE & LIFE', `intro` = '從土地到生活，探索農業生技與季節的自然滋味。'
  WHERE `code` = 'agriculture' AND `eyebrow` IS NULL AND `intro` IS NULL;
