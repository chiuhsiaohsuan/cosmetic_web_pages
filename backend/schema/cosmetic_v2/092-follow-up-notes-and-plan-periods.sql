-- cosmetic_v2 092 :: 低分回覆處理備註 and 儲值方案上架期間. Applied after 091, as the same local DBA account.
-- No new table, no new grant (the site account already has SELECT, INSERT, UPDATE on survey_responses and
-- stored_value_plans); the mall account gets nothing new.
-- survey_responses.follow_up_note: 標示已處理 may keep a short note of what was done (for example: 已電話聯繫，下次療程
--   加贈保養); 改回待處理 clears it. Before 092 the site still records 已處理 without the note.
-- stored_value_plans.start_date / end_date: optional Taipei calendar dates (both inclusive). Outside them a plan is not
--   offered to members and cannot be paid online; the 後台 still lists it (未開始 / 已結束) and may use it for 門市儲值.
--   Before 092 every 啟用 plan is offered, as in 091.

ALTER TABLE `cosmetic_v2`.`survey_responses`
  ADD COLUMN `follow_up_note` varchar(200) NULL DEFAULT NULL AFTER `followed_up_by`;

ALTER TABLE `cosmetic_v2`.`stored_value_plans`
  ADD COLUMN `start_date` date NULL DEFAULT NULL AFTER `sort_order`,
  ADD COLUMN `end_date` date NULL DEFAULT NULL AFTER `start_date`,
  ADD CONSTRAINT `chk_stored_value_plan_period` CHECK (((`start_date` is null) or (`end_date` is null) or (`start_date` <= `end_date`)));
