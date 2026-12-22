'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/customer-chat');
const { optionalUser } = require('../routes/customer-chat');

function fakePool(handlers) {
  const log = [];
  const query = async (sql, args = []) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 80));
  };
  return { query, log };
}
const tx = (pool) => (work) => work(pool);
const noTable = () => { throw Object.assign(new Error("Table 'cosmetic_v2.chat_settings' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); };
const SETTINGS = [/FROM chat_settings/, () => [[{ enabled: 1, hours: '週一至週五 10:00–18:00', note: '非客服時間的訊息會在下個工作日回覆' }]]];
const NOW = new Date('2026-12-20T03:00:00.000Z');
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

test('線上客服: before 076 the button is hidden and writes answer 尚未開放', async () => {
  const p = fakePool([[/chat_/, noTable]]);
  assert.deepEqual(await S.settings(p), { available: false, enabled: false, hours: S.DEFAULTS.hours, note: S.DEFAULTS.note });
  await rejects(S.start(p, { name: '王小姐', email: 'a@example.test', ip: '1.2.3.4', secret: 'k', now: NOW }), 'CHAT_SCHEMA_MISSING');
  await rejects(S.inbox(p), 'CHAT_SCHEMA_MISSING');
  assert.equal(await S.purge(p), 0);
});

test('線上客服: turned off in 後台 → no new threads or messages', async () => {
  const p = fakePool([[/FROM chat_settings/, () => [[{ enabled: 0, hours: 'x', note: 'y' }]]]]);
  await rejects(S.start(p, { name: '王小姐', email: 'a@example.test', ip: '1.2.3.4', secret: 'k', now: NOW }), 'CHAT_DISABLED');
  await rejects(S.send(p, { userId: 2 }, { body: '你好', ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) }), 'CHAT_DISABLED');
});

test('訪客: 稱呼 and a valid e-mail; the hidden field and too many threads from one IP are turned away', async () => {
  let recent = 0;
  const p = fakePool([SETTINGS, [/COUNT\(\*\) AS recent/, () => [[{ recent }]]], [/INSERT INTO chat_conversations/, () => [{ insertId: 9 }]]]);
  const base = { name: '王小姐', email: 'wang@example.test', ip: '1.2.3.4', secret: 'k', now: NOW };
  const r = await S.start(p, base);
  assert.match(r.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(r.guestName, '王小姐');
  const insert = p.log.find((l) => /INSERT INTO chat_conversations/.test(l.sql));
  assert.equal(insert.args[2], S.hashToken(r.token)); // only the hash is stored
  assert.notEqual(insert.args[3], '1.2.3.4'); // the IP is stored as an HMAC
  assert.equal(insert.args[3], S.ipHash('1.2.3.4', 'k'));
  assert.equal(insert.args[4], '2026-12-20 03:00:00.000'); // UTC
  for (const bad of [{ name: '' }, { name: 'x'.repeat(31) }, { email: 'nope' }, { email: 'a@b' }, { name: 'a\u0007b' }, { website: 'http://spam' }])
    await rejects(S.start(p, { ...base, ...bad }), 'CHAT_INVALID');
  recent = S.LIMITS.guestThreadsPerHour;
  await rejects(S.start(p, base), 'CHAT_RATE_LIMITED');
});

test('會員: the first message makes the thread; messages count toward 待回覆 and the burst limit', async () => {
  let conv = null, counts = { minute: 0, hour: 0 };
  const p = fakePool([
    SETTINGS,
    [/SELECT id, unread_customer, status FROM chat_conversations WHERE user_id=\? FOR UPDATE/, () => [[conv].filter(Boolean)]],
    [/INSERT IGNORE INTO chat_conversations/, () => { conv = { id: 5, unread_customer: 0, status: 'open' }; return [{}]; }],
    [/AS minute, COUNT\(\*\) AS hour/, () => [[counts]]],
    [/INSERT INTO chat_messages/, () => [{ insertId: 77 }]],
    [/UPDATE chat_conversations SET status='open', unread_admin/, () => [{ affectedRows: 1 }]],
  ]);
  const r = await S.send(p, { userId: 2 }, { body: '  請問這款適合敏感肌嗎？\r\n謝謝  ', ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) });
  assert.deepEqual(r.message, { id: '77', from: 'customer', body: '請問這款適合敏感肌嗎？\n謝謝', at: NOW.toISOString() });
  const upd = p.log.find((l) => /unread_admin=LEAST/.test(l.sql));
  assert.match(upd.sql, /last_sender='customer'/);
  assert.equal(upd.args[0], '請問這款適合敏感肌嗎？ 謝謝');
  counts = { minute: S.LIMITS.perMinute, hour: S.LIMITS.perMinute };
  await rejects(S.send(p, { userId: 2 }, { body: '再問一次', ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) }), 'CHAT_RATE_LIMITED');
  counts = { minute: 0, hour: S.LIMITS.perHour };
  await rejects(S.send(p, { userId: 2 }, { body: '再問一次', ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) }), 'CHAT_RATE_LIMITED');
  await rejects(S.send(p, { userId: 2 }, { body: '   ', ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) }), 'CHAT_INVALID');
  await rejects(S.send(p, { userId: 2 }, { body: 'x'.repeat(1001), ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) }), 'CHAT_INVALID');
});

