'use strict';
/**
 * 評論邀請: 3 days after an order with physical goods is completed (已完成), its member gets one in-app notice inviting
 * a review of what was bought (LINE only if COMMERCE_LINE_KINDS lists review_invite). Not sent when the member has
 * already reviewed anything from that order, for 點數兌換 orders, or for fully refunded ones. Only orders completed
 * within the last 10 days are invited, so turning this on does not reach old orders. No points are given.
 * Run by the commerce worker every 10 minutes; once per order (event key review:<orderId>:invite).
 */
const P = require('./commerce-policy');

const DAY = 86400000;
const WAIT_DAYS = 3, WINDOW_DAYS = 10, LIMIT = 100;
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');

/** Returns how many invitations were sent this run. */
async function run(c, { now = new Date(), limit = LIMIT } = {}) {
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(o.id AS CHAR) AS orderId,o.user_id AS userId
FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id JOIN users u ON u.id=o.user_id
WHERE o.order_status='已完成' AND o.shipped_at IS NOT NULL AND o.payment_method<>'points' AND t.refund_state<>'full'
  AND t.completed_at<=? AND t.completed_at>? AND u.role='member' AND u.status='active' AND u.is_deleted=0
  AND EXISTS(SELECT 1 FROM order_items oi JOIN product_families f ON f.id=oi.family_id_snapshot WHERE oi.order_id=o.id AND f.product_kind='fixed_physical')
  AND NOT EXISTS(SELECT 1 FROM product_reviews r WHERE r.order_id=o.id AND r.user_id=o.user_id)
  AND NOT EXISTS(SELECT 1 FROM commerce_notifications n WHERE n.event_key=CONCAT('review:',o.id,':invite'))
ORDER BY o.id LIMIT ?`, [P.sqlDate(new Date(now.getTime() - WAIT_DAYS * DAY)), P.sqlDate(new Date(now.getTime() - WINDOW_DAYS * DAY)), limit]);
  } catch (e) { if (missing(e)) return 0; throw e; }
  const N = require('./commerce-notifications');
  for (const r of rows) {
    await N.enqueue(c, { userId: r.userId, kind: 'review_invite', eventKey: `review:${r.orderId}:invite`, details: { orderId: r.orderId } });
  }
  return rows.length;
}

module.exports = { WAIT_DAYS, WINDOW_DAYS, run };
