-- cosmetic_v2 089 :: 問卷低分提醒. Applied after 088, as the same local DBA account. No new table, no new grant
-- (the site account already has SELECT, INSERT, UPDATE on survey_responses); the mall account gets nothing new.
-- A response is 低分 when any 星級評分 answer is 1–2 or any 推薦分數 answer is 0–6. The site marks it when the
-- answer is saved; 後台 (工作總覽, 問卷) lists the ones not yet followed up, and 標示已處理 records when and by whom.
-- Before 089 the site keeps saving answers without the mark and 後台 says 089 is not applied.

ALTER TABLE `cosmetic_v2`.`survey_responses`
  ADD COLUMN `low_score` tinyint(1) NOT NULL DEFAULT '0',
  ADD COLUMN `followed_up_at` datetime(3) NULL DEFAULT NULL,
  ADD COLUMN `followed_up_by` int DEFAULT NULL,
  ADD KEY `idx_survey_response_low` (`low_score`,`followed_up_at`);

-- Answers saved before 089 get the same mark (they then show as 待處理 once).
UPDATE `cosmetic_v2`.`survey_responses` r SET r.`low_score` = 1
WHERE r.`low_score` = 0 AND EXISTS (
  SELECT 1 FROM `cosmetic_v2`.`survey_questions` q
  WHERE q.`survey_id` = r.`survey_id` AND q.`type` IN ('rating','nps')
    AND JSON_TYPE(JSON_EXTRACT(r.`answers`, CONCAT('$."', q.`id`, '"'))) = 'INTEGER'
    AND CAST(JSON_EXTRACT(r.`answers`, CONCAT('$."', q.`id`, '"')) AS SIGNED) <= IF(q.`type` = 'rating', 2, 6));
