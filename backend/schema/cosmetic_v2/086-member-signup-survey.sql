-- cosmetic_v2 086 :: 註冊問卷：職業（選填）與得知管道. Applied after 085, as the same local DBA account.
-- The registration form now asks 職業 (optional, free text) and 得知管道 (one of 親友介紹 / 社群媒體 / 現場體驗 / 其他；
-- 其他 asks for a short note). Admins see both in the member's details.
-- Existing members are unchanged (NULL: registered before these questions existed; they are not asked again).
-- Grants: unchanged (the site account already has SELECT, INSERT, UPDATE on users).
ALTER TABLE `cosmetic_v2`.`users`
  ADD COLUMN `occupation` varchar(50) NULL DEFAULT NULL,
  ADD COLUMN `signup_source` enum('friend','social','onsite','other') NULL DEFAULT NULL,
  ADD COLUMN `signup_source_note` varchar(50) NULL DEFAULT NULL;
