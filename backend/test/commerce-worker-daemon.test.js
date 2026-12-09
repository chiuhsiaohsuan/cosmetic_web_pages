const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDaemon, targetVerifier, settings, EXIT } = require('../workers/commerce.cjs');

const UUID = '11111111-2222-4333-8444-555555555555';
const env = (extra = {}) => ({ COMMERCE_WORKER_ENABLED: 'true', COMMERCE_RELEASE_ENABLED: 'true', DB_NAME: 'cosmetic_v2',
  COMMERCE_WORKER_DB_UUID: UUID, ...extra });
function harness({ envExtra, maintenance, dispatch, sender = null, refreshLogistics, now, writeStatus } = {}) {
  const logs = [], made = [], statuses = [];
  const daemon = createDaemon({ env: env(envExtra), pool: {}, log: (e) => logs.push(e), sleep: async () => {}, refreshLogistics, ...(now ? { now } : {}),
    writeStatus: writeStatus || ((st) => statuses.push(st)),
    makeWorker: (opts) => { made.push(opts); return { maintenance: maintenance || (async () => ({ status: 'processed', expiredOrders: [], activated: [], expiredLots: [], reminders: 0 })),
      dispatchOne: dispatch || (async () => ({ status: 'idle' })) }; },
    makeSender: () => sender || { mode: 'line' } });
  return { daemon, logs, made, statuses };
}

test('disabled unless both COMMERCE_WORKER_ENABLED and COMMERCE_RELEASE_ENABLED are true', async () => {
  for (const extra of [{ COMMERCE_WORKER_ENABLED: 'false' }, { COMMERCE_RELEASE_ENABLED: undefined }]) {
    const h = harness({ envExtra: extra });
    assert.equal(await h.daemon.run({ once: true }), EXIT.STOPPED);
    assert.equal(h.made.length, 0, 'no worker or DB work when disabled');
    assert.equal(h.logs[0].status, 'disabled');
  }
});

test('configuration errors stop before any work', async () => {
  for (const extra of [{ COMMERCE_WORKER_DB_UUID: 'not-a-uuid' }, { COMMERCE_WORKER_INTERVAL_SECONDS: '5' }, { DB_NAME: '' }]) {
    const h = harness({ envExtra: extra });
    assert.equal(await h.daemon.run({ once: true }), EXIT.CONFIG);
    assert.equal(h.made.length, 0);
  }
  assert.equal(settings(env()).intervalMs, 60000);
});

test('maintenance runs without LINE; dispatch is never attempted unless LINE is approved', async () => {
  let dispatched = 0;
  const h = harness({ maintenance: async () => ({ status: 'processed', expiredOrders: [{ orderId: '7' }], activated: [{}], expiredLots: [], reminders: 2 }),
    dispatch: async () => { dispatched++; return { status: 'idle' }; } });
  assert.equal(await h.daemon.run({ once: true }), EXIT.STOPPED);
  assert.equal(h.made[0].sender, null);
  assert.equal(dispatched, 0);
  assert.deepEqual(h.logs.find((l) => l.status === 'cycle').maintenance, { expiredOrders: 1, activatedLots: 1, expiredLots: 0, reminders: 2 });
});

test('approved LINE dispatch drains at most 20 notifications per cycle', async () => {
  let n = 0;
  const h = harness({ envExtra: { COMMERCE_LINE_SEND_APPROVED: 'true' }, dispatch: async () => ({ status: 'sent', id: String(++n) }) });
  assert.equal(await h.daemon.run({ once: true }), EXIT.STOPPED);
  assert.equal(n, 20);
  assert.equal(h.logs.find((l) => l.status === 'cycle').dispatch.sent, 20);
});

test('unknown transaction outcome halts with exit code 2 and never retries', async () => {
  let calls = 0;
  const h = harness({ maintenance: async () => { calls++; throw Object.assign(Error('交易結果不明'), { outcome: 'unknown', retryAllowed: false, code: 'COMMERCE_COMMIT_UNKNOWN' }); } });
  assert.equal(await h.daemon.run(), EXIT.HALTED);
  assert.equal(calls, 1);
  assert.equal(h.logs.at(-1).status, 'halted');
  const d = harness({ envExtra: { COMMERCE_LINE_SEND_APPROVED: 'true' }, dispatch: async () => ({ status: 'unknown', id: '9' }) });
  assert.equal(await d.daemon.run(), EXIT.HALTED);
});

