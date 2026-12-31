const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const H = require('../services/commerce-health'), LK = require('../services/commerce-line-kinds');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-'));
const envFor = (extra = {}) => ({ COMMERCE_WORKER_STATUS_FILE: path.join(dir, 'w-' + Math.random().toString(36).slice(2) + '.json'),
  WATCHDOG_STATE_FILE: path.join(dir, 'd-' + Math.random().toString(36).slice(2) + '.json'), ...extra });
const T0 = new Date('2026-12-09T12:00:00Z'), at = (min) => new Date(T0.getTime() + min * 60000);

test('worker state: ok while fresh, stale after 10 minutes, halted / config_error as written, missing when never reported', () => {
  const env = envFor();
  assert.equal(H.readWorkerStatus(env, T0).state, 'missing');
  H.writeWorkerStatus(env, { status: 'running', at: T0.toISOString(), intervalSeconds: 60, lineDelivery: 'line' });
  assert.equal(H.readWorkerStatus(env, at(9)).state, 'ok');
  assert.equal(H.readWorkerStatus(env, at(11)).state, 'stale');
  assert.equal(H.readWorkerStatus(env, at(1)).lineDelivery, 'line');
  H.writeWorkerStatus(env, { status: 'running', at: T0.toISOString(), intervalSeconds: 600 });
  assert.equal(H.readWorkerStatus(env, at(20)).state, 'ok', 'three long cycles are allowed');
  H.writeWorkerStatus(env, { status: 'halted', at: T0.toISOString(), detail: { stage: 'dispatch' } });
  assert.deepEqual(H.readWorkerStatus(env, at(1)).detail, { stage: 'dispatch' });
  assert.equal(H.readWorkerStatus(env, at(1)).state, 'halted');
  H.writeWorkerStatus(env, { status: 'stopped', at: T0.toISOString() });
  assert.equal(H.readWorkerStatus(env, at(1)).state, 'ok', 'a pm2 restart is not an alarm');
  assert.equal(H.readWorkerStatus(env, at(3)).state, 'stopped');
});

