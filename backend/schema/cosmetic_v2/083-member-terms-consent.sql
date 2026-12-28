-- cosmetic_v2 083 :: 註冊同意會員權益與條款及隱私權政策. Applied after 082, as the same local DBA account.
-- The registration form now requires ticking 「我已閱讀並同意《會員權益與條款》及《隱私權政策》」; the server refuses a
-- registration without it and records when it was given and which version of the terms (e.g. '2026-12-25').
-- Existing members are unchanged (NULL: registered before this consent existed; they are not asked again).
-- Grants: unchanged (the site account already has SELECT, INSERT, UPDATE on users).
ALTER TABLE `cosmetic_v2`.`users`
  ADD COLUMN `terms_accepted_at` datetime NULL DEFAULT NULL,
  ADD COLUMN `terms_version` varchar(20) NULL DEFAULT NULL;
