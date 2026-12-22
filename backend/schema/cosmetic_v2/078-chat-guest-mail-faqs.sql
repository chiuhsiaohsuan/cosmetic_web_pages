-- cosmetic_v2 078 :: 線上客服 guest reply e-mail and 常見問題. Applied after 077, as the same local DBA account.
-- Grants are listed at the end; the mall account gets nothing. Existing rows are kept.

-- chat_conversations.guest_mailed_at: when the guest was e-mailed the 客服 answers they had not read yet.
-- The API e-mails a guest once an answer has stayed unread for 3 minutes; more answers before they read them add no
-- further e-mail. The next answer after they have read everything clears it, so that answer may be e-mailed again.
ALTER TABLE `cosmetic_v2`.`chat_conversations`
  ADD COLUMN `guest_mailed_at` datetime(3) DEFAULT NULL AFTER `last_message_at`;

-- chat_faqs: the questions shown as buttons in the storefront chat window; a click shows the answer at once, without
-- waiting for 客服 and without starting a thread. At most 12, checked by the API; sort_order orders the buttons.
CREATE TABLE `cosmetic_v2`.`chat_faqs` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `question` varchar(30) NOT NULL,
  `answer` text NOT NULL,
  `sort_order` smallint unsigned NOT NULL DEFAULT '0',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_chat_faqs_sort` (`sort_order`,`id`),
  CONSTRAINT `chk_chat_faqs_text` CHECK (((char_length(trim(`question`)) between 1 and 30) and (char_length(trim(`answer`)) between 1 and 1000)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`chat_faqs` TO 'cosmetic_v2_app'@'127.0.0.1';
