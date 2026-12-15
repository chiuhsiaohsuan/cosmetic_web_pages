'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../services/guest-buyers');
const Cart = require('../services/sku-cart');
const reset = require('../services/password-reset-token');

test('guest buyer e-mail is on the reserved .invalid domain and unique', () => {
  const a = G.guestEmail(), b = G.guestEmail();
  assert.match(a, /^guest\.[0-9a-f]{24}@guest\.invalid$/);
  assert.notEqual(a, b);
  assert.equal(G.isGuestEmail(a), true);
  assert.equal(G.isGuestEmail('someone@example.com'), false);
});

test('access tokens are 32 random bytes and stored hashed, never matching a password-reset token', () => {
  const t = G.newAccessToken();
  assert.equal(G.validAccessToken(t), true);
  assert.equal(G.validAccessToken(t + 'x'), false);
  assert.equal(G.validAccessToken('../../etc'), false);
  const stored = G.storedAccess(t);
  assert.match(stored, /^g1:[0-9a-f]{64}$/);
  assert.notEqual(stored, reset.storedToken(t));
  assert.equal(stored.includes(t), false);
});

test('guest name falls back to 訪客', () => {
  assert.equal(G.guestName('  王小明 '), '王小明');
  assert.equal(G.guestName(''), '訪客');
  assert.equal(G.guestName('x'.repeat(60)), '訪客');
  assert.equal(G.guestName(null), '訪客');
});

test('order mail escapes customer text and carries amount, deadline, instructions and link', () => {
  const m = G.orderMail({
    order: { id: '42', receiver_name: '<script>x</script>', total_amount: '1880.00' },
    items: [{ name: 'A&B 精華', label: '30ml', quantity: 2 }],
    dueAt: '2026-12-03T15:59:59.000Z',
    instructions: '台灣銀行\n帳號 123',
    link: 'https://example.test/guest-order?t=abc',
  });
  assert.match(m.subject, /#42/);
  assert.doesNotMatch(m.html, /<script>/);
  assert.match(m.html, /&lt;script&gt;/);
  assert.match(m.html, /A&amp;B 精華/);
  assert.match(m.html, /NT\$ 1,880/);
  assert.match(m.html, /2026\/12\/03 23:59/);
  assert.match(m.html, /guest-order\?t=abc/);
  assert.match(G.orderMail({ order: { id: 1, receiver_name: 'a', total_amount: 1 }, items: [], instructions: null, link: 'x' }).html, /請洽客服/);
});

test('limiter allows max hits per window per key', () => {
  let now = 0;
  const allow = G.limiter(2, 1000, () => now);
  assert.equal(allow('a'), true);
  assert.equal(allow('a'), true);
  assert.equal(allow('a'), false);
  assert.equal(allow('b'), true);
  now = 1000;
  assert.equal(allow('a'), true);
});

test('cart actor: guest buyers buy at the regular price; admins and inactive users cannot buy', async () => {
  const c = (u) => ({ query: async () => [[u]] });
  assert.deepEqual(await Cart.actor(c({ id: 7, role: 'guest', status: 'active', is_deleted: 0 }), '7'), { id: '7', role: 'guest', member: false });
  assert.deepEqual(await Cart.actor(c({ id: 8, role: 'member', status: 'active', is_deleted: 0 }), '8'), { id: '8', role: 'member', member: true });
  await assert.rejects(Cart.actor(c({ id: 9, role: 'admin', status: 'active', is_deleted: 0 }), '9'), { code: 'SKU_BUYER_NOT_APPROVED' });
  await assert.rejects(Cart.actor(c({ id: 10, role: 'guest', status: 'disabled', is_deleted: 0 }), '10'), { code: 'SKU_BUYER_UNAVAILABLE' });
});

test('order e-mail for 超商取貨付款: pay at pickup, no transfer instructions or deadline', () => {
  const m = G.orderMail({ order: { id: 9, receiver_name: '王小明', total_amount: '1340.00', payment_method: 'cash_on_delivery' }, items: [], dueAt: '2026-12-16T04:00:00.000Z', instructions: '銀行 012 帳號 1234', link: 'https://shop.example.test/guest-order?t=x&o=9' });
  assert.match(m.subject, /超商取貨付款/);
  assert.match(m.html, /取件時付款：<strong>NT\$ 1,340/);
  assert.doesNotMatch(m.html, /帳號 1234|匯款期限|回報匯款/);
});
