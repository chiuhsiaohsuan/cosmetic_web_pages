'use strict';
/**
 * 購物車遺留提醒 (schema 074): a member's cart that has held the same goods for a day without a checkout gets one
 * in-app notice (LINE only if COMMERCE_LINE_KINDS lists cart_reminder). Changing the cart starts the wait again; an
 * empty cart (checked out or cleared) forgets it. Run by the commerce worker every few minutes.
 */
const crypto = require('node:crypto');
const WAIT_MS = 24 * 3600 * 1000;
const missing = (e) => e?.code === 'ER_NO_SUCH_TABLE';

/** Returns how many reminders were sent this run. */
async function run(c, { now = new Date(), limit = 200, wait = WAIT_MS } = {}) {
  let carts, known;
  try {
    [carts] = await c.query(`SELECT ci.user_id AS userId, GROUP_CONCAT(CONCAT(ci.product_id,':',ci.quantity) ORDER BY ci.product_id SEPARATOR ',') AS content
FROM cart_item ci JOIN users u ON u.id=ci.user_id WHERE u.status='active' AND u.is_deleted=0 GROUP BY ci.user_id`);
    [known] = await c.query('SELECT user_id AS userId, cart_signature AS signature, first_seen_at AS firstSeen, sent_at AS sentAt FROM cart_reminders FOR UPDATE');
  } catch (e) { if (missing(e)) return 0; throw e; }
  const byUser = new Map(known.map((k) => [String(k.userId), k]));
  const live = new Set();
  let sent = 0;
  const N = require('./commerce-notifications');
  for (const cart of carts) {
    const id = String(cart.userId);
    live.add(id);
    const signature = crypto.createHash('sha256').update(String(cart.content)).digest('hex');
    const k = byUser.get(id);
    if (!k || k.signature !== signature) {
      await c.query('INSERT INTO cart_reminders(user_id,cart_signature,first_seen_at,sent_at) VALUES(?,?,?,NULL) ON DUPLICATE KEY UPDATE cart_signature=VALUES(cart_signature),first_seen_at=VALUES(first_seen_at),sent_at=NULL', [cart.userId, signature, now]);
      continue;
    }
    if (k.sentAt || now.getTime() - new Date(k.firstSeen).getTime() < wait || sent >= limit) continue;
    await N.enqueue(c, { userId: cart.userId, kind: 'cart_reminder', eventKey: `cart:${id}:${signature.slice(0, 32)}:${new Date(k.firstSeen).getTime()}` });
    await c.query('UPDATE cart_reminders SET sent_at=? WHERE user_id=?', [now, cart.userId]);
    sent++;
  }
  const gone = known.filter((k) => !live.has(String(k.userId))).map((k) => k.userId);
  if (gone.length) await c.query('DELETE FROM cart_reminders WHERE user_id IN (?)', [gone]);
  return sent;
}

module.exports = { WAIT_MS, run };