test('訪客: no token, or a token for no thread, must start again', async () => {
  const p = fakePool([SETTINGS, [/WHERE token_hash=\? FOR UPDATE/, () => [[]]]]);
  await rejects(S.send(p, {}, { body: '你好', ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) }), 'CHAT_NOT_STARTED');
  await rejects(S.send(p, { tokenHash: 'f'.repeat(64) }, { body: '你好', ip: '1.2.3.4', secret: 'k', now: NOW, transaction: tx(p) }), 'CHAT_NOT_STARTED');
});

test('visitor: a member by session; guest-checkout accounts and visitors by the token header', () => {
  const req = (user, token) => ({ user, get: (h) => (h === 'x-chat-token' ? token : undefined) });
  const token = 'A'.repeat(43);
  assert.deepEqual(S.visitor(req({ id: 2, role: 'user' })), { userId: 2 });
  assert.deepEqual(S.visitor(req({ id: 3, role: 'guest' }, token)), { tokenHash: S.hashToken(token) });
  assert.deepEqual(S.visitor(req(undefined, token)), { tokenHash: S.hashToken(token) });
  assert.deepEqual(S.visitor(req(undefined, 'short')), {});
});

test('thread: reading with read=1 clears the dot; a new visitor sees the settings and nothing else', async () => {
  const p = fakePool([
    SETTINGS,
    [/WHERE user_id=\?$/, () => [[{ id: 5, unread_customer: 2, status: 'open' }]]],
    [/FROM chat_messages WHERE conversation_id=\? AND id>\?/, () => [[{ id: 8, sender: 'admin', body: '您好，適合的', created_at: '2026-12-20T03:01:00.000000Z' }]]],
    [/UPDATE chat_conversations SET unread_customer=0/, () => [{ affectedRows: 1 }]],
  ]);
  const r = await S.thread(p, { userId: 2 }, { after: '7', read: true });
  assert.equal(r.unread, 0);
  assert.equal(r.started, true);
  assert.deepEqual(r.messages, [{ id: '8', from: 'admin', body: '您好，適合的', at: '2026-12-20T03:01:00.000Z' }]);
  assert.equal(r.settings.hours, '週一至週五 10:00–18:00');
  const fresh = await S.thread(fakePool([SETTINGS]), {});
  assert.equal(fresh.started, false);
  assert.deepEqual(fresh.messages, []);
  await rejects(S.thread(p, { userId: 2 }, { after: 'x' }), 'CHAT_INVALID');
});

