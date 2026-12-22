-- cosmetic_v2 076 :: 線上客服 (the 客服 button at the storefront's bottom right). Applied after 075, as the same local DBA
-- account. Grants are listed at the end; the mall account gets nothing. No change to existing tables or rows.
--
-- chat_conversations: one thread per member (uq_chat_conversations_user), or one per guest browser. A guest gives a
-- 稱呼 and an e-mail first; the browser keeps a random token and only its sha256 (token_hash) is stored here.
-- ip_hash is an HMAC of the visitor's IP, used only to limit how many guest threads one address opens.
-- status: open until 後台 marks it 已處理 (closed); the customer's next message opens it again.
-- unread_admin / unread_customer: messages the other side has not opened yet (後台 to-do number, the button's dot).
-- A thread with no message for 365 days is deleted by the commerce worker, with its messages.
CREATE TABLE `cosmetic_v2`.`chat_conversations` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int DEFAULT NULL,
  `guest_name` varchar(30) DEFAULT NULL,
  `guest_email` varchar(254) DEFAULT NULL,
  `token_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `ip_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  `status` enum('open','closed') NOT NULL DEFAULT 'open',
  `unread_admin` smallint unsigned NOT NULL DEFAULT '0',
  `unread_customer` smallint unsigned NOT NULL DEFAULT '0',
  `last_sender` enum('customer','admin') DEFAULT NULL,
  `last_preview` varchar(80) NOT NULL DEFAULT '',
  `last_message_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_chat_conversations_user` (`user_id`),
  UNIQUE KEY `uq_chat_conversations_token` (`token_hash`),
  KEY `idx_chat_conversations_inbox` (`status`,`last_message_at`),
  KEY `idx_chat_conversations_ip` (`ip_hash`,`created_at`),
  KEY `idx_chat_conversations_last` (`last_message_at`),
  CONSTRAINT `fk_chat_conversations_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_chat_conversations_who` CHECK ((((`user_id` is not null) and (`token_hash` is null) and (`guest_name` is null)
      and (`guest_email` is null)) or ((`user_id` is null) and (`token_hash` is not null)
      and (char_length(trim(coalesce(`guest_name`,''))) between 1 and 30) and (char_length(coalesce(`guest_email`,'')) between 3 and 254))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- chat_messages: plain text only (no files or links turned into HTML), at most 1000 characters.
-- admin_user_id is who answered (kept NULL if that admin account is deleted).
CREATE TABLE `cosmetic_v2`.`chat_messages` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `conversation_id` bigint unsigned NOT NULL,
  `sender` enum('customer','admin') NOT NULL,
  `admin_user_id` int DEFAULT NULL,
  `body` text NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_chat_messages_conversation` (`conversation_id`,`id`),
  KEY `fk_chat_messages_admin` (`admin_user_id`),
  CONSTRAINT `fk_chat_messages_conversation` FOREIGN KEY (`conversation_id`) REFERENCES `chat_conversations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_chat_messages_admin` FOREIGN KEY (`admin_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `chk_chat_messages_body` CHECK ((char_length(trim(`body`)) between 1 and 1000))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- chat_settings: one row. enabled shows or hides the 客服 button; hours and note are what the chat window shows.
CREATE TABLE `cosmetic_v2`.`chat_settings` (
  `id` tinyint unsigned NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `hours` varchar(60) NOT NULL,
  `note` varchar(120) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_chat_settings_one` CHECK ((`id` = 1)),
  CONSTRAINT `chk_chat_settings_text` CHECK (((char_length(trim(`hours`)) between 1 and 60) and (char_length(trim(`note`)) between 1 and 120)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO `cosmetic_v2`.`chat_settings` (`id`,`enabled`,`hours`,`note`,`updated_at`)
VALUES (1,1,'週一至週五 10:00–18:00','非客服時間的訊息會在下個工作日回覆',UTC_TIMESTAMP(3));

GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`chat_conversations` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, INSERT, DELETE ON `cosmetic_v2`.`chat_messages` TO 'cosmetic_v2_app'@'127.0.0.1';
GRANT SELECT, UPDATE ON `cosmetic_v2`.`chat_settings` TO 'cosmetic_v2_app'@'127.0.0.1';
