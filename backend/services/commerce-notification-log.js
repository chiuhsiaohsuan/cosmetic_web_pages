'use strict';
const crypto = require('node:crypto');
const P = require('./commerce-policy');
const S = require('./commerce-store');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
/** The order a notification is about, when its payload names one (digits only). */
function orderIdOf(payload) {
  const p = typeof payload === 'string' ? JSON.parse(payload) : payload || {};
  return /^[1-9]\d{0,19}$/.test(String(p.orderId ?? '')) ? String(p.orderId) : null;
}
async function list(c, env) {
  const [rows] = await c.query('SELECT CAST(n.id AS CHAR) AS id,n.user_id,n.kind,n.status,n.event_key,n.payload' +
    S.dateColumns('n', ['not_before', 'created_at', 'finished_at']) + ' FROM commerce_notifications n ORDER BY n.id DESC LIMIT 100');
  const candidates = rows.map(n => {
    const payload = typeof n.payload === 'string' ? JSON.parse(n.payload) : n.payload || {};
    const keys = [hash(P.VERSION + ':' + n.event_key)];
    if (/^[a-f0-9]{64}$/.test(payload.inAppEventKey || '')) keys.push(payload.inAppEventKey);
    // Older order notifications used a separate event-key format. Match both hashes exactly.
    const suffix = { order_created: 'created', order_cancelled: 'cancelled', payment_confirmed: 'payment_confirmed' }[n.kind];
    if (suffix && /^[1-9]\d*$/.test(String(payload.orderId))) {
      const event = `order:${payload.orderId}:${suffix}`;
      if (hash(event) === n.event_key) keys.push(hash(JSON.stringify([String(n.user_id), n.kind, event])));
    }
    return keys;
  });
  const keys = [...new Set(candidates.flat())];
  const [delivered] = keys.length ? await c.query('SELECT user_id,event_key FROM member_notifications WHERE event_key IN (' + keys.map(() => '?').join(',') + ')', keys) : [[]];
  const found = new Set(delivered.map(n => `${n.user_id}:${n.event_key}`));
  return rows.map(({ event_key, payload, ...n }, i) => ({ ...n,
    order_id: orderIdOf(payload),
    inAppDelivered: candidates[i].some(key => found.has(`${n.user_id}:${key}`)),
    lineEnabled: env.COMMERCE_LINE_SEND_APPROVED === 'true',
    lineKind: require('./commerce-line-kinds').pushesToLine(env, n.kind),
  }));
}
module.exports = { list };
