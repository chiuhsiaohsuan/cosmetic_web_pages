'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/surveys');
const N = require('../services/commerce-notifications');

/** A fake connection: the first handler whose pattern matches answers the query. */
function fake(handlers) {
  const log = [];
  return { log, query: async (sql, args) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 90));
  } };
}
const now = new Date('2026-12-28T04:00:00.000Z');
const surveyRow = (over = {}) => ({ id: '5', seedKey: null, title: '講座回饋', intro: null, thanks: '謝謝您', status: 'open', audience: 'anyone', publicCode: 'Abc123Def456',
  triggerKind: 'none', triggerScope: 'all', delayHours: 3, openDays: 30, linePush: 0, rewardCouponId: null, onePerMember: 1, version: '2',
  createdAt: '2026-12-01 00:00:00.000000', updatedAt: '2026-12-01 00:00:00.000000', ...over });
const Q = [
  { id: '1', type: 'section', title: '個人資料', help: null, required: 0, config: null, hidden: 0 },
  { id: '2', type: 'text', title: '姓名', help: null, required: 1, config: { format: 'plain' }, hidden: 0 },
  { id: '3', type: 'text', title: '手機', help: null, required: 0, config: { format: 'phone' }, hidden: 0 },
  { id: '4', type: 'single', title: '從哪裡得知', help: null, required: 1, config: { options: [{ id: 'o1', label: '親友' }, { id: 'o2', label: '舊選項', hidden: true }, { id: 'o3', label: 'IG' }], allowOther: true }, hidden: 0 },
  { id: '5', type: 'multi', title: '有興趣的主題', help: null, required: 0, config: { options: [{ id: 'o1', label: '保濕' }, { id: 'o2', label: '美白' }], allowOther: false }, hidden: 0 },
  { id: '6', type: 'rating', title: '整體滿意度', help: null, required: 1, config: { low: null, high: null }, hidden: 0 },
  { id: '7', type: 'nps', title: '推薦意願', help: null, required: 0, config: {}, hidden: 0 },
  { id: '8', type: 'number', title: '年齡', help: null, required: 0, config: { min: 18, max: 99 }, hidden: 0 },
  { id: '9', type: 'date', title: '生日', help: null, required: 0, config: null, hidden: 0 },
];
const visible = Q.map((q) => ({ ...q, required: !!q.required, hidden: false }));
const good = { '2': ' 王小美 ', '3': '0912-345-678', '4': { choice: 'o3' }, '5': { choices: ['o2', 'o1', 'o2'] }, '6': 5, '7': 9, '8': '30', '9': '1990-02-28' };

test('問卷設計: every type checked; choice questions need 2 options; 自動發送 for chosen products needs products', () => {
  const s = S.surveyInput({ title: ' 講座回饋 ', audience: 'anyone', triggerKind: 'none', questions: [
    { type: 'section', title: '個人資料', required: true },
    { type: 'single', title: '從哪裡得知', required: true, config: { options: [{ label: '親友' }], allowOther: true } },
    { type: 'text', title: 'Email', config: { format: 'email' } },
    { type: 'number', title: '年齡', config: { min: '18', max: 99 } },
    { type: 'rating', title: '滿意度', config: { low: '不滿意', high: '滿意' } },
  ] });
  assert.equal(s.title, '講座回饋');
  assert.equal(s.questions[0].required, false); // 分類標題 has no answer
  assert.deepEqual(s.questions[1].config, { options: [{ id: null, label: '親友', hidden: false }], allowOther: true });
  assert.deepEqual(s.questions[3].config, { min: 18, max: 99 });
  const bad = [
    { title: '' }, { title: 'x'.repeat(101) },
    { title: 'a', questions: [{ type: 'slider', title: 'x' }] },
    { title: 'a', questions: [{ type: 'single', title: 'x', config: { options: [{ label: '只有一個' }] } }] },
    { title: 'a', questions: [{ type: 'multi', title: 'x', config: { options: [{ label: 'a' }, { label: '' }] } }] },
    { title: 'a', questions: [{ type: 'number', title: 'x', config: { min: 5, max: 1 } }] },
    { title: 'a', questions: [{ type: 'text', title: '' }] },
    { title: 'a', triggerKind: 'service_session', triggerScope: 'products', triggerProducts: [] },
    { title: 'a', delayHours: 721 }, { title: 'a', openDays: 0 }, { title: 'a', rewardCouponId: 'x' },
  ];
  for (const b of bad) assert.throws(() => S.surveyInput(b), (e) => e.status === 400, JSON.stringify(b));
});

