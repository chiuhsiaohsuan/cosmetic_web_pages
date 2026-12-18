'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../services/cart-reminders');

function fake(carts) {
  const state = { carts, known: new Map(), notices: [] };
  const c = {
    async query(sql, p = []) {
      if (/FROM cart_item ci/.test(sql)) return [state.carts.map((x) => ({ userId: x.userId, content: x.content }))];
      if (/^SELECT user_id AS userId/.test(sql)) return [[...state.known.values()]];
      if (/^INSERT INTO cart_reminders/.test(sql)) { state.known.set(p[0], { userId: p[0], signature: p[1], firstSeen: p[2], sentAt: null }); return [{}]; }
      if (/^UPDATE cart_reminders/.test(sql)) { state.known.get(p[1]).sentAt = p[0]; return [{}]; }
      if (/^DELETE FROM cart_reminders/.test(sql)) { for (const id of p[0]) state.known.delete(id); return [{}]; }
      if (/INSERT INTO commerce_notifications/.test(sql)) { state.notices.push(p); return [{}]; }
      if (/member_notifications/.test(sql)) return [[]];
      throw Error('unexpected ' + sql);
    },
  };
  return { c, state };
}

test('購物車遺留提醒: once after a day with the same cart; a change restarts; an empty cart is forgotten', async () => {
  const { c, state } = fake([{ userId: 7, content: '10:1,11:2' }]);
  const t0 = new Date('2026-12-18T00:00:00Z'), hours = (h) => new Date(t0.getTime() + h * 3600e3);
  const enqueued = [];
  const N = require('../services/commerce-notifications');
  const real = N.enqueue;
  N.enqueue = async (_c, n) => { enqueued.push(n); };
  try {
    assert.equal(await R.run(c, { now: t0 }), 0);
    assert.equal(await R.run(c, { now: hours(23) }), 0);
    assert.equal(await R.run(c, { now: hours(25) }), 1);
    assert.equal(enqueued[0].kind, 'cart_reminder');
    assert.equal(enqueued[0].userId, 7);
    assert.equal(await R.run(c, { now: hours(50) }), 0, 'only once for the same cart');
    state.carts = [{ userId: 7, content: '10:2,11:2' }];
    assert.equal(await R.run(c, { now: hours(51) }), 0);
    assert.equal(await R.run(c, { now: hours(76) }), 1, 'a changed cart is reminded again a day later');
    state.carts = [];
    await R.run(c, { now: hours(77) });
    assert.equal(state.known.size, 0);
  } finally { N.enqueue = real; }
});

test('購物車遺留提醒 before schema 074 does nothing', async () => {
  const c = { query: async () => { throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.equal(await R.run(c), 0);
});
