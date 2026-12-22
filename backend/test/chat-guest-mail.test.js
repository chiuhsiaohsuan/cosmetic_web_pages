'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../services/customer-chat');
const G = require('../services/chat-guest-mail');

function fakePool(handlers) {
  const log = [];
  const query = async (sql, args = []) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 90));
  };
  return { query, log };
}
const NOW = new Date('2026-12-22T06:30:00.000Z');
const env = { MAIL_FROM: 'service@example.test', MAIL_FROM_NAME: '客服', FRONTEND_URL: 'https://shop.example.test/' };
function mailer({ fail = false } = {}) {
  const sent = [];
  return { sent, async sendMail(m) { if (fail) throw Object.assign(Error('smtp down'), { code: 'ECONNECTION' }); sent.push(m); } };
}

test('guest mail: answers unread 3 minutes are e-mailed once, oldest first, as escaped text without a thread link', async () => {
  const p = fakePool([
    [/SELECT id, guest_name/, () => [[{ id: 7, guest_name: '王小姐', guest_email: 'guest@example.test', unread_customer: 2 }]]],
    [/UPDATE chat_conversations SET guest_mailed_at=\? WHERE/, () => [{ affectedRows: 1 }]],
    [/FROM chat_messages/, () => [[
      { body: '第二則 <b>回覆</b>', at: '2026-12-22T06:20:00.000000Z' },
      { body: '第一則\n換行', at: '2026-12-22T06:18:00.000000Z' },
    ]]],
  ]);
  const m = mailer();
  assert.equal(await G.sweep(p, m, { env, now: NOW }), 1);
  const due = p.log[0];
  assert.match(due.sql, /user_id IS NULL AND guest_mailed_at IS NULL AND unread_customer > 0 AND last_sender='admin'/);
  assert.equal(due.args[0], '2026-12-22 06:27:00.000');
  assert.match(p.log[2].sql, /sender='admin' ORDER BY id DESC LIMIT 2/);
  assert.equal(m.sent.length, 1);
  const mail = m.sent[0];
  assert.equal(mail.to, 'guest@example.test');
  assert.equal(mail.subject, '客服已回覆您的留言');
  assert.deepEqual(mail.from, { name: '客服', address: 'service@example.test' });
  assert.ok(mail.html.indexOf('第一則') < mail.html.indexOf('第二則'));
  assert.match(mail.html, /&lt;b&gt;回覆&lt;\/b&gt;/);
  assert.doesNotMatch(mail.html, /<b>回覆/);
  assert.match(mail.html, /2026\/12\/22 14:18/);
  assert.match(mail.html, /href="https:\/\/shop\.example\.test"/);
  assert.doesNotMatch(mail.html + mail.text, /token|chat=|綠界/i);
  assert.match(mail.text, /王小姐 您好/);
});

test('guest mail: a run another sweep already claimed is skipped; a send failure is released for the next sweep', async () => {
  const claimed = fakePool([
    [/SELECT id, guest_name/, () => [[{ id: 7, guest_name: 'A', guest_email: 'a@example.test', unread_customer: 1 }]]],
    [/UPDATE chat_conversations SET guest_mailed_at=\? WHERE/, () => [{ affectedRows: 0 }]],
  ]);
  const m1 = mailer();
  assert.equal(await G.sweep(claimed, m1, { env, now: NOW }), 0);
  assert.equal(m1.sent.length, 0);

  const logs = [];
  const failing = fakePool([
    [/SELECT id, guest_name/, () => [[{ id: 8, guest_name: 'B', guest_email: 'b@example.test', unread_customer: 1 }]]],
    [/UPDATE chat_conversations SET guest_mailed_at=\? WHERE/, () => [{ affectedRows: 1 }]],
    [/FROM chat_messages/, () => [[{ body: '您好', at: '2026-12-22T06:20:00.000000Z' }]]],
    [/SET guest_mailed_at=NULL/, () => [{ affectedRows: 1 }]],
  ]);
  assert.equal(await G.sweep(failing, mailer({ fail: true }), { env, now: NOW, log: (s) => logs.push(s) }), 0);
  const release = failing.log.find((l) => /SET guest_mailed_at=NULL/.test(l.sql));
  assert.deepEqual(release.args, [8, '2026-12-22 06:30:00.000']);
  assert.match(logs[0], /"code":"ECONNECTION"/);
  assert.doesNotMatch(logs[0], /example\.test/);
});

test('guest mail: before 078 the sweep does nothing; with mail disabled no timer starts', async () => {
  const p = fakePool([[/SELECT id, guest_name/, () => { throw Object.assign(Error("Unknown column 'guest_mailed_at'"), { code: 'ER_BAD_FIELD_ERROR' }); }]]);
  assert.equal(await G.sweep(p, mailer(), { env, now: NOW }), 0);
  assert.equal(G.start(p, mailer(), { env: { MAIL_DISABLED: 'true' } }), null);
  assert.equal(G.start(p, null, { env: {} }), null);
});

