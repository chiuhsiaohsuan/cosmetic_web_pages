SELECT (SELECT COUNT(*) FROM notification_attempts) AS attempts,(SELECT COUNT(*) FROM notification_send_reservations) AS reservations,(SELECT COUNT(*) FROM notification_outbox) AS outboxes;
SELECT status,COUNT(*) AS n FROM notification_outbox GROUP BY status;
SELECT COUNT(*) AS queued FROM notification_outbox WHERE status IN ('pending','retry');
SELECT COUNT(*) AS orphan_attempts FROM notification_attempts a LEFT JOIN notification_outbox o ON o.id=a.outbox_id WHERE o.id IS NULL;
SELECT COUNT(*) AS inconsistent_reservations FROM notification_send_reservations r LEFT JOIN notification_outbox o ON o.id=r.outbox_id LEFT JOIN notification_attempts a ON a.lease_token=r.lease_token WHERE o.id IS NULL OR a.id IS NULL OR a.outbox_id<>r.outbox_id OR o.retry_key<>r.retry_key OR a.retry_key<>r.retry_key;
SELECT COUNT(*) AS members,SUM(email NOT LIKE '%@example.test' OR role<>'user' OR name NOT IN ('Synthetic','P3 synthetic')) AS suspicious_members FROM users;
SELECT COUNT(*) AS orders,SUM(receiver_name NOT IN ('Synthetic','P3 synthetic') OR COALESCE(receiver_phone,'') NOT IN ('','0000000000') OR (COALESCE(receiver_email,'')<>'' AND receiver_email NOT LIKE '%@example.test') OR COALESCE(receiver_address,'') NOT IN ('','Synthetic only')) AS suspicious_orders FROM orders;
SELECT COUNT(*) AS bindings,SUM(line_user_id IS NOT NULL) AS linked_bindings FROM line_bindings;
SELECT COUNT(*) AS binding_audit_rows FROM line_binding_audit;
SELECT COUNT(*) AS oauth_state_rows FROM line_link_requests;
-- Known-synthetic binding provenance must be independently approved; format or current snapshots cannot prove it.
