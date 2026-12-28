'use strict';
// Handler-level regression: birthday and phone are optional on the sign-up form. Blank values must reach the
// database as NULL (strict MySQL rejects '' for the DATE column); malformed birthdays are refused before INSERT.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthRouter } = require('../routes/auth');

function harness({ without083 = false, without086 = false, without088 = false } = {}) {
  const inserts = [];
  let code;
  const database = { query(sql, args, cb) {
    if (without088 && sql.includes('registered_at')) return cb(Object.assign(Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }));
    if (without086 && sql.includes('signup_source')) return cb(Object.assign(Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }));
    if (without083 && sql.includes('terms_accepted_at')) return cb(Object.assign(Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }));
    if (sql.startsWith('INSERT')) { inserts.push(args); return cb(null, { insertId: inserts.length }); }
    cb(null, []);
  } };
  const router = createAuthRouter({
    database,
    mailer: { async sendMail(mail) { code = mail.html.match(/<h1>(\d{6})<\/h1>/)[1]; } },
    env: { NODE_ENV: 'test', MEMBER_SECURITY_ENABLED: 'true', JWT_SECRET: 'synthetic-offline-jwt-secret' },
    verifyToken: (_req, _res, next) => next(),
  });
  const invoke = (route, body) => new Promise((resolve, reject) => {
    const layers = router.stack.filter(layer => !layer.route || layer.route.path === route);
    const req = { method: 'POST', path: route, body };
    const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, cookie() { return this; },
      json(value) { this.body = value; resolve(this); return this; } };
    let i = 0;
    const next = () => {
      const layer = layers[i++];
      if (!layer) return reject(Error('no handler for ' + route));
      const handle = layer.route ? layer.route.stack[0].handle : layer.handle;
      try { Promise.resolve(handle(req, res, next)).catch(reject); } catch (e) { reject(e); }
    };
    next();
  });
  const register = async (email, extra) => {
    assert.equal((await invoke('/send-verification-code', { email })).body.success, true);
    assert.equal((await invoke('/verify-email', { email, code })).body.success, true);
    return invoke('/register', { email, password: 'synthetic-registration-password', name: 'admin', acceptTerms: true, ...extra });
  };
  return { inserts, register };
}

test('blank birthday and phone are stored as NULL instead of failing the INSERT', async () => {
  const h = harness();
  const res = await h.register('optional-blank@example.invalid', { birthday: '', phone: '  ' });
  assert.equal(res.body.success, true);
  assert.equal(h.inserts.length, 1);
  assert.equal(h.inserts[0][1], null);
  assert.equal(h.inserts[0][3], null);
});

test('a filled birthday and phone are kept (trimmed)', async () => {
  const h = harness();
  const res = await h.register('optional-filled@example.invalid', { birthday: '1990-01-31', phone: ' 0900000000 ' });
  assert.equal(res.body.success, true);
  assert.equal(h.inserts[0][1], '1990-01-31');
  assert.equal(h.inserts[0][3], '0900000000');
});

test('an impossible or malformed birthday is refused before any INSERT', async () => {
  for (const birthday of ['2026-02-31', '1990/01/01', 'abc']) {
    const h = harness();
    const res = await h.register(`bad-${birthday.replace(/\W/g, '')}@example.invalid`, { birthday });
    assert.equal(res.statusCode, 400);
    assert.equal(h.inserts.length, 0);
  }
});

test('a blank name is refused before any INSERT; the name is stored trimmed', async () => {
  const blank = harness();
  const res = await blank.register('blank-name@example.invalid', { name: '   ' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.field, 'name');
  assert.equal(blank.inserts.length, 0);
  const trimmed = harness();
  assert.equal((await trimmed.register('trim-name@example.invalid', { name: '  王小明 ' })).body.success, true);
  assert.equal(trimmed.inserts[0][0], '王小明');
});

test('registration without ticking 會員權益與條款 and 隱私權政策 is refused before any INSERT (083)', async () => {
  const h = harness();
  for (const acceptTerms of [undefined, false, 'true']) {
    const res = await h.register('no-consent@example.invalid', { acceptTerms });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.field, 'acceptTerms');
  }
  assert.equal(h.inserts.length, 0);
});

test('the consent time and terms version are stored; a database without 083 still registers', async () => {
  const h = harness();
  assert.equal((await h.register('consent@example.invalid', {})).body.success, true);
  assert.equal(h.inserts[0].length, 12);
  assert.equal(h.inserts[0][11], h.inserts[0][6]); // 088: registered_at is the consent time
  assert.match(h.inserts[0][6], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(h.inserts[0][7], '2026-12-27');
  const old = harness({ without083: true });
  const warn = console.warn; console.warn = () => {};
  try { assert.equal((await old.register('consent-old@example.invalid', {})).body.success, true); } finally { console.warn = warn; }
  assert.equal(old.inserts.length, 1);
  assert.equal(old.inserts[0].length, 6);
});

test('註冊問卷 (086): 職業 optional, 得知管道 one of four, 其他 needs a note; a database without 086 still registers', async () => {
  const h = harness();
  assert.equal((await h.register('survey-friend@example.invalid', { occupation: ' 護理師 ', signupSource: 'friend', signupSourceNote: 'ignored' })).body.success, true);
  assert.deepEqual(h.inserts[0].slice(8, 11), ['護理師', 'friend', null]);
  assert.equal((await h.register('survey-other@example.invalid', { signupSource: 'other', signupSourceNote: ' 路過看到 ' })).body.success, true);
  assert.deepEqual(h.inserts[1].slice(8, 11), [null, 'other', '路過看到']);
  assert.equal((await h.register('survey-none@example.invalid', {})).body.success, true);
  assert.deepEqual(h.inserts[2].slice(8, 11), [null, null, null]);
  for (const [extra, field] of [[{ signupSource: 'tv' }, 'signupSource'], [{ signupSource: 'other', signupSourceNote: ' ' }, 'signupSourceNote'],
    [{ signupSource: 'other', signupSourceNote: 'x'.repeat(51) }, 'signupSourceNote'], [{ occupation: 'x'.repeat(51), signupSource: 'social' }, 'occupation']]) {
    const res = await h.register('survey-bad@example.invalid', extra);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.field, field);
  }
  assert.equal(h.inserts.length, 3);
  const old = harness({ without086: true });
  const warn = console.warn; console.warn = () => {};
  try { assert.equal((await old.register('survey-old@example.invalid', { signupSource: 'onsite' })).body.success, true); } finally { console.warn = warn; }
  assert.equal(old.inserts.length, 1);
  assert.equal(old.inserts[0].length, 8);
});

test('註冊時間 (088): kept with the registration; a database without 088 still registers with the 086 answers', async () => {
  const old = harness({ without088: true });
  const warn = console.warn; console.warn = () => {};
  try { assert.equal((await old.register('no-088@example.invalid', { occupation: '設計師', signupSource: 'social' })).body.success, true); } finally { console.warn = warn; }
  assert.equal(old.inserts.length, 1);
  assert.equal(old.inserts[0].length, 11);
  assert.deepEqual(old.inserts[0].slice(8), ['設計師', 'social', null]);
});
