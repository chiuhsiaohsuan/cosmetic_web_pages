-- PROPOSAL ONLY. Never run against production or existing P3 acceptance databases.
-- New, separately approved synthetic schema only; users.id must be INT signed
-- and InnoDB (verified synthetic fixture). Stop if actual parent type differs.
-- No backfill: emit only new trusted events after feature enablement.
CREATE TABLE member_notifications (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 user_id INT NOT NULL,
 event_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 kind VARCHAR(40) NOT NULL,
 category VARCHAR(20) NOT NULL,
 reference_id VARCHAR(64) NOT NULL,
 title VARCHAR(100) NOT NULL,
 summary VARCHAR(300) NOT NULL,
 created_at DATETIME(3) NOT NULL,
 read_at DATETIME(3) NULL,
 PRIMARY KEY (id),
 UNIQUE KEY uq_member_notification_event (user_id,event_key),
 KEY idx_member_notification_unread (user_id,read_at,id),
 KEY idx_member_notification_list (user_id,id),
 KEY idx_member_notification_category (user_id,category,id),
 CONSTRAINT fk_member_notification_user FOREIGN KEY (user_id) REFERENCES users(id),
 CHECK (category IN ('order','payment','shipment','security','points'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Application: SELECT, INSERT; UPDATE(read_at) only. No DELETE or DDL.
-- All producers insert on the same transaction connection as the source event.
