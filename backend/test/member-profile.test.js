'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
const { fixture } = require('./member-memory.cjs');
const { DATA_VERSION } = require('../services/member-validation');
const { createMemberMailJobs } = require('../services/member-mail-jobs');
const address = {
  recipientName: '合成收件人',
  phone: '0912345678',
  county: '臺北市',
  district: '中正區',
  detail: '合成路一號',
  postalCode: '100',
  dataVersion: DATA_VERSION,
};
const key = (i) => `synthetic-address-${String(i).padStart(5, '0')}`;
const email = { newEmail: 'new@example.test', password: 'synthetic-password' };
test('profile only accepts validated name and phone; does not write email or sensitive fields', async () => {
  const f = fixture(),
    c = f.context();
  const before = structuredClone(f.state.users[0]);
  assert.deepEqual(await f.service.updateProfile(c, { name: ' 新姓名 ', phone: '0912-345-678' }), {
    name: '新姓名',
    phone: '0912345678',
  });
  assert.equal(f.state.users[0].email, before.email);
  for (const extra of ['email', 'role', 'user_id', 'status', 'auth_version'])
    await assert.rejects(
      f.service.updateProfile(c, { name: '測試', phone: '0912345678', [extra]: 'forged' }),
    );
  for (const body of [
    { name: 7, phone: '0912345678' },
    { name: 'a'.repeat(51), phone: '0912345678' },
    { name: 'a', phone: '123' },
    { name: 'a\n', phone: '0912345678' },
  ])
    await assert.rejects(f.service.updateProfile(c, body));
});
test('基本資料 reads and saves the birthday; leaving it out keeps the stored one', async () => {
  const f = fixture(),
    c = f.context();
  assert.deepEqual(await f.service.getProfile(c), { name: 'Synthetic', phone: '0912345678', birthday: null, memberNo: null });
  assert.deepEqual(await f.service.updateProfile(c, { name: '甲', phone: '0912345678', birthday: '1990-02-28' }), {
    name: '甲', phone: '0912345678', birthday: '1990-02-28',
  });
  await f.service.updateProfile(c, { name: '乙', phone: '0912345678' });
  assert.equal((await f.service.getProfile(c)).birthday, '1990-02-28');
  for (const birthday of ['1990-02-30', '1899-12-31', '2999-01-01', '1990/02/28', 19900228])
    await assert.rejects(f.service.updateProfile(c, { name: '甲', phone: '0912345678', birthday }), /生日/);
  await f.service.updateProfile(c, { name: '甲', phone: '0912345678', birthday: '' });
  assert.equal((await f.service.getProfile(c)).birthday, null);
});
test('first address defaults; later addresses do not replace it; reads are private', async () => {
  const f = fixture(),
    c = f.context();
  const a = await f.service.createAddress(c, address, key(1));
  assert.equal(a.isDefault, true);
  await f.service.createAddress(c, { ...address, detail: '另一合成地址' }, key(2));
  assert.equal((await f.service.listAddresses(c))[0].isDefault, true);
  assert.deepEqual(await f.service.listAddresses(f.context(2)), []);
  await assert.rejects(
    f.service.updateAddress(f.context(2), a.id, { ...address, expectedVersion: a.version }),
    (e) => e.status === 404,
  );
  await assert.rejects(
    f.service.deleteAddress(f.context(2), a.id, { expectedVersion: a.version }),
    (e) => e.status === 404,
  );
  await assert.rejects(
    f.service.setDefault(f.context(2), a.id, { expectedVersion: a.version }),
    (e) => e.status === 404,
  );
});
test('serialized concurrent creates stop at ten and keep exactly one default', async () => {
  const f = fixture(),
    c = f.context();
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, (_, i) => f.service.createAddress(c, address, key(i))),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 10);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 2);
  assert.equal(f.state.addresses.length, 10);
  assert.equal(f.state.defaults.length, 1);
});
test('same request key creates once; changed body conflicts; result lookup is private', async () => {
  const f = fixture(),
    c = f.context();
  const results = await Promise.all([
    f.service.createAddress(c, address, key(1)),
    f.service.createAddress(c, address, key(1)),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(f.state.addresses.length, 1);
  await assert.rejects(
    f.service.createAddress(c, { ...address, detail: '改過地址' }, key(1)),
    (e) => e.status === 409,
  );
  assert.equal((await f.service.addressRequest(c, key(1))).status, 'committed');
  assert.equal((await f.service.addressRequest(f.context(2), key(1))).status, 'not_found');
});
test('lost commit acknowledgement is resolved by reading, never creating a second address', async () => {
  const f = fixture(),
    c = f.context();
  f.unknownCommit();
  await assert.rejects(
    f.service.createAddress(c, address, key(1)),
    (e) => e.code === 'COMMIT_UNKNOWN',
  );
  assert.equal((await f.service.addressRequest(c, key(1))).status, 'committed');
  await f.service.createAddress(c, address, key(1));
  assert.equal(f.state.addresses.length, 1);
});
test('two tabs editing one version have one winner and a 409 loser', async () => {
  const f = fixture(),
    c = f.context(),
    a = await f.service.createAddress(c, address, key(1));
  const results = await Promise.allSettled(
    ['一', '二'].map((n) =>
      f.service.updateAddress(c, a.id, {
        ...address,
        detail: '合成地址' + n,
        expectedVersion: a.version,
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  assert.equal(f.state.addresses[0].version, 2);
});
test('default switch advances relevant versions and deleting default does not select a replacement', async () => {
  const f = fixture(),
    c = f.context(),
    a = await f.service.createAddress(c, address, key(1)),
    b = await f.service.createAddress(c, address, key(2));
  await f.service.setDefault(c, b.id, { expectedVersion: b.version });
  const rows = await f.service.listAddresses(c);
  assert.equal(rows.find((r) => r.id === a.id).isDefault, false);
  const current = rows.find((r) => r.id === b.id);
  await f.service.deleteAddress(c, b.id, { expectedVersion: current.version });
  assert.equal(f.state.defaults.length, 0);
  assert.equal((await f.service.listAddresses(c))[0].isDefault, false);
});
for (const [label, change] of [
  ['county', { county: '高雄市' }],
  ['postal', { postalCode: '100000' }],
  ['version', { dataVersion: 'stale' }],
  ['control', { detail: 'address\u0000' }],
  ['long', { detail: 'x'.repeat(151) }],
  ['owner', { user_id: 2 }],
])
  test(`address rejects ${label} before persistence`, async () => {
    const f = fixture();
    await assert.rejects(async () =>
      f.service.createAddress(f.context(), { ...address, ...change }, key(1)),
    );
    assert.equal(f.state.addresses.length, 0);
  });
test('address write/request failure rolls back all artifacts', async () => {
  const f = fixture();
  f.fail('saveAddressRequest');
  await assert.rejects(f.service.createAddress(f.context(), address, key(1)));
  assert.equal(f.state.addresses.length, 0);
  assert.equal(f.state.defaults.length, 0);
});
test('email start leaves email unchanged and stores only a code HMAC; no recoverable code in durable jobs', async () => {
  const f = fixture(),
    c = await f.service.startEmail(f.context(), email);
  assert.equal(f.state.users[0].email, 'member1@example.test');
  const code = f.code(c.challengeId);
  assert.match(code, /^\d{8}$/);
  assert.match(f.state.challenges[0].code_hmac, /^[a-f0-9]{64}$/);
  assert.notEqual(f.state.challenges[0].code_hmac, code);
  assert.equal(f.state.jobs[0].payload_cipher, null);
  assert.equal(f.state.jobs[0].status, 'sent');
  assert.equal(Date.parse(c.expiresAt) - f.now(), 600000);
  assert.equal(Date.parse(c.resendAt) - f.now(), 60000);
});
test('email verifies once, versions out sessions, records audit and durable old-email notification; LINE unchanged', async () => {
  const f = fixture(),
    ctx = f.context(),
    c = await f.service.startEmail(ctx, email),
    binding = structuredClone(f.state.bindings);
  const result = await f.service.verifyEmail(ctx, c.challengeId, { code: f.code(c.challengeId) });
  assert.equal(result.sessionInvalidated, true);
  assert.equal(f.state.users[0].email, email.newEmail);
  assert.equal(f.state.users[0].auth_version, 1);
  assert.ok(f.state.users[0].email_verified_at);
  assert.deepEqual(f.state.bindings, binding);
  assert.ok(f.state.audit.some((a) => a.action === 'email_changed'));
  assert.equal(f.state.jobs.filter((j) => j.kind === 'email_changed_notice').length, 1);
  await assert.rejects(f.service.listAddresses(ctx), (e) => e.status === 401);
  await assert.rejects(
    f.service.verifyEmail({ ...ctx, authVersion: 1 }, c.challengeId, { code: '00000000' }),
    (e) => e.status === 410,
  );
});
test('wrong password persists rate counters but cannot create a challenge or mail', async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++)
    await assert.rejects(
      f.service.startEmail(f.context(), { ...email, password: 'wrong' }),
      (e) => e.status === 400,
    );
  await assert.rejects(f.service.startEmail(f.context(), email), (e) => e.status === 429);
  assert.equal(f.state.challenges.length, 0);
  assert.equal(f.state.jobs.length, 0);
  assert.ok(f.state.rates.some((r) => r.attempts === 6));
});
test('wrong code failures persist across five attempts; correct code after lockout is rejected', async () => {
  const f = fixture(),
    ctx = f.context(),
    c = await f.service.startEmail(ctx, email),
    valid = f.code(c.challengeId),
    wrong = valid === '00000000' ? '11111111' : '00000000';
  for (let i = 0; i < 5; i++)
    await assert.rejects(
      f.service.verifyEmail(ctx, c.challengeId, { code: wrong }),
      (e) => e.status === 400,
    );
  assert.equal(f.state.challenges[0].failed_attempts, 5);
  await assert.rejects(
    f.service.verifyEmail(ctx, c.challengeId, { code: valid }),
    (e) => e.status === 410,
  );
  assert.equal(f.state.users[0].auth_version, 0);
});
test('expired, wrong-purpose, wrong-member and invalidated challenges cannot update identity', async () => {
  for (const mode of ['expired', 'purpose', 'member', 'invalidated']) {
    const f = fixture(),
      c = await f.service.startEmail(f.context(), email),
      code = f.code(c.challengeId);
    let ctx = f.context();
    if (mode === 'expired') f.advance(600000);
    if (mode === 'purpose') f.state.challenges[0].purpose = 'register';
    if (mode === 'member') ctx = f.context(2);
    if (mode === 'invalidated') f.state.challenges[0].invalidated_at = new Date();
    await assert.rejects(f.service.verifyEmail(ctx, c.challengeId, { code }));
    assert.equal(f.state.users[0].email, 'member1@example.test');
  }
});
test('resend rotates challenge/code and enforces cooldown even with a new start request', async () => {
  const f = fixture(),
    ctx = f.context(),
    c = await f.service.startEmail(ctx, email);
  await assert.rejects(f.service.resendEmail(ctx, c.challengeId), (e) => e.status === 429);
  await assert.rejects(f.service.startEmail(ctx, email), (e) => e.status === 429);
  f.advance(60000);
  const next = await f.service.resendEmail(ctx, c.challengeId);
  assert.notEqual(next.challengeId, c.challengeId);
  assert.equal(Date.parse(next.expiresAt) - f.now(), 600000);
  await assert.rejects(
    f.service.verifyEmail(ctx, c.challengeId, { code: f.code(c.challengeId) }),
    (e) => e.status === 410,
  );
});
test('duplicate email is case-insensitive and two verifications racing for one target have only one winner', async () => {
  const f = fixture();
  await assert.rejects(
    f.service.startEmail(f.context(), { ...email, newEmail: 'MEMBER2@EXAMPLE.TEST' }),
    (e) => e.status === 409,
  );
  const c1 = await f.service.startEmail(f.context(), email),
    c2 = await f.service.startEmail(f.context(2), email);
  const results = await Promise.allSettled([
    f.service.verifyEmail(f.context(), c1.challengeId, { code: f.code(c1.challengeId) }),
    f.service.verifyEmail(f.context(2), c2.challengeId, { code: f.code(c2.challengeId) }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(f.state.users.filter((u) => u.email === email.newEmail).length, 1);
});
test('mail enqueue failure rolls back identity change, consumption and audit', async () => {
  const f = fixture(),
    ctx = f.context(),
    c = await f.service.startEmail(ctx, email),
    code = f.code(c.challengeId);
  f.fail('enqueue');
  await assert.rejects(f.service.verifyEmail(ctx, c.challengeId, { code }));
  assert.equal(f.state.users[0].auth_version, 0);
  assert.equal(f.state.users[0].email, 'member1@example.test');
  assert.equal(f.state.challenges[0].consumed_at, undefined);
  assert.equal(f.state.audit.filter((a) => a.action === 'email_changed').length, 0);
});
test('Mock mailer success/failure is separate from DB and never automatically resends an unknown result', async () => {
  const f = fixture();
  f.failMail();
  const result = await f.service.startEmail(f.context(), email);
  assert.equal(result.deliveryStatus, 'uncertain');
  const jobs = createMemberMailJobs({
    repository: f.repository,
    emailCrypto: f.emailCrypto,
    now: f.now,
  });
  let calls = 0;
  const job = f.state.jobs[0];
  const mailer = {
    async sendMail() {
      calls++;
      throw Error('synthetic timeout');
    },
  };
  assert.equal((await jobs.deliverOne(job.id, mailer)).status, 'uncertain');
  assert.equal((await jobs.deliverOne(job.id, mailer)).status, 'uncertain');
  assert.equal(calls, 0);
  assert.equal(f.mails.length, 1);
  assert.equal(f.state.users[0].email, 'member1@example.test');
});
test('expired mail is suppressed; delivered encrypted payload is cleared', async () => {
  const f = fixture();
  await f.service.startEmail(f.context(), email);
  const jobs = createMemberMailJobs({
    repository: f.repository,
    emailCrypto: f.emailCrypto,
    now: f.now,
  });
  assert.equal(f.mails.length, 1);
  assert.equal(f.state.jobs[0].payload_cipher, null);
  f.advance(60000);
  f.fail('mailStatus');
  await f.service.startEmail(f.context(), { ...email, newEmail: 'another@example.test' });
  f.fail('');
  f.advance(600000);
  assert.equal(
    (
      await jobs.deliverOne(f.state.jobs[1].id, {
        async sendMail() {
          throw Error('must not send');
        },
      })
    ).status,
    'suppressed',
  );
});
test('backend and frontend official dataset match exactly; no fabricated six digit codes', () => {
  const front = fs.readFileSync(
    require('node:path').join(__dirname, '../../src/app/member/taiwan-postal-areas.ts'),
    'utf8',
  );
  const expected = [
    ...front.matchAll(/\{ county: '([^']+)', district: '([^']*)', postalCode: '(\d+)' \}/g),
  ]
    .map((m) => ({ county: m[1], district: m[2], postalCode: m[3] }))
    .filter((a) => a.district && !['東沙群島', '南沙群島'].includes(a.district));
  const data = require('../services/data/taiwan-postal-areas.json');
  assert.equal(data.version, DATA_VERSION);
  assert.deepEqual(data.areas, expected);
  assert.equal(data.areas.length, 368);
});
test('target email and IP rates are shared across different accounts and remain durable on rejection', async () => {
  for (const mode of ['email', 'ip']) {
    const f = fixture();
    for (let id = 3; id <= 23; id++)
      f.state.users.push({ ...f.state.users[0], id, email: `member${id}@example.test` });
    const count = mode === 'email' ? 5 : 20;
    for (let i = 0; i < count; i++)
      await assert.rejects(
        f.service.startEmail(f.context(i + 1), {
          newEmail: mode === 'email' ? 'shared@example.test' : `target${i}@example.test`,
          password: 'wrong',
        }),
        (e) => e.status === 400,
      );
    await assert.rejects(
      f.service.startEmail(f.context(count + 1), {
        newEmail: mode === 'email' ? 'shared@example.test' : 'other@example.test',
        password: 'wrong',
      }),
      (e) => e.status === 429,
    );
    assert.equal(f.state.jobs.length, 0);
  }
});
test('concurrent verification of one challenge changes identity and queues old notice exactly once', async () => {
  const f = fixture(),
    ctx = f.context(),
    c = await f.service.startEmail(ctx, email),
    code = f.code(c.challengeId);
  const results = await Promise.allSettled([
    f.service.verifyEmail(ctx, c.challengeId, { code }),
    f.service.verifyEmail(ctx, c.challengeId, { code }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(f.state.users[0].auth_version, 1);
  assert.equal(f.state.jobs.filter((j) => j.kind === 'email_changed_notice').length, 1);
});
test('old email notification remains durable after a Mock mailer failure; queued codes cannot be reconstructed after a crash', async () => {
  const f = fixture(),
    ctx = f.context(),
    c = await f.service.startEmail(ctx, email);
  await f.service.verifyEmail(ctx, c.challengeId, { code: f.code(c.challengeId) });
  const notice = f.state.jobs.find((j) => j.kind === 'email_changed_notice'),
    jobs = createMemberMailJobs({
      repository: f.repository,
      emailCrypto: f.emailCrypto,
      now: f.now,
    });
  assert.equal(
    (
      await jobs.deliverOne(notice.id, {
        async sendMail() {
          throw Error('synthetic failed delivery');
        },
      })
    ).status,
    'uncertain',
  );
  assert.equal(f.state.users[0].email, email.newEmail);
  assert.equal(f.emailCrypto.open(notice.id, notice.payload_cipher).to, 'member1@example.test');
  const g = fixture();
  g.fail('mailStatus');
  const waiting = await g.service.startEmail(g.context(), email);
  g.fail('');
  const job = g.state.jobs[0];
  assert.equal(waiting.deliveryStatus, 'uncertain');
  assert.equal('code' in g.emailCrypto.open(job.id, job.payload_cipher), false);
  assert.equal(
    (
      await createMemberMailJobs({
        repository: g.repository,
        emailCrypto: g.emailCrypto,
        now: g.now,
      }).deliverOne(job.id, {
        async sendMail() {
          throw Error('must not send');
        },
      })
    ).status,
    'suppressed',
  );
});
test('a hung Mock SMTP call is bounded and classified uncertain without an automatic resend',async()=>{
  const f=fixture(),c=await f.service.startEmail(f.context(),email);await f.service.verifyEmail(f.context(),c.challengeId,{code:f.code(c.challengeId)});
  const notice=f.state.jobs.find(j=>j.kind==='email_changed_notice');let calls=0;
  const jobs=createMemberMailJobs({repository:f.repository,emailCrypto:f.emailCrypto,now:f.now,sendTimeoutMs:5});
  const mailer={sendMail(){calls++;return new Promise(()=>{});}};
  assert.equal((await jobs.deliverOne(notice.id,mailer)).status,'uncertain');assert.equal((await jobs.deliverOne(notice.id,mailer)).status,'uncertain');assert.equal(calls,1);
});