test('guest mail: a reply to a guest who read everything starts a new run; replies before they read keep it', async () => {
  const run = async (conv, { missingColumn = false } = {}) => {
    const p = fakePool([
      [/FOR UPDATE/, () => [[conv]]],
      [/INSERT INTO chat_messages/, () => [{ insertId: 30 }]],
      [/SET guest_mailed_at=NULL/, () => { if (missingColumn) throw Object.assign(Error('no column'), { code: 'ER_BAD_FIELD_ERROR' }); return [{ affectedRows: 1 }]; }],
      [/UPDATE chat_conversations/, () => [{ affectedRows: 1 }]],
      [/INSERT INTO (commerce|member)_notifications/, () => [{}]],
    ]);
    const r = await S.reply(p, '7', 1, { body: '您好', now: NOW });
    return { r, cleared: p.log.filter((l) => /SET guest_mailed_at=NULL/.test(l.sql)).length };
  };
  assert.equal((await run({ id: 7, user_id: null, unread_customer: 0 })).cleared, 1);
  assert.equal((await run({ id: 7, user_id: null, unread_customer: 2 })).cleared, 0);
  assert.equal((await run({ id: 7, user_id: 6, unread_customer: 0 }, {})).cleared, 0);
  const before078 = await run({ id: 7, user_id: null, unread_customer: 0 }, { missingColumn: true });
  assert.equal(before078.r.notified, false);
});

test('078 adds guest_mailed_at and chat_faqs, granting the site account only chat_faqs', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../schema/cosmetic_v2/078-chat-guest-mail-faqs.sql'), 'utf8');
  assert.match(sql, /ALTER TABLE `cosmetic_v2`\.`chat_conversations`\s+ADD COLUMN `guest_mailed_at` datetime\(3\) DEFAULT NULL/);
  assert.match(sql, /CREATE TABLE `cosmetic_v2`\.`chat_faqs`/);
  assert.deepEqual(sql.match(/^GRANT .*$/gm), ["GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic_v2`.`chat_faqs` TO 'cosmetic_v2_app'@'127.0.0.1';"]);
  assert.doesNotMatch(sql, /DROP/);
});

test('常見問題: listed in order, at most 12, validated; before 078 the list is unavailable and writes say so', async () => {
  const rows = [{ id: 2, question: "運費怎麼算？", answer: "滿 NT$ 1,500 免運。", sort_order: 1 }];
  const p = fakePool([
    [/SELECT id, question, answer, sort_order FROM chat_faqs/, () => [rows]],
    [/SELECT COUNT\(\*\) AS n FROM chat_faqs/, () => [[{ n: p.full ? 12 : 3 }]]],
    [/INSERT INTO chat_faqs/, () => [{ insertId: 9 }]],
    [/UPDATE chat_faqs/, () => [{ affectedRows: p.gone ? 0 : 1 }]],
    [/DELETE FROM chat_faqs/, () => [{ affectedRows: 1 }]],
  ]);
  const list = await S.faqs(p);
  assert.deepEqual(list, { available: true, max: 12, items: [{ id: "2", question: "運費怎麼算？", answer: "滿 NT$ 1,500 免運。", sort: 1 }] });
  assert.match(p.log[0].sql, /ORDER BY sort_order, id/);
  const made = await S.createFaq(p, { question: "  出貨 時間？ ", answer: "付款後\n2 個工作天內出貨", sort: "3" }, NOW);
  assert.deepEqual(made.item, { id: "9", question: "出貨 時間？", answer: "付款後\n2 個工作天內出貨", sort: 3 });
  const rejects = (pr, code) => assert.rejects(pr, (e) => e.code === code);
  await rejects(S.createFaq(p, { question: "", answer: "x" }, NOW), "CHAT_INVALID");
  await rejects(S.createFaq(p, { question: "a".repeat(31), answer: "x" }, NOW), "CHAT_INVALID");
  await rejects(S.createFaq(p, { question: "q", answer: "x", sort: -1 }, NOW), "CHAT_INVALID");
  p.full = true;
  await rejects(S.createFaq(p, { question: "q", answer: "x" }, NOW), "CHAT_FAQS_FULL");
  p.gone = true;
  await rejects(S.updateFaq(p, "5", { question: "q", answer: "x" }, NOW), "CHAT_FAQ_NOT_FOUND");
  await rejects(S.updateFaq(p, "abc", { question: "q", answer: "x" }, NOW), "CHAT_INVALID");
  assert.deepEqual(await S.deleteFaq(p, "2"), { deleted: true });
  const none = fakePool([[/chat_faqs/, () => { throw Object.assign(Error("Table 'cosmetic_v2.chat_faqs' doesn't exist"), { code: "ER_NO_SUCH_TABLE" }); }]]);
  assert.deepEqual(await S.faqs(none), { available: false, max: 12, items: [] });
  await rejects(S.createFaq(none, { question: "q", answer: "x" }, NOW), "CHAT_FAQS_MISSING");
});