test('填寫: required answers, phone / Email / number / date checked, only visible options, 其他 only when allowed', () => {
  assert.deepEqual(S.answersFor(visible, { answers: good }),
    { '2': '王小美', '3': '0912345678', '4': { choice: 'o3' }, '5': { choices: ['o2', 'o1'] }, '6': 5, '7': 9, '8': 30, '9': '1990-02-28' });
  assert.deepEqual(S.answersFor(visible, { answers: { ...good, '4': { choice: 'other', other: ' 路過 ' }, '5': { choices: [] }, '3': '' } })['4'], { choice: 'other', other: '路過' });
  const wrong = { '2': '', '3': '02-1234567', '4': { choice: 'o2' }, '5': { choices: ['o1'], other: 'x' }, '6': 6, '7': 11, '8': 17, '9': '2026-02-30' };
  for (const [k, v] of Object.entries(wrong))
    assert.throws(() => S.answersFor(visible, { answers: { ...good, [k]: v } }), (e) => e.status === 400 && e.questionId === k, k);
  assert.throws(() => S.answersFor(visible, { answers: { ...good, '6': null } }), (e) => e.code === 'SURVEY_ANSWER_REQUIRED' && e.message === '請回答「整體滿意度」');
  assert.throws(() => S.answersFor(visible, { answers: { ...good, '4': { choice: 'other', other: '' } } }), (e) => e.questionId === '4');
  assert.throws(() => S.answersFor(visible, {}), (e) => e.status === 400);
});

test('修改已有人填寫的問卷: the type is kept, a removed question is hidden, a removed option comes back hidden', async () => {
  const pool = fake([
    [/SELECT status,version FROM surveys WHERE id=\? FOR UPDATE/, () => [[{ status: 'open', version: '2' }]]],
    [/FROM survey_questions WHERE survey_id=\? ORDER BY/, () => [Q.slice(3, 6)]],
    [/SELECT COUNT\(\*\) AS n FROM survey_responses/, () => [[{ n: 3 }]]],
    [/^UPDATE survey_questions SET position=/, () => [{ affectedRows: 1 }]],
    [/^UPDATE survey_questions SET hidden=1/, () => [{ affectedRows: 1 }]],
    [/^INSERT INTO survey_questions/, () => [{ affectedRows: 1, insertId: 20 }]],
    [/survey_trigger_products/, () => [[]]],
    [/^UPDATE surveys SET title/, () => [{ affectedRows: 1 }]],
    [/FROM surveys s WHERE s.id=\?/, () => [[surveyRow()]]],
    [/FROM products p JOIN product_families/, () => [[]]],
    [/FROM coupons/, () => [[]]],
  ]);
  const body = { title: '講座回饋', expectedVersion: '2', questions: [
    { id: '4', type: 'single', title: '您從哪裡得知？', config: { options: [{ id: 'o1', label: '親友介紹' }, { label: 'FB' }], allowOther: true } },
    { id: '6', type: 'rating', title: '整體滿意度', required: true },
    { type: 'textarea', title: '建議' },
  ] };
  await S.update(pool, 1, '5', body);
  const saved = pool.log.filter((q) => /^UPDATE survey_questions SET position=/.test(q.sql));
  assert.deepEqual(JSON.parse(saved[0].args[5]).options, [{ id: 'o1', label: '親友介紹', hidden: false }, { id: 'o4', label: 'FB', hidden: false },
    { id: 'o2', label: '舊選項', hidden: true }, { id: 'o3', label: 'IG', hidden: true }]);
  assert.deepEqual(pool.log.filter((q) => /SET hidden=1/.test(q.sql)).map((q) => q.args[1]), ['5']);
  await assert.rejects(S.update(pool, 1, '5', { ...body, questions: [{ id: '6', type: 'nps', title: '整體滿意度' }] }), (e) => e.code === 'SURVEY_QUESTION_LOCKED');
  await assert.rejects(S.update(pool, 1, '5', { ...body, expectedVersion: '1' }), (e) => e.code === 'SURVEY_VERSION_CONFLICT');
  await assert.rejects(S.update(pool, 1, '5', { ...body, questions: [{ id: '99', type: 'text', title: 'x' }] }), (e) => e.status === 409);
});

