'use strict';
// Offline configuration only; does not open a connection or create fixtures.
const baseline=require('../../verification/mysql/phase4-schema-static.json').tables.map(t=>t.name);
const commerce=Object.keys(require('../../backend/services/commerce-store').CONTRACT);
const booking=['service_schedule_rules','service_schedule_resources','service_schedule_slots','service_booking_requests','service_resource_qualifications'];
const mall=['points_mall_fulfillment','points_mall_shipping_receipts','points_mall_cancellations','points_mall_cancellation_lots'];
// Current commerce validation requires 033; its refund-item table must also be protected.
const tables=Object.freeze([...new Set([...baseline,...commerce,...booking,...mall])]);
// Proposed ceilings, not authorization to create any of these records.
const limits=Object.freeze({users:2,business_divisions:1,product_category_groups:1,product_categories:1,
 product_media_assets:1,product_families:1,products:1,member_addresses:1,
 points_accounts:1,points_lots:2,points_transactions:12,points_allocations:24,
 points_admin_audit:4,orders:3,order_items:3,order_requests:12,points_redemption_orders:3,
 points_redemption_items:3,sku_inventory_movements:6,commerce_admin_audit:12,
 points_mall_fulfillment:3,points_mall_shipping_receipts:3,points_mall_cancellations:3,
 points_mall_cancellation_lots:6,shipments:3});
function sessionStatement(sql){return /^SET SESSION time_zone='\+00:00'$/i.test(sql)||
 /^SET TRANSACTION ISOLATION LEVEL (READ COMMITTED|REPEATABLE READ), READ (ONLY|WRITE)$/i.test(sql);}
module.exports={tables,limits,sessionStatement};
