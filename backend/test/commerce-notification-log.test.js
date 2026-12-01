'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { list } = require('../services/commerce-notification-log');
const P = require('../services/commerce-policy');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
test('notification log verifies both historical order formats and explicit delivery links without inventing delivery', async () => {
  const event = 'order:42:created', legacyKey = hash(JSON.stringify(['6', 'order_created', event]));
  const rows = [
    { id: '1', user_id: 6, kind: 'order_created', status: 'pending', event_key: hash(event), payload: {orderId: '42'} },
    { id: '2', user_id: 6, kind: 'payment_confirmed', status: 'pending', event_key: 'order:42:payment_confirmed', payload: {} },
    { id: '3', user_id: 6, kind: 'shipment_updated', status: 'pending', event_key: 'shipment-event', payload: JSON.stringify({inAppEventKey:'a'.repeat(64)}) },
    { id: '4', user_id: 7, kind: 'shipment_updated', status: 'pending', event_key: 'other-event', payload: {inAppEventKey:'a'.repeat(64)} },
  ];
  const c = { query: async (sql, keys) => {
    if (sql.includes('FROM commerce_notifications')) return [rows];
    assert.ok(keys.includes(legacyKey));
    return [[{user_id:6,event_key:legacyKey}, {user_id:6,event_key:hash(P.VERSION+':order:42:payment_confirmed')}, {user_id:6,event_key:'a'.repeat(64)}]];
  }};
  const result = await list(c, {});
  assert.deepEqual(result.map(n=>n.inAppDelivered), [true,true,true,false]);
  assert.ok(result.every(n=>n.lineEnabled===false && n.status==='pending' && !('payload' in n)));
});

test('notification log names the related order from the payload, digits only', async () => {
  const { list } = require('../services/commerce-notification-log');
  const rows = [
    { id: '1', user_id: 6, kind: 'order_created', status: 'pending', event_key: 'a'.repeat(64), payload: JSON.stringify({ orderId: '12' }) },
    { id: '2', user_id: 6, kind: 'points_available', status: 'pending', event_key: 'b'.repeat(64), payload: { orderId: '1; DROP' } },
  ];
  const c = { query: async (sql) => (sql.includes('FROM commerce_notifications') ? [rows] : [[]]) };
  const out = await list(c, {});
  assert.equal(out[0].order_id, '12');
  assert.equal(out[1].order_id, null);
});
