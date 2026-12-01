const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDaemon, targetVerifier, settings, EXIT } = require('../workers/commerce.cjs');

const UUID = '11111111-2222-4333-8444-555555555555';
const env = (extra = {}) => ({ COMMERCE_WORKER_ENABLED: 'true', COMMERCE_RELEASE_ENABLED: 'true', DB_NAME: 'cosmetic_v2',
  COMMERCE_WORKER_DB_UUID: UUID, ...extra });
function harness({ envExtra, maintenance, dispatch, sender = null } = {}) {
  const logs = [], made = [];
  const daemon = createDaemon({ env: env(envExtra), pool: {}, log: (e) => logs.push(e), sleep: async () => {},
    makeWorker: (opts) => { made.push(opts); return { maintenance: maintenance || (async () => ({ status: 'processed', expiredOrders: [], activated: [], expiredLots: [], reminders: 0 })),
      dispatchOne: dispatch || (async () => ({ status: 'idle' })) }; },
    makeSender: () => sender || { mode: 'line' } });
  return { daemon, logs, made };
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