test('transient errors are logged and the next cycle continues', async () => {
  let calls = 0;
  const h = harness({ maintenance: async () => { calls++; if (calls === 1) throw Object.assign(Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    h.daemon.stop(); return { status: 'processed', expiredOrders: [], activated: [], expiredLots: [], reminders: 0 }; } });
  assert.equal(await h.daemon.run(), EXIT.STOPPED);
  assert.equal(calls, 2);
  assert.equal(h.logs.find((l) => l.status === 'cycle').maintenanceError.code, 'ECONNREFUSED');
});

test('target verifier rejects another schema or server', async () => {
  const conn = (db, uuid) => ({ query: async () => [[{ db, uuid }]] });
  const verify = targetVerifier(env());
  await verify(conn('cosmetic_v2', UUID.toUpperCase()));
  await assert.rejects(verify(conn('cosmetic', UUID)), { code: 'WORKER_TARGET_MISMATCH' });
  await assert.rejects(verify(conn('cosmetic_v2', '99999999-2222-4333-8444-555555555555')), { code: 'WORKER_TARGET_MISMATCH' });
  const h = harness({ maintenance: async () => { throw Object.assign(Error('Worker database identity mismatch'), { code: 'WORKER_TARGET_MISMATCH' }); } });
  assert.equal(await h.daemon.run(), EXIT.HALTED);
});

test('綠界物流: parcels without news are refreshed every ECPAY_REFRESH_HOURS; a failure is reported, not fatal', async () => {
  let t = 0; const calls = [];
  const refreshLogistics = async (_pool, e) => { calls.push(e.ECPAY_REFRESH_HOURS); if (calls.length === 2) throw Object.assign(Error('ECPay down'), { code: 'LOGISTICS_UNREACHABLE' }); return { status: 'processed', checked: 2, changed: 1, failed: 0 }; };
  const h = harness({ envExtra: { ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_REFRESH_HOURS: '2' }, refreshLogistics, now: () => new Date(t) });
  const w = { maintenance: async () => ({ status: 'processed' }), dispatchOne: async () => ({ status: 'idle' }) };
  const cfg = settings(env({ ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_REFRESH_HOURS: '2' }));
  assert.deepEqual((await h.daemon.cycle(w, null, cfg)).report, { logistics: { checked: 2, changed: 1, failed: 0 } });
  t = 3600000; assert.equal((await h.daemon.cycle(w, null, cfg)).report, null, 'not again within two hours');
  t = 7200000; assert.equal((await h.daemon.cycle(w, null, cfg)).report.logisticsError.code, 'LOGISTICS_UNREACHABLE');
  assert.equal(calls.length, 2);
  assert.equal(settings(env()).logisticsRefreshMs, 0, 'off while 綠界物流 is off');
  assert.equal(settings(env({ ECPAY_LOGISTICS_ENABLED: 'true' })).logisticsRefreshMs, 6 * 3600000);
  assert.equal(settings(env({ ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_REFRESH_HOURS: '0' })).logisticsRefreshMs, 0);
  assert.throws(() => settings(env({ ECPAY_REFRESH_HOURS: '1.5' })), /ECPAY_REFRESH_HOURS/);
});

test('worker reports running / halted / stopped / config_error to the status file for 工作總覽', async () => {
  const ok = harness();
  assert.equal(await ok.daemon.run({ once: true }), EXIT.STOPPED);
  assert.deepEqual(ok.statuses.map((x) => x.status), ['running', 'running', 'stopped']);
  assert.equal(ok.statuses[0].lineDelivery, 'disabled'); assert.ok(!Number.isNaN(Date.parse(ok.statuses[0].at)));
  const bad = harness({ dispatch: async () => ({ status: 'unknown', reason: 'timeout' }), envExtra: { COMMERCE_LINE_SEND_APPROVED: 'true' } });
  assert.equal(await bad.daemon.run({ once: true }), EXIT.HALTED);
  assert.equal(bad.statuses.at(-1).status, 'halted'); assert.equal(bad.statuses.at(-1).detail.stage, 'dispatch');
  const cfg = harness({ envExtra: { COMMERCE_WORKER_INTERVAL_SECONDS: '5' } });
  assert.equal(await cfg.daemon.run({ once: true }), EXIT.CONFIG); assert.equal(cfg.statuses[0].status, 'config_error');
});

test('a status file that cannot be written is logged once and never stops the worker', async () => {
  const h = harness({ writeStatus: () => { throw Error('EACCES'); } });
  assert.equal(await h.daemon.run({ once: true }), EXIT.STOPPED);
  assert.equal(h.logs.filter((l) => l.status === 'status_file_error').length, 1);
});