test('後台: inbox filters, reply marks the customer unread, 已處理 and settings are validated', async () => {
  const p = fakePool([
    [/AS waiting, SUM/, () => [[{ waiting: 2, open: 3, closed: 4, total: 7 }]]],
    [/SELECT COUNT\(\*\) AS n FROM chat_conversations c/, () => [[{ n: 1 }]]],
    [/ORDER BY c.last_message_at DESC/, () => [[{ id: 5, user_id: null, guest_name: '王小姐', guest_email: 'w@example.test', member_name: null, member_email: null,
      status: 'open', unread_admin: 1, last_sender: 'customer', last_preview: '你好', last_message_at: '2026-12-20T03:00:00.000000Z', created_at: '2026-12-20T02:59:00.000000Z' }]]],
    [/SELECT id, user_id, unread_customer FROM chat_conversations WHERE id=\? FOR UPDATE/, () => [[{ id: 5, user_id: null, unread_customer: 0 }]]],
    [/INSERT INTO chat_messages/, () => [{ insertId: 90 }]],
    [/SET unread_customer=LEAST/, () => [{ affectedRows: 1 }]],
    [/SET guest_mailed_at=NULL/, () => [{ affectedRows: 1 }]],
    [/UPDATE chat_conversations SET status=\?/, () => [{ affectedRows: 1 }]],
    [/UPDATE chat_settings/, () => [{ affectedRows: 1 }]],
  ]);
  const r = await S.inbox(p, { status: 'waiting', q: '王%' });
  assert.deepEqual(r.counts, { waiting: 2, open: 3, closed: 4, all: 7 });
  assert.equal(r.items[0].name, '王小姐');
  assert.equal(r.items[0].member, false);
  const list = p.log.find((l) => /ORDER BY c.last_message_at DESC/.test(l.sql));
  assert.match(list.sql, /c.status='open' AND c.last_sender='customer'/);
  assert.equal(list.args[0], '%王\\%%'); // LIKE wildcards in the search are taken literally
  await rejects(S.inbox(p, { status: 'nope' }), 'CHAT_INVALID');
  const sent = await S.reply(p, '5', 1, { body: '您好，請問需要什麼協助？', now: NOW });
  assert.equal(sent.message.from, 'admin');
  assert.match(p.log.find((l) => /SET unread_customer=LEAST/.test(l.sql)).sql, /last_sender='admin'/);
  assert.deepEqual(await S.setStatus(p, '5', 'closed', NOW), { status: 'closed' });
  await rejects(S.setStatus(p, '5', 'deleted', NOW), 'CHAT_INVALID');
  await rejects(S.setStatus(p, 'abc', 'closed', NOW), 'CHAT_INVALID');
  assert.deepEqual(await S.saveSettings(p, { enabled: true, hours: ' 週一至週六 11:00–19:00 ', note: '假日訊息會在下個工作日回覆' }, NOW),
    { available: true, enabled: true, hours: '週一至週六 11:00–19:00', note: '假日訊息會在下個工作日回覆' });
  await rejects(S.saveSettings(p, { enabled: 'yes', hours: 'a', note: 'b' }, NOW), 'CHAT_INVALID');
  await rejects(S.saveSettings(p, { enabled: true, hours: '', note: 'b' }, NOW), 'CHAT_INVALID');
});

test('purge: threads quiet for a year go, in batches', async () => {
  const p = fakePool([[/DELETE FROM chat_conversations/, () => [{ affectedRows: 3 }]]]);
  assert.equal(await S.purge(p), 3);
  assert.match(p.log[0].sql, /INTERVAL 365 DAY/);
  assert.match(p.log[0].sql, /LIMIT 1000/);
});

test('optionalUser: no cookie or a bad session → guest; a good session → member', async () => {
  const mw = (behaviour) => optionalUser((req, res, next) => behaviour(req, res, next));
  const run = (m, req) => new Promise((resolve) => m(req, {}, () => resolve(req)));
  assert.equal((await run(mw(() => assert.fail('not called')), { cookies: {} })).user, undefined);
  const bad = await run(mw((req, res) => res.status(401).json({ message: '登入已過期或無效' })), { cookies: { token: 'x' } });
  assert.equal(bad.user, undefined);
  const good = await run(mw((req, res, next) => { req.user = { id: 2, role: 'user' }; next(); }), { cookies: { token: 'x' } });
  assert.deepEqual(good.user, { id: 2, role: 'user' });
});