test('自動發送: one invitation per completed session, with its own link, in-app and on LINE when the survey says so', async () => {
  const c = fake([
    [/FROM surveys s WHERE s.status='open' AND s.trigger_kind<>'none'/, () => [[surveyRow({ id: '1', title: '療程體驗問卷', triggerKind: 'service_session', linePush: 1, rewardCouponId: '7' })]]],
    [/FROM service_session_logs l JOIN service_entitlements e/, (sql, args) => {
      assert.doesNotMatch(sql, /survey_trigger_products/);
      assert.deepEqual(args, ['2026-12-28 01:00:00.000', '2026-12-21 01:00:00.000', '1', 100]);
      return [[{ orderId: '50', sessionNo: 2, completedAt: '2026-12-27 10:00:00.000000', userId: 6, productId: '3', name: '水光', resourceId: '2' }]];
    }],
    [/INSERT IGNORE INTO survey_invitations/, (_sql, args) => {
      assert.equal(args[0], '1'); assert.match(args[1], /^[a-f0-9]{32}$/);
      assert.deepEqual(args.slice(2), [6, 'session:50:2', 'service_session', '50', 2, '3', '2', '2026-12-27 10:00:00.000', '2026-12-28 04:00:00.000', '2027-01-27 04:00:00.000']);
      return [{ affectedRows: 1, insertId: 900 }];
    }],
    [/INSERT INTO (commerce|member)_notifications/, () => [{ affectedRows: 1 }]],
  ]);
  assert.deepEqual(await S.run(c, { now }), { surveyInvites: 1 });
  const notice = c.log.find((q) => /INSERT INTO commerce_notifications/.test(q.sql));
  const payload = JSON.parse(notice.args[3]);
  assert.equal(notice.args[1], 'survey:inv:900');
  assert.equal(payload.line, true);
  assert.match(payload.token, /^[a-f0-9]{32}$/);
  assert.equal(payload.text, '感謝您體驗「水光」，邀請您花 1 分鐘填寫「療程體驗問卷」，您的意見能幫助我們做得更好。填寫完成可獲得一張優惠券。');
  assert.equal(N.notificationText('survey_invite', { surveyTitle: '使用心得', productName: '保濕精華 等 2 項商品', about: 'goods' }),
    '感謝您購買「保濕精華 等 2 項商品」，邀請您花 1 分鐘填寫「使用心得」，您的意見能幫助我們做得更好。');
  const line = await require('../services/commerce-line-message').lineMessage(c, { kind: 'survey_invite' }, payload);
  assert.deepEqual(line, { lines: ['【問卷邀請】', payload.text], path: '/survey/i/' + payload.token, linkLabel: '填寫問卷' });
  assert.deepEqual(await S.run(fake([[/./, () => { throw Object.assign(Error('no'), { code: 'ER_NO_SUCH_TABLE' }); }]]), { now }), { surveyInvites: 0 });
});

test('自動發送 (商品): completed goods orders with a chosen product; a survey made today does not reach back', async () => {
  const c = fake([
    [/FROM surveys s WHERE s.status='open'/, () => [[surveyRow({ triggerKind: 'order_completed', triggerScope: 'products', delayHours: 72, createdAt: '2026-12-24 00:00:00.000000' })]]],
    [/FROM orders o JOIN commerce_order_terms t/, (sql, args) => {
      assert.match(sql, /survey_trigger_products tp ON tp.product_id=i.product_id AND tp.survey_id=\?/);
      assert.deepEqual(args, ['2026-12-25 04:00:00.000', '2026-12-24 00:00:00.000', '5', '5', 100]);
      return [[{ orderId: '70', userId: 9, completedAt: '2026-12-25 01:00:00.000000', name: '保濕精華', items: 2 }]];
    }],
    [/INSERT IGNORE INTO survey_invitations/, (_sql, args) => { assert.equal(args[4], 'order_completed'); return [{ affectedRows: 0 }]; }],
  ]);
  assert.deepEqual(await S.run(c, { now }), { surveyInvites: 0 }); // already invited by another run
});

const inviteRow = (over = {}) => ({ id: '900', surveyId: '1', userId: 6, productId: '3', resourceId: '2', sessionNo: 2, expiresAt: '2027-01-27 04:00:00.000000',
  responseId: null, productName: '水光', sessionsTotal: 6, ...over });