test('LINE quota is read only when push is on, cached 5 minutes, and a LINE error is shown, not thrown', async () => {
  assert.deepEqual(await H.createHealth({ env: envFor() }).lineQuota(), { enabled: false });
  let calls = 0, clock = T0;
  const fetchImpl = async (url, options) => { calls++; assert.equal(options.headers.Authorization, 'Bearer synthetic'); assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => url.endsWith('/consumption') ? { totalUsage: 170 } : { type: 'limited', value: 200 } }; };
  const h = H.createHealth({ env: envFor({ COMMERCE_LINE_SEND_APPROVED: 'true', LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: 'synthetic' }), fetchImpl, now: () => clock });
  assert.deepEqual(await h.lineQuota(), { enabled: true, used: 170, limit: 200 });
  await h.lineQuota(); assert.equal(calls, 2);
  clock = at(6); await h.lineQuota(); assert.equal(calls, 4);
  const down = H.createHealth({ env: envFor({ COMMERCE_LINE_SEND_APPROVED: 'true', LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: 'x' }), fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.deepEqual(await down.lineQuota(), { enabled: true, error: true });
});

test('alert e-mail: once per problem, only with COMMERCE_ALERT_EMAIL, covering a stale worker and LINE quota at 80% / 100%', async () => {
  const mails = [], mailer = { sendMail: async (m) => { mails.push(m); } };
  let used = 150;
  const fetchImpl = async (url) => ({ ok: true, json: async () => url.endsWith('/consumption') ? { totalUsage: used } : { type: 'limited', value: 200 } });
  const base = { COMMERCE_LINE_SEND_APPROVED: 'true', LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: 'x', MAIL_FROM: 'site@example.test' };
  const quiet = H.createHealth({ env: envFor(base), mailer, fetchImpl, now: () => T0 });
  assert.deepEqual(await quiet.checkAndAlert(), []); assert.equal(quiet.startAlerts(), null);
  let clock = T0;
  const env = envFor({ ...base, COMMERCE_ALERT_EMAIL: 'admin@example.test' });
  H.writeWorkerStatus(env, { status: 'running', at: T0.toISOString(), intervalSeconds: 60 });
  const h = H.createHealth({ env, mailer, fetchImpl, now: () => clock });
  assert.deepEqual(await h.checkAndAlert(), [], '150 / 200 and a fresh worker need no mail');
  used = 160; clock = at(11);
  assert.equal((await h.checkAndAlert()).length, 2);
  assert.equal(mails.length, 1); assert.equal(mails[0].to, 'admin@example.test'); assert.match(mails[0].text, /10 分鐘/); assert.match(mails[0].text, /160 \/ 200/);
  clock = at(17); await h.checkAndAlert(); assert.equal(mails.length, 1, 'same problems are not mailed again');
  used = 200; clock = at(23); await h.checkAndAlert(); assert.equal(mails.length, 2); assert.match(mails[1].text, /額度已用完/);
  const timer = h.startAlerts(60000); assert.ok(timer); clearInterval(timer);
});

test('payment notices: 3 refused within 30 minutes are mailed once per burst; a new burst after a quiet half hour mails again', async () => {
  const mails = [], mailer = { sendMail: async (m) => { mails.push(m); } };
  const env = envFor({ COMMERCE_ALERT_EMAIL: 'admin@example.test', MAIL_FROM: 'site@example.test' });
  H.writeWorkerStatus(env, { status: 'running', at: T0.toISOString(), intervalSeconds: 60 });
  let clock = T0;
  const h = H.createHealth({ env, mailer, now: () => clock });
  h.noteCallbackFailure('apply'); h.noteCallbackFailure('mac');
  assert.deepEqual((await h.status()).payments, { mac: 1, apply: 1, since: T0.toISOString() });
  assert.deepEqual(await h.checkAndAlert(), [], 'two refused notices are not yet a pattern');
  h.noteCallbackFailure('apply');
  assert.equal((await h.checkAndAlert()).length, 1);
  assert.match(mails[0].text, /最近 30 分鐘有 3 則綠界付款通知沒有成功處理：2 次無法寫入訂單（綠界會再重送幾次）、1 次驗證失敗/);
  h.noteCallbackFailure('apply'); await h.checkAndAlert(); assert.equal(mails.length, 1, 'the same burst is not mailed again');
  clock = at(31); H.writeWorkerStatus(env, { status: 'running', at: clock.toISOString(), intervalSeconds: 60 });
  assert.deepEqual((await h.status()).payments, { mac: 0, apply: 0, since: null });
  for (let i = 0; i < 3; i++) h.noteCallbackFailure('mac');
  await h.checkAndAlert(); assert.equal(mails.length, 2); assert.match(mails[1].text, /3 次驗證失敗/);
});

test('LINE kinds: default pushes only the notices members act on or wait for; all and custom lists are honoured', () => {
  for (const kind of LK.DEFAULT_LINE_KINDS) assert.equal(LK.pushesToLine({}, kind), true);
  for (const kind of ['shipment_updated', 'points_pending', 'points_available', 'order_cancelled', 'redemption_updated']) assert.equal(LK.pushesToLine({}, kind), false);
  assert.equal(LK.pushesToLine({ COMMERCE_LINE_KINDS: 'all' }, 'shipment_updated'), true);
  assert.equal(LK.pushesToLine({ COMMERCE_LINE_KINDS: ' order_created , shipment_updated ' }, 'shipment_updated'), true);
  assert.equal(LK.pushesToLine({ COMMERCE_LINE_KINDS: 'order_created' }, 'payment_confirmed'), false);
});

test('site watchdog: off when never installed, ok while it runs, stale (and mailed once) after 20 minutes without a run', async () => {
  const mails = [], mailer = { sendMail: async (m) => { mails.push(m); } };
  const env = envFor({ COMMERCE_ALERT_EMAIL: 'admin@example.test', MAIL_FROM: 'site@example.test' });
  H.writeWorkerStatus(env, { status: 'running', at: T0.toISOString(), intervalSeconds: 60 });
  assert.deepEqual(H.readWatchdog(env, T0), { state: 'off' });
  fs.writeFileSync(env.WATCHDOG_STATE_FILE, JSON.stringify({ checks: {}, at: T0.toISOString() }));
  assert.deepEqual(H.readWatchdog(env, at(19)), { state: 'ok', at: T0.toISOString() });
  assert.equal(H.readWatchdog(env, at(21)).state, 'stale');
  fs.writeFileSync(env.WATCHDOG_STATE_FILE, '{broken');
  assert.equal(H.readWatchdog(env, T0).state, 'stale');
  fs.writeFileSync(env.WATCHDOG_STATE_FILE, JSON.stringify({ checks: {}, at: T0.toISOString() }));
  let clock = at(5);
  const h = H.createHealth({ env, mailer, now: () => clock });
  assert.deepEqual(await h.checkAndAlert(), []);
  clock = at(9);
  H.writeWorkerStatus(env, { status: 'running', at: at(9).toISOString(), intervalSeconds: 60 });
  clock = at(25);
  H.writeWorkerStatus(env, { status: 'running', at: at(25).toISOString(), intervalSeconds: 60 });
  assert.equal((await h.checkAndAlert()).length, 1);
  assert.match(mails[0].text, /網站監控程式超過 20 分鐘沒有執行/);
  clock = at(30); H.writeWorkerStatus(env, { status: 'running', at: at(30).toISOString(), intervalSeconds: 60 });
  await h.checkAndAlert(); assert.equal(mails.length, 1, 'mailed once until the watchdog runs again');
});
