-- READ ONLY. Fixed synthetic order 5 / WEB-07bf922cf8cc45b7.
-- Stored commerce dates are UTC; Taipei display uses +08:00 explicitly.
SELECT 'ORDER5_BOOKING_REVIEW_BEGIN' AS marker;
SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,
 @@bind_address AS bind_address,DATABASE() AS selected_schema,
 CURRENT_USER() AS account,CURRENT_ROLE() AS active_role,
 UTC_TIMESTAMP(3) AS checked_at_utc;
SHOW WARNINGS;

SELECT o.id AS order_id,o.order_status,o.payment_status,o.total_amount,
 t.kind,t.goods_paid,t.shipping_paid,t.refund_state,e.status AS entitlement_status,
 e.product_id,u.email,
 (SELECT COUNT(*) FROM service_appointments a WHERE a.order_id=o.id) AS appointment_count,
 (SELECT COUNT(*) FROM service_booking_requests r WHERE r.order_id=o.id AND r.status='approved') AS approved_requests,
 (SELECT COUNT(*) FROM service_booking_requests r WHERE r.order_id=o.id AND r.status='pending' AND r.expires_at>UTC_TIMESTAMP(3)) AS live_holds
FROM orders o JOIN users u ON u.id=o.user_id
JOIN commerce_order_terms t ON t.order_id=o.id
JOIN service_entitlements e ON e.order_id=o.id AND e.user_id=u.id
WHERE o.id=5 AND u.email='web-07bf922cf8cc45b7-member@example.invalid';
SHOW WARNINGS;

SELECT r.id AS request_id,r.status,r.version,r.appointment_id,
 a.status AS appointment_status,a.version AS appointment_version,
 a.slot_id,s.capacity,s.status AS slot_status,x.name AS resource_name,
 CONVERT_TZ(a.starts_at,'+00:00','+08:00') AS starts_at_taipei,
 CONVERT_TZ(a.ends_at,'+00:00','+08:00') AS ends_at_taipei,
 a.updated_at AS appointment_updated_at_utc,
 (r.user_id=a.user_id AND r.slot_id=a.slot_id AND r.starts_at=a.starts_at AND r.ends_at=a.ends_at) AS request_matches_appointment,
 (SELECT COUNT(*) FROM service_appointments other WHERE other.status='scheduled'
   AND (other.slot_id=s.id OR (other.slot_id IS NULL AND other.starts_at<s.ends_at AND other.ends_at>s.starts_at))) AS scheduled_occupancy,
 (SELECT COUNT(*) FROM service_booking_requests hold WHERE hold.slot_id=s.id
   AND hold.status='pending' AND hold.expires_at>UTC_TIMESTAMP(3)) AS live_hold_occupancy
FROM service_booking_requests r
JOIN service_appointments a ON a.id=r.appointment_id AND a.order_id=r.order_id
JOIN orders o ON o.id=r.order_id JOIN users u ON u.id=o.user_id
JOIN service_schedule_slots s ON s.id=a.slot_id
JOIN service_schedule_resources x ON x.id=s.resource_id
WHERE r.order_id=5 AND u.email='web-07bf922cf8cc45b7-member@example.invalid'
ORDER BY r.id;
SHOW WARNINGS;

SELECT n.id,n.kind,n.event_key,n.status,n.appointment_id,n.appointment_version,
 n.not_before AS not_before_utc,
 CONVERT_TZ(n.not_before,'+00:00','+08:00') AS not_before_taipei,
 n.created_at AS created_at_utc,n.finished_at AS finished_at_utc,
 JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.orderId')) AS payload_order_id,
 JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.startsAt')) AS payload_starts_at,
 JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.text')) AS notification_text
FROM commerce_notifications n JOIN users u ON u.id=n.user_id
WHERE u.email='web-07bf922cf8cc45b7-member@example.invalid'
 AND (JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.orderId'))='5'
   OR n.appointment_id IN (SELECT a.id FROM service_appointments a WHERE a.order_id=5))
ORDER BY n.id;
SHOW WARNINGS;

SELECT a.id AS appointment_id,a.version,
 CASE WHEN a.starts_at-INTERVAL 24 HOUR>=a.updated_at THEN 1 ELSE 0 END AS expected_24h_reminder,
 CASE WHEN a.starts_at-INTERVAL 2 HOUR>=a.updated_at THEN 1 ELSE 0 END AS expected_2h_reminder,
 (SELECT COUNT(*) FROM commerce_notifications n WHERE n.appointment_id=a.id
   AND n.appointment_version=a.version AND n.kind='appointment_confirmed') AS confirmation_count,
 (SELECT COUNT(*) FROM commerce_notifications n WHERE n.appointment_id=a.id
   AND n.appointment_version=a.version AND n.kind='appointment_reminder'
   AND n.not_before=a.starts_at-INTERVAL 24 HOUR) AS actual_24h_reminder,
 (SELECT COUNT(*) FROM commerce_notifications n WHERE n.appointment_id=a.id
   AND n.appointment_version=a.version AND n.kind='appointment_reminder'
   AND n.not_before=a.starts_at-INTERVAL 2 HOUR) AS actual_2h_reminder
FROM service_appointments a JOIN users u ON u.id=a.user_id
WHERE a.order_id=5 AND u.email='web-07bf922cf8cc45b7-member@example.invalid';
SHOW WARNINGS;

SELECT n.id,n.kind,n.category,n.reference_id,n.title,n.summary,n.read_at
FROM member_notifications n JOIN users u ON u.id=n.user_id
WHERE u.email='web-07bf922cf8cc45b7-member@example.invalid'
 AND n.kind IN ('booking_request_received','appointment_confirmed','appointment_reminder')
ORDER BY n.id;
SHOW WARNINGS;
SELECT 'ORDER5_BOOKING_REVIEW_END' AS marker;