function submitPool({ survey = {}, invite = null, dup = false, coupon = null } = {}) {
  return fake([
    [/FROM survey_invitations i LEFT JOIN products/, () => [invite ? [invite] : []]],
    [/FROM surveys s WHERE s.(id|public_code)=\?/, () => [[surveyRow(survey)]]],
    [/FROM survey_questions WHERE survey_id=\? AND hidden=0/, () => [Q]],
    [/^INSERT INTO survey_responses/, () => { if (dup) throw Object.assign(Error('dup'), { code: 'ER_DUP_ENTRY' }); return [{ insertId: 77 }]; }],
    [/^UPDATE survey_invitations SET response_id/, () => [{ affectedRows: 1 }]],
    [/SELECT scope FROM coupons LIMIT 0/, () => [[]]],
    [/FROM coupons c WHERE c.id=\?/, () => [coupon ? [coupon] : []]],
    [/SELECT u.id FROM users u WHERE u.id=\?/, () => [[{ id: 6 }]]],
    [/^INSERT INTO member_coupons/, () => [{ insertId: 300 }]],
    [/INSERT INTO (commerce|member)_notifications/, () => [{ affectedRows: 1 }]],
    [/SELECT id FROM member_coupons WHERE issue_key/, () => [[{ id: 300 }]]],
    [/^UPDATE survey_responses SET reward_member_coupon_id/, () => [{ affectedRows: 1 }]],
    [/FROM survey_responses WHERE survey_id=\? AND member_once/, () => [[]]],
  ]);
}
const token = 'a'.repeat(32);

test('邀請連結: answered without signing in, once, within the deadline; the reward coupon goes to the invited member', async () => {
  const coupon = { id: 7, name: '感謝填答 100 元', valid_days: 30, kind: 'member', is_enabled: 1 };
  const pool = submitPool({ survey: { id: '1', audience: 'members', rewardCouponId: '7' }, invite: inviteRow(), coupon });
  const r = await S.submit(pool, { by: 'invitation', token }, undefined, { answers: good }, { now });
  assert.deepEqual(r, { submitted: true, thanks: '謝謝您', reward: { name: '感謝填答 100 元' } });
  const ins = pool.log.find((q) => /^INSERT INTO survey_responses/.test(q.sql)).args;
  assert.deepEqual(ins.slice(0, 7), ['1', '900', 'invitation', '6', null, '3', '2']);
  assert.equal(pool.log.find((q) => /^INSERT INTO member_coupons/.test(q.sql)).args[2], 'survey:77');
  assert.equal(pool.log.find((q) => /^INSERT INTO member_coupons/.test(q.sql)).args[3], 'survey');
  await assert.rejects(S.submit(submitPool({ invite: inviteRow({ responseId: '5' }) }), { by: 'invitation', token }, null, { answers: good }, { now }), (e) => e.code === 'SURVEY_ALREADY_SUBMITTED');
  await assert.rejects(S.submit(submitPool({ invite: inviteRow({ expiresAt: '2026-12-28 03:59:59.000000' }) }), { by: 'invitation', token }, null, { answers: good }, { now }), (e) => e.code === 'SURVEY_EXPIRED');
  await assert.rejects(S.submit(submitPool({ survey: { status: 'closed' }, invite: inviteRow() }), { by: 'invitation', token }, null, { answers: good }, { now }), (e) => e.code === 'SURVEY_CLOSED');
  await assert.rejects(S.submit(submitPool(), { by: 'invitation', token: 'nope' }, null, { answers: good }, { now }), (e) => e.status === 404);
});

test('公開連結: anyone may answer an "anyone" survey; a members-only one needs sign-in; a member answers once', async () => {
  const anon = submitPool();
  await S.submit(anon, { by: 'link', code: 'Abc123Def456' }, undefined, { answers: good }, { now });
  assert.deepEqual(anon.log.find((q) => /^INSERT INTO survey_responses/.test(q.sql)).args.slice(0, 5), ['5', null, 'link', null, null]);
  const guest = submitPool();
  await S.submit(guest, { by: 'link', code: 'Abc123Def456' }, { id: 40, role: 'guest' }, { answers: good }, { now });
  assert.equal(guest.log.find((q) => /^INSERT INTO survey_responses/.test(q.sql)).args[3], null); // 訪客結帳 buyers count as not signed in
  const member = submitPool();
  await S.submit(member, { by: 'link', code: 'Abc123Def456' }, { id: 6, role: 'member' }, { answers: good }, { now });
  assert.deepEqual(member.log.find((q) => /^INSERT INTO survey_responses/.test(q.sql)).args.slice(3, 5), ['6', '6']);
  await assert.rejects(S.submit(submitPool({ dup: true }), { by: 'link', code: 'Abc123Def456' }, { id: 6, role: 'member' }, { answers: good }, { now }), (e) => e.status === 409);
  await assert.rejects(S.submit(submitPool({ survey: { audience: 'members' } }), { by: 'link', code: 'Abc123Def456' }, undefined, { answers: good }, { now }), (e) => e.status === 401);
  await assert.rejects(S.submit(submitPool({ survey: { status: 'draft' } }), { by: 'link', code: 'Abc123Def456' }, undefined, { answers: good }, { now }), (e) => e.status === 404);
  await assert.rejects(S.submit(submitPool(), { by: 'link', code: 'Abc123Def456' }, undefined, { answers: {} }, { now }), (e) => e.status === 400);
});

