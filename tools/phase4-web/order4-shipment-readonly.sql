-- READ ONLY. Run with cosmetic_phase4_app after stopping the web test.
-- No worker, DML, DDL, cleanup or credential output.
SET @phase4_read_guard = (
  VERSION()='8.4.13'
  AND @@server_uuid='8264d309-dad9-11f1-8f2b-bcfce7f2591c'
  AND @@port=33386 AND @@bind_address='127.0.0.1'
  AND DATABASE()='cosmetic_e2e_phase4_20261108'
  AND CURRENT_USER()='cosmetic_phase4_app@127.0.0.1'
  AND CURRENT_ROLE()='NONE'
);
SELECT IF(@phase4_read_guard,'IDENTITY_PASS','STOP_WRONG_TARGET') AS identity_result,
 VERSION() AS version, @@server_uuid AS server_uuid, @@port AS port,
 DATABASE() AS selected_schema, CURRENT_USER() AS account, CURRENT_ROLE() AS active_role;
SHOW GRANTS;
-- If identity_result is not IDENTITY_PASS, STOP. All data queries also require guard.
START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
SELECT o.id,o.order_status,o.payment_status,o.total_amount,
 o.shipped_at AS shipped_at_stored_timezone_unverified
FROM orders o JOIN users u ON u.id=o.user_id
WHERE @phase4_read_guard=1 AND o.id=4
 AND u.email='web-e1c4f90f5b494e8a-member@example.invalid';

SELECT s.id,s.order_id,s.carrier_name,s.carrier_code,s.tracking_number,s.tracking_url,
 s.logistics_status,s.source,s.shipped_at AS shipped_at_stored_timezone_unverified,
 s.status_updated_at AS status_updated_at_stored_timezone_unverified,
 (s.shipped_at=o.shipped_at) AS first_shipment_times_match
FROM shipments s JOIN orders o ON o.id=s.order_id JOIN users u ON u.id=o.user_id
WHERE @phase4_read_guard=1 AND o.id=4
 AND u.email='web-e1c4f90f5b494e8a-member@example.invalid' ORDER BY s.id;

SELECT p.id,p.name,p.stock,oi.quantity,oi.price
FROM order_items oi JOIN products p ON p.id=oi.product_id
WHERE @phase4_read_guard=1 AND oi.order_id=4
 AND p.name='WEB-e1c4f90f5b494e8a-beauty';

SELECT n.id,n.user_id,n.kind,n.event_key,n.status,
 JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.orderId')) AS payload_order_id,n.created_at,
 CASE WHEN n.kind='shipment_dispatched' THEN
 n.event_key=SHA2(CONCAT('shipment:',s.id,':dispatched'),256) ELSE NULL END AS dispatch_key_matches
FROM commerce_notifications n JOIN orders o ON o.user_id=n.user_id
JOIN shipments s ON s.order_id=o.id JOIN users u ON u.id=o.user_id
WHERE @phase4_read_guard=1 AND o.id=4
 AND u.email='web-e1c4f90f5b494e8a-member@example.invalid'
 AND JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.orderId'))='4'
 AND n.kind IN ('shipment_updated','shipment_dispatched') ORDER BY n.id;

SELECT n.id,n.user_id,n.kind,n.category,n.reference_id,n.event_key,n.created_at,n.read_at
FROM member_notifications n JOIN users u ON u.id=n.user_id
WHERE @phase4_read_guard=1 AND u.email='web-e1c4f90f5b494e8a-member@example.invalid'
 AND n.reference_id='4' AND n.kind IN ('shipment_updated','shipment_dispatched') ORDER BY n.id;

SELECT 'commerce_outbox' AS object_type,n.kind,COUNT(*) AS rows_count,
 SUM(n.status='pending') AS pending_count,COUNT(DISTINCT n.event_key) AS distinct_event_keys
FROM commerce_notifications n JOIN users u ON u.id=n.user_id
WHERE @phase4_read_guard=1 AND u.email='web-e1c4f90f5b494e8a-member@example.invalid'
 AND JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.orderId'))='4'
 AND n.kind IN ('shipment_updated','shipment_dispatched') GROUP BY n.kind
UNION ALL
SELECT 'in_app',n.kind,COUNT(*),NULL,COUNT(DISTINCT n.event_key)
FROM member_notifications n JOIN users u ON u.id=n.user_id
WHERE @phase4_read_guard=1 AND u.email='web-e1c4f90f5b494e8a-member@example.invalid'
 AND n.reference_id='4' AND n.kind IN ('shipment_updated','shipment_dispatched') GROUP BY n.kind;
COMMIT;
SHOW WARNINGS;
-- Expected: one shipment; stock=8; qty=2; price=19; total=118;
-- First raw timestamps equal; historic #4 timezone is UNVERIFIED, not asserted UTC.
-- Four summary rows: one per kind per channel, each count=1.
-- Both outbox rows pending, dispatch_key_matches=1. No delivery PASS implied.
-- Unexpected rows, errors or warnings: stop; preserve evidence; no retries/cleanup.
