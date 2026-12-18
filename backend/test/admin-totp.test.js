'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../services/admin-totp');
const L = require('../services/login-events');

const env = { JWT_SECRET: 'test-secret-for-admin-totp-only' };
function fakePool() {
  const rows = new Map();
  return {
    rows,
    async query(sql, a = []) {
      if (sql.startsWith('SELECT secret_enc')) return [[rows.get(a[0])].filter(Boolean)];
      if (sql.startsWith('INSERT INTO admin_totp')) {
        const r = rows.get(a[0]);
        if (!r) rows.set(a[0], { secret_enc: a[1], enabled_at: null, last_step: 0, recovery_hashes: null });
        else if (!r.enabled_at) r.secret_enc = a[1];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SET enabled_at=')) {
        const r = rows.get(a[2]);
        if (!r || r.enabled_at) return [{ affectedRows: 0 }];
        Object.assign(r, { enabled_at: new Date(), last_step: a[0], recovery_hashes: a[1] });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SET last_step=?')) {
        const r = rows.get(a[1]);
        if (!r || !(Number(r.last_step) < a[2])) return [{ affectedRows: 0 }];
        r.last_step = a[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SET recovery_hashes=?') && sql.includes('CAST(? AS JSON)')) {
        const r = rows.get(a[1]);
        if (!r || JSON.stringify(JSON.parse(r.recovery_hashes)) !== a[2]) return [{ affectedRows: 0 }];
        r.recovery_hashes = a[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SET recovery_hashes=?')) { rows.get(a[1]).recovery_hashes = a[0]; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('DELETE FROM admin_totp')) { rows.delete(a[0]); return [{ affectedRows: 1 }]; }
      throw Error('unexpected SQL ' + sql);
    },
  };
}
const at = (step) => step * T.STEP * 1000 + 5000;

test('TOTP matches the RFC 6238 SHA-1 vector and the base32 key round-trips', () => {
  const secret = Buffer.from('12345678901234567890');
  assert.equal(T.code(secret, 1), '287082');            // T = 59 s → 94287082 (last 6 digits)
  assert.equal(T.code(secret, 37037036), '081804');     // T = 1111111109 s → 07081804
  assert.deepEqual(T.unbase32(T.base32(secret)), secret);
  assert.equal(T.match(secret, '287082', 59000), 1);
  assert.equal(T.match(secret, '287082', 59000, 1), null, 'a used step is not accepted again');
  assert.equal(T.match(secret, '287082', 200000), null, 'too far from now');
  assert.equal(T.match(secret, '28708', 59000), null);
});

test('2FA: set up, confirm, sign in once per code, 備用碼 once, then turn off', async () => {
  const pool = fakePool();
  assert.deepEqual(await T.check(pool, 7, '', env), { required: false }, 'off: signing in needs nothing more');
  const s = await T.setup(pool, 7, 'admin@example.test', env);
  assert.match(s.uri, /^otpauth:\/\/totp\/.+\?secret=[A-Z2-7]+&issuer=/);
  assert.ok(!pool.rows.get(7).secret_enc.includes(s.secret.replace(/ /g, '')), 'the key is stored sealed');
  const secret = T.unbase32(s.secret.replace(/ /g, ''));
  assert.deepEqual(await T.check(pool, 7, '', env), { required: false }, 'not yet confirmed');
  await assert.rejects(T.enable(pool, 7, '000000', env, at(1000)), { code: 'ADMIN_TOTP_INVALID' });
  const on = await T.enable(pool, 7, T.code(secret, 1000), env, at(1000));
  assert.equal(on.recoveryCodes.length, 8);
  assert.ok(on.recoveryCodes.every((c) => /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/.test(c)));
  await assert.rejects(T.setup(pool, 7, 'a', env), { code: 'ADMIN_TOTP_ALREADY_ON' });
  assert.deepEqual(await T.check(pool, 7, '', env, at(1001)), { required: true, ok: false });
  assert.equal((await T.check(pool, 7, T.code(secret, 1000), env, at(1000))).ok, false, 'the confirming code is used up');
  assert.equal((await T.check(pool, 7, T.code(secret, 1001), env, at(1001))).ok, true);
  assert.equal((await T.check(pool, 7, T.code(secret, 1001), env, at(1001))).ok, false, 'a code works once');
  const rc = on.recoveryCodes[0];
  const used = await T.check(pool, 7, rc.toLowerCase().replace('-', ' '), env, at(1002));
  assert.equal(used.ok, true); assert.equal(used.recoveryLeft, 7);
  assert.equal((await T.check(pool, 7, rc, env, at(1002))).ok, false, 'a 備用碼 works once');
  assert.equal(await T.status(pool, 7).then((x) => x.recoveryLeft), 7);
  const fresh = await T.newRecovery(pool, 7, T.code(secret, 1003), env, at(1003));
  assert.equal((await T.check(pool, 7, on.recoveryCodes[1], env, at(1004))).ok, false, 'old 備用碼 stop working');
  await assert.rejects(T.disable(pool, 7, '123456', env, at(1005)), { code: 'ADMIN_TOTP_INVALID' });
  await T.disable(pool, 7, fresh.recoveryCodes[0], env, at(1005));
  assert.deepEqual(await T.check(pool, 7, '', env), { required: false });
});

test('2FA: another account or another JWT secret cannot open the sealed key; before 075 nothing is required', async () => {
  const pool = fakePool();
  const s = await T.setup(pool, 7, 'a', env);
  const secret = T.unbase32(s.secret.replace(/ /g, ''));
  await T.enable(pool, 7, T.code(secret, 50), env, at(50));
  pool.rows.set(8, { ...pool.rows.get(7), last_step: 0 });
  await assert.rejects(T.check(pool, 8, T.code(secret, 51), env, at(51)));
  await assert.rejects(T.check(pool, 7, T.code(secret, 51), { JWT_SECRET: 'other' }, at(51)));
  const before = { async query() { throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await T.check(before, 7, '', env), { required: false });
  assert.deepEqual(await T.status(before, 7), { available: false, enabled: false, recoveryLeft: 0 });
  await assert.rejects(T.setup(before, 7, 'a', env), { code: 'ADMIN_TOTP_NOT_READY', status: 503 });
});

test('登入紀錄: a new browser is flagged only after the first sign-in; the device cookie is random and stored hashed', async () => {
  const events = [];
  const pool = { async query(sql, a) {
    if (sql.startsWith('SELECT SUM')) { const own = events.filter((e) => e.user === a[1] && e.outcome === 'ok'); return [[{ here: own.filter((e) => e.hash === a[0]).length, total: own.length }]]; }
    if (sql.startsWith('INSERT INTO login_events')) { events.push({ user: a[0], outcome: a[1], hash: a[3], fresh: a[4], ua: a[5], ip: a[6] }); return [{}]; }
    throw Error('unexpected ' + sql);
  } };
  const browser = () => { const cookies = {}; return { cookies, req: { cookies, ip: '203.0.113.9', get: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36' }, res: { cookie: (k, v) => { cookies[k] = v; } } }; };
  const a = browser(), b = browser();
  assert.equal((await L.record(pool, { userId: 1, outcome: 'ok', req: a.req, res: a.res })).newDevice, false, 'first sign-in ever');
  assert.match(a.cookies.dv, /^[A-Za-z0-9_-]{32}$/);
  assert.ok(!events.some((e) => e.hash === a.cookies.dv));
  assert.equal((await L.record(pool, { userId: 1, outcome: 'ok', req: a.req, res: a.res })).newDevice, false, 'same browser');
  assert.equal((await L.record(pool, { userId: 1, outcome: 'bad_password', req: b.req, res: b.res })).newDevice, false);
  assert.equal((await L.record(pool, { userId: 1, outcome: 'ok', req: b.req, res: b.res })).newDevice, true, 'another browser');
  assert.equal(L.deviceLabel(a.req.get()), 'Chrome / Windows');
  assert.equal(L.deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1'), 'Safari / iPhone');
  const mail = L.newDeviceMail({ name: '<b>x</b>' }, a.req, new Date('2026-12-18T02:00:00Z'));
  assert.match(mail.html, /&lt;b&gt;x&lt;\/b&gt;/); assert.match(mail.html, /2026\/12\/18 10:00/);
  const broken = { async query() { throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await L.record(broken, { userId: 1, outcome: 'ok', req: a.req, res: a.res }), { newDevice: false }, 'before 075 nothing is recorded');
});