test('填寫頁: login for members-only links, answered / expired states, hidden questions and options left out', async () => {
  const f = await S.form(submitPool({ survey: { audience: 'members' } }), { by: 'link', code: 'Abc123Def456' }, undefined, { now });
  assert.equal(f.state, 'login');
  assert.deepEqual(f.questions, []);
  const open = await S.form(submitPool({ invite: inviteRow() }), { by: 'invitation', token }, undefined, { now });
  assert.equal(open.state, 'open');
  assert.deepEqual(open.about, { productName: '水光', sessionNo: 2, sessionsTotal: 6 });
  assert.deepEqual(open.questions.find((q) => q.id === '4').config.options, [{ id: 'o1', label: '親友' }, { id: 'o3', label: 'IG' }]);
  assert.equal((await S.form(submitPool({ invite: inviteRow({ responseId: '1' }) }), { by: 'invitation', token }, undefined, { now })).state, 'answered');
  assert.equal((await S.form(submitPool({ invite: inviteRow({ expiresAt: '2026-12-01 00:00:00.000000' }) }), { by: 'invitation', token }, undefined, { now })).state, 'expired');
});

test('問卷結果: counts per option and 其他, averages, NPS, per treatment and 服務人員; CSV opens in Excel and is not a formula', async () => {
  const rows = [
    { id: '3', via: 'invitation', userId: '6', memberNo: 'CY260006', productId: '3', productName: '水光', resourceId: '2', resourceName: '小美', submittedAt: '2026-12-27 10:00:00.000000', rewarded: 1,
      answers: { '4': { choice: 'o1' }, '5': { choices: ['o1', 'o2'] }, '6': 5, '7': 10, '2': '=1+1' } },
    { id: '2', via: 'invitation', userId: '7', memberNo: null, productId: '3', productName: '水光', resourceId: null, resourceName: null, submittedAt: '2026-12-26 10:00:00.000000', rewarded: 0,
      answers: JSON.stringify({ '4': { choice: 'other', other: '路過' }, '6': 3, '7': 5 }) },
    { id: '1', via: 'link', userId: null, memberNo: null, productId: null, productName: null, resourceId: null, resourceName: null, submittedAt: '2026-12-25 10:00:00.000000', rewarded: 0,
      answers: { '4': { choice: 'o2' }, '6': 4 } },
  ];
  const pool = fake([
    [/FROM surveys s WHERE s.id=\?/, () => [[surveyRow({ triggerKind: 'service_session' })]]],
    [/SELECT title FROM surveys/, () => [[{ title: '講座回饋' }]]],
    [/FROM survey_questions WHERE survey_id=\? ORDER BY/, () => [Q]],
    [/FROM survey_responses r LEFT JOIN users u/, (_sql, args) => { assert.deepEqual(args.slice(0, 3), ['5', '2026-11-30 16:00:00.000', '2026-12-31 16:00:00.000']); return [rows]; }],
    [/FROM survey_invitations WHERE survey_id=\?/, () => [[{ invited: 4, answered: 2 }]]],
    [/JOIN service_schedule_resources sr/, () => [[{ id: '2', name: '小美' }]]],
    [/JOIN products p ON p.id=r.product_id/, () => [[{ id: '3', name: '水光' }]]],
  ]);
  const r = await S.report(pool, '5', { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(r.totals, { responses: 3, viaInvitation: 2, viaLink: 1, members: 2, invited: 4, invitedAnswered: 2, responseRate: 50, rewarded: 1 });
  const where = r.questions.find((q) => q.id === '4');
  assert.deepEqual(where.options.map((o) => [o.label, o.count]), [['親友', 1], ['舊選項', 1], ['IG', 0], ['其他', 1]]);
  assert.deepEqual(where.others.map((o) => [o.text, o.member]), [['路過', '#7']]);
  const score = r.questions.find((q) => q.id === '6');
  assert.equal(score.average, 4);
  assert.deepEqual(score.spread.map((s) => s.count), [0, 0, 1, 1, 1]);
  const rec = r.questions.find((q) => q.id === '7');
  assert.deepEqual([rec.nps, rec.promoters, rec.detractors], [0, 1, 1]);
  assert.deepEqual(r.byResource.map((g) => [g.name, g.responses, g.scores[0].average]), [['未指定時段', 2, 3.5], ['小美', 1, 5]]);
  assert.deepEqual(r.byProduct.map((g) => [g.name, g.responses]), [['水光', 2], ['未指定', 1]]);

  const { csv } = await S.exportCsv(pool, '5', { from: '2026-12-01', to: '2026-12-31' });
  assert.ok(csv.startsWith('\uFEFF填寫時間,填寫方式,會員,商品 / 療程,服務人員,姓名,'));
  const first = csv.split('\r\n')[1];
  assert.ok(first.startsWith("2026-12-27 18:00,邀請,CY260006,水光,小美,'=1+1,,親友,保濕、美白,5,10"), first);
  assert.ok(csv.split('\r\n')[2].includes(',其他：路過,'));
});

test('發送問卷: members picked by tier / 得知管道 / purchases / LINE, a member already sent is skipped; open surveys only', async () => {
  const invited = [];
  const pool = fake([
    [/FROM surveys s WHERE s.id=\? FOR UPDATE/, () => [[surveyRow({ status: 'open', linePush: 1 })]]],
    [/SELECT u.id FROM users u WHERE/, (sql, args) => {
      assert.match(sql, /u.tier=\? AND u.signup_source=\? AND EXISTS\(SELECT 1 FROM orders o/);
      assert.match(sql, /EXISTS\(SELECT 1 FROM line_bindings b/);
      assert.deepEqual(args, ['blue', 'social', 5001]);
      return [[{ id: 6 }, { id: 9 }]];
    }],
    [/INSERT IGNORE INTO survey_invitations/, (_sql, args) => { invited.push(args[3]); return [{ affectedRows: args[2] === 9 ? 0 : 1, insertId: 1 }]; }],
    [/INSERT INTO (commerce|member)_notifications/, () => [{ affectedRows: 1 }]],
  ]);
  assert.deepEqual(await S.send(pool, '5', { tier: 'blue', source: 'social', buyers: 'buyers', lineOnly: true }, { now }), { sent: 1, skipped: 1 });
  assert.deepEqual(invited, ['member:6', 'member:9']);
  const draft = fake([[/FROM surveys s WHERE s.id=\? FOR UPDATE/, () => [[surveyRow({ status: 'draft' })]]]]);
  await assert.rejects(S.send(draft, '5', {}, { now }), (e) => e.code === 'SURVEY_NOT_OPEN');
  await assert.rejects(S.send(pool, '5', { tier: 'gold' }, { now }), (e) => e.status === 400);
});

test('the built-in 療程體驗問卷 cannot be deleted; a sent survey cannot go back to draft or be deleted', async () => {
  await assert.rejects(S.remove(fake([[/SELECT seed_key FROM surveys/, () => [[{ seed_key: 'service_experience' }]]]]), '1'), (e) => e.code === 'SURVEY_BUILT_IN');
  await assert.rejects(S.remove(fake([[/SELECT seed_key FROM surveys/, () => [[{ seed_key: null }]]], [/AS n$/, () => [[{ n: 1 }]]]]), '5'), (e) => e.code === 'SURVEY_IN_USE');
  await assert.rejects(S.setStatus(fake([[/SELECT version FROM surveys/, () => [[{ version: '2' }]]], [/AS n$/, () => [[{ n: 2 }]]]]), 1, '5', { status: 'draft', expectedVersion: '2' }),
    (e) => e.code === 'SURVEY_STATUS_INVALID');
  await assert.rejects(S.setStatus(fake([[/SELECT version FROM surveys/, () => [[{ version: '2' }]]], [/FROM survey_questions/, () => [[Q[0]]]]]), 1, '5', { status: 'open', expectedVersion: '2' }),
    (e) => e.message === '請先新增至少 1 題再發布');
});
