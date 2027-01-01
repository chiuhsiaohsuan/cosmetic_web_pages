'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/product-reviews');

// A pool that answers each query from a list of handlers (regex → rows) and records what ran.
function fakePool(handlers) {
  const log = [];
  const query = async (sql, args = []) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    if (/FROM product_review_photos WHERE review_id IN/.test(sql)) return [[]]; // 評論照片 (074): none unless a test says so
    if (/FROM review_masked_terms|SELECT id, mask_terms FROM/.test(sql)) return [[]]; // 敏感字遮蔽 (081): nothing unless a test says so
    if (/SET mask_terms=NULL/.test(sql)) return [{ affectedRows: 1 }];
    // 評論送點數 (095): the database is older than 095 and no campaign runs, unless a test says otherwise.
    if (/text_submitted_at/.test(sql)) throw Object.assign(Error('old'), { code: 'ER_BAD_FIELD_ERROR' });
    if (/FROM point_campaigns p WHERE p.auto_issue=\?/.test(sql)) return [[]];
    throw Error('unexpected SQL: ' + sql.slice(0, 80));
  };
  const conn = { query, beginTransaction: async () => log.push({ sql: 'BEGIN' }), commit: async () => log.push({ sql: 'COMMIT' }),
    rollback: async () => log.push({ sql: 'ROLLBACK' }), release: () => {} };
  return { query, getConnection: async () => conn, log };
}
const noDb = { query: async () => { throw Error('no SQL expected'); }, getConnection: async () => { throw Error('no SQL expected'); } };
const member = { id: 2, role: 'member' };
const row = (over = {}) => ({ id: 5, family_id: 7, order_id: 30, user_id: 2, rating: 5, body: '保濕效果很好，質地清爽', display_name: '小美',
  status: 'pending', reason_code: null, reason_note: null, reply: null, version: 1, created_at: '2026-12-10T02:00:00.123000Z', reviewed_at: null, replied_at: null, ...over });
const ok = { orderId: '30', familyId: '7', rating: 4, body: '保濕效果很好，質地清爽', displayName: '' };

test('a review needs 1-5 stars; 使用心得 is empty or 10-500 characters; a nickname of at most 20 (empty = 匿名); refused before any SQL', async () => {
  for (const [bad, msg] of [
    [{ rating: 0 }, /星/], [{ rating: 6 }, /星/], [{ rating: 4.5 }, /星/],
    [{ body: '太好用了' }, /至少 10/], [{ body: '好'.repeat(501) }, /最多 500/], [{ body: 12345678901 }, /使用心得/],
    [{ body: '很好用很好用很好用\u0007' }, /無法顯示/], [{ displayName: '一'.repeat(21) }, /暱稱最多/], [{ displayName: '小\n美' }, /無法顯示/],
    [{ orderId: 'x' }, /訂單編號/], [{ familyId: '0' }, /商品編號/],
  ]) await assert.rejects(S.submit(noDb, member, { ...ok, ...bad }), msg, JSON.stringify(bad));
  assert.deepEqual(S.input({ rating: 5, body: '  第一次用就愛上了這個味道 \r\n', displayName: '  ' }),
    { rating: 5, body: '第一次用就愛上了這個味道', displayName: null });
  assert.deepEqual(S.input({ rating: 3, body: '   ' }), { rating: 3, body: null, displayName: null }); // stars only
  assert.equal(S.input({ rating: 5, body: '😀'.repeat(10) }).body.length, 20); // an emoji is one character, as in MySQL
  await assert.rejects(S.submit(noDb, { id: 1, role: 'admin' }, ok), /管理員帳號/); // staff do not review
});

test('only products of the member\'s own shipped, not-cancelled order can be reviewed, once per order', async () => {
  const none = fakePool([[/FROM orders o JOIN order_items/, () => [[]]]]);
  await assert.rejects(S.submit(none, member, ok), { status: 403, code: 'REVIEW_NOT_ALLOWED' });
  const eligibility = none.log[0];
  for (const want of [/o\.user_id=\?/, /shipped_at IS NOT NULL/, /order_status<>'已取消'/, /payment_method<>'points'/, /product_kind='fixed_physical'/])
    assert.match(eligibility.sql, want);
  assert.deepEqual(eligibility.args, ['30', 2, '7']);
  const twice = fakePool([
    [/FROM orders o JOIN order_items/, () => [[{ family_id: '7' }]]],
    [/INSERT INTO product_reviews/, () => { throw Object.assign(Error('dup'), { code: 'ER_DUP_ENTRY' }); }],
  ]);
  await assert.rejects(S.submit(twice, member, ok), { status: 409, code: 'REVIEW_EXISTS' });
});

test('written reviews wait for checking; stars only are shown at once (nothing to check)', async () => {
  const sent = (status) => fakePool([
    [/FROM orders o JOIN order_items/, () => [[{ family_id: '7', name: 'PDRN 精華' }]]],
    [/^\s*INSERT INTO product_reviews/, () => [{ insertId: 5 }]],
    [/FROM product_reviews WHERE id=\?/, () => [[row({ status, body: status === 'approved' ? null : row().body })]]],
  ]);
  const p = sent('pending');
  const { review } = await S.submit(p, member, { ...ok, displayName: '小美' });
  assert.deepEqual(review, { photos: [], id: '5', rating: 5, body: '保濕效果很好，質地清爽', displayName: '小美', status: 'pending', reason: null,
    reply: null, createdAt: '2026-12-10T02:00:00.123Z', version: '1' });
  const sentRow = (x) => x.log.find((l) => /INSERT INTO product_reviews/.test(l.sql));
  assert.equal(sentRow(p).args[6], 'pending');
  assert.match(sentRow(p).sql, /NULL,UTC_TIMESTAMP\(3\),UTC_TIMESTAMP\(3\)\)/); // not reviewed yet
  const q = sent('approved');
  await S.submit(q, member, { ...ok, body: '' });
  assert.deepEqual(sentRow(q).args.slice(4, 7), [null, null, 'approved']);
});

test('a member may change a review at any time: new stars count at once, unchanged text keeps its status, changed text is checked again', async () => {
  const editing = (old) => fakePool([
    [/^\s*SELECT .* FROM product_reviews WHERE id=\? AND user_id=\?/s, () => [[old]]],
    [/^\s*UPDATE product_reviews/, () => [{ affectedRows: 1 }]],
  ]);
  // Same text, new score: an approved text stays on the page.
  const a = editing(row({ status: 'approved', reviewed_at: '2026-12-10T03:00:00.000000Z' }));
  await S.edit(a, 2, '5', { version: '1', rating: 2, body: '保濕效果很好，質地清爽' });
  assert.deepEqual(a.log[2].args.slice(0, 6), [2, '保濕效果很好，質地清爽', null, 'approved', null, null]);
  // Changed text of a sent-back review: back to waiting, the reason is cleared.
  const b = editing(row({ status: 'rejected', reason_code: 'medical', reviewed_at: '2026-12-10T03:00:00.000000Z' }));
  await S.edit(b, 2, '5', { version: '1', rating: 4, body: '香味很舒服，吸收快速，不黏膩' });
  assert.deepEqual(b.log[2].args.slice(3, 6), ['pending', null, null]);
  // Text removed: stars only, shown at once.
  const c = editing(row({ status: 'hidden', reason_code: 'abusive', reviewed_at: '2026-12-10T03:00:00.000000Z' }));
  await S.edit(c, 2, '5', { version: '1', rating: 1, body: '' });
  assert.deepEqual(c.log[2].args.slice(1, 6), [null, null, 'approved', null, null]);
  const stale = fakePool([[/^\s*SELECT/, () => [[row()]]], [/^\s*UPDATE/, () => [{ affectedRows: 0 }]]]);
  await assert.rejects(S.edit(stale, 2, '5', { version: '1', rating: 3, body: '' }), { code: 'REVIEW_VERSION' });
  await assert.rejects(S.edit(fakePool([[/^\s*SELECT/, () => [[]]]]), 2, '5', { version: '1', rating: 3 }), { code: 'REVIEW_NOT_FOUND' });
});

test('商品頁: the score counts every review\'s stars whatever happened to its text; the list shows approved texts only', async () => {
  const p = fakePool([
    [/GROUP BY rating/, () => [[{ rating: 5, n: 3, texts: '2' }, { rating: 4, n: 1, texts: '0' }, { rating: 1, n: 1, texts: '1' }]]],
    [/ORDER BY rating DESC/, () => [[{ id: 9, rating: 5, body: '保濕效果很好，質地清爽', display_name: null, reply: '謝謝您的支持',
      replied_at: '2026-12-10T03:00:00.000000Z', created_at: '2026-12-10T02:00:00.000000Z' }]]],
  ]);
  const r = await S.publicList(p, '7', { sort: 'high', page: '1' });
  assert.deepEqual(r.summary, { count: 5, average: 4, stars: [1, 0, 0, 1, 3], texts: 3 });
  assert.doesNotMatch(p.log[0].sql, /WHERE family_id=\? AND status/); // every status counts toward the score
  assert.match(p.log[1].sql, /status='approved' AND body IS NOT NULL/);
  assert.deepEqual(r.items[0], { id: '9', rating: 5, body: '保濕效果很好，質地清爽', name: '匿名', verified: true,
    createdAt: '2026-12-10T02:00:00.000Z', reply: '謝謝您的支持', repliedAt: '2026-12-10T03:00:00.000Z', photos: [] });
  // Stars but no shown text: the score is there, no list query runs; an unknown sort falls back to newest.
  const starsOnly = fakePool([[/GROUP BY rating/, () => [[{ rating: 2, n: 1, texts: 0 }]]]]);
  assert.deepEqual((await S.publicList(starsOnly, '7', { sort: 'x; DROP' })).summary, { count: 1, average: 2, stars: [0, 1, 0, 0, 0], texts: 0 });
  assert.equal(starsOnly.log.length, 1);
});

test('商品卡片 summaries count every review, take at most 60 valid ids and ignore the rest', async () => {
  assert.deepEqual(await S.summaries(noDb, 'a,b,0'), { items: [] });
  const ids = Array.from({ length: 70 }, (_, i) => String(i + 1)).join(',') + ',1,x';
  const p = fakePool([[/AVG\(rating\)/, () => [[{ family_id: '3', n: 2, avg: '4.5000' }]]]]);
  assert.deepEqual(await S.summaries(p, ids), { items: [{ familyId: '3', count: 2, average: 4.5 }] });
  assert.equal(p.log[0].args.length, 60);
  assert.doesNotMatch(p.log[0].sql, /status/);
});

test('後台 lists written reviews only; send back or hide only for a published reason; the member is told in the same transaction', async () => {
  const listed = fakePool([[/GROUP BY status/, () => [[{ status: 'pending', n: 2 }]]], [/FROM product_reviews r JOIN/, () => [[]]]]);
  await S.adminList(listed, { status: 'pending' });
  for (const q of listed.log) assert.match(q.sql, /body IS NOT NULL/);
  await assert.rejects(S.decide(noDb, 1, '5', { action: 'reject', version: '1' }), /刊登規範/);
  await assert.rejects(S.decide(noDb, 1, '5', { action: 'hide', version: '1', reasonCode: 'low_rating' }), /刊登規範/);
  await assert.rejects(S.decide(noDb, 1, '5', { action: 'delete', version: '1' }), /操作/);
  const decided = (status, affected = 1) => fakePool([
    [/^\s*UPDATE product_reviews/, () => [{ affectedRows: affected }]],
    [/FROM product_reviews WHERE id=\?/, () => [[row({ status, version: 2, reason_code: status === 'rejected' || status === 'hidden' ? 'medical' : null })]]],
    [/INSERT INTO commerce_notifications/, () => [{}]],
    [/INSERT INTO member_notifications/, () => [{}]],
  ]);
  const p = decided('rejected');
  assert.deepEqual(await S.decide(p, 1, '5', { action: 'reject', version: '1', reasonCode: 'medical', reasonNote: '請改寫「美白淡斑」' }),
    { id: '5', status: 'rejected', version: '2' });
  assert.equal(p.log[0].sql, 'BEGIN');
  assert.equal(p.log.at(-1).sql, 'COMMIT');
  assert.deepEqual(p.log[1].args.slice(0, 3), ['rejected', 'medical', '請改寫「美白淡斑」']);
  assert.equal(p.log[1].args.at(-1), 'pending');
  const notice = p.log.find((q) => /INSERT INTO commerce_notifications/.test(q.sql));
  assert.equal(notice.args[2], 'review_rejected');
  assert.equal(notice.args[1], 'review:5:reject:2');
  assert.equal(JSON.parse(notice.args[3]).orderId, '30');
  // Hiding needs a reason and tells the member; showing again tells nobody; a stale version is rolled back.
  const h = decided('hidden');
  await S.decide(h, 1, '5', { action: 'hide', version: '1', reasonCode: 'personal_data' });
  assert.equal(h.log.find((q) => /INSERT INTO commerce_notifications/.test(q.sql)).args[2], 'review_hidden');
  const s = decided('approved');
  await S.decide(s, 1, '5', { action: 'show', version: '1' });
  assert.deepEqual(s.log[1].args.slice(0, 3), ['approved', null, null]);
  assert.equal(s.log.filter((q) => /notifications/.test(q.sql)).length, 0);
  const stale = decided('pending', 0);
  await assert.rejects(S.decide(stale, 1, '5', { action: 'approve', version: '1' }), { code: 'REVIEW_VERSION' });
  assert.equal(stale.log.at(-1).sql, 'ROLLBACK');
});

test('the member sees the reason as its published label', async () => {
  const p = fakePool([
    [/FROM orders o JOIN order_items/, () => [[{ family_id: '7', name: 'PDRN 精華' }]]],
    [/FROM product_reviews WHERE order_id=\?/, () => [[row({ status: 'rejected', reason_code: 'medical', reason_note: '請改寫「美白淡斑」', reviewed_at: '2026-12-10T03:00:00.000000Z' })]]],
  ]);
  const r = await S.mine(p, 2, '30');
  assert.equal(r.items[0].review.reason, '含醫療效能或療效用語：請改寫「美白淡斑」');
});

test('the company replies only under a shown or hidden text; an empty reply removes it', async () => {
  const p = fakePool([
    [/^\s*UPDATE product_reviews SET reply/, () => [{ affectedRows: 1 }]],
    [/SELECT id,status,body,reply,version/, () => [[{ id: 5, status: 'approved', body: 'x', reply: null, version: 3 }]]],
  ]);
  assert.deepEqual(await S.reply(p, '5', { version: '2', reply: '  ' }), { id: '5', reply: null, version: '3' });
  assert.equal(p.log[0].args[0], null);
  const waiting = fakePool([
    [/^\s*UPDATE product_reviews SET reply/, () => [{ affectedRows: 0 }]],
    [/SELECT id,status,body,reply,version/, () => [[{ id: 5, status: 'pending', body: 'x', reply: null, version: 1 }]]],
  ]);
  await assert.rejects(S.reply(waiting, '5', { version: '1', reply: '謝謝您' }), { code: 'REVIEW_NOT_APPROVED' });
  await assert.rejects(S.reply(noDb, '5', { version: '1', reply: '謝'.repeat(501) }), /最多 500/);
});

test('before 062 is applied the storefront shows no reviews and member / admin pages say the database is not updated', async () => {
  const express = require('express');
  const missing = { query: async () => { throw Object.assign(Error("Table 'cosmetic_v2.product_reviews' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); } };
  const pass = (req, _res, next) => { req.user = { id: 2, role: 'admin' }; next(); };
  const R = require('../routes/product-reviews').createProductReviewRouters({ pool: missing, verifyToken: pass, verifyAdmin: pass });
  const app = express().use(express.json()).use('/r', R.publicRouter).use('/m', R.member).use('/a', R.admin);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const pub = await fetch(base + '/r/family/7');
    assert.equal(pub.status, 200);
    assert.equal((await pub.json()).summary.count, 0);
    assert.deepEqual(await (await fetch(base + '/r/summary?ids=1,2')).json(), { items: [] });
    const mine = await fetch(base + '/m/order/30');
    assert.equal(mine.status, 503);
    assert.equal((await mine.json()).code, 'REVIEW_SCHEMA_MISSING');
    const adm = await fetch(base + '/a?status=pending');
    assert.equal((await adm.json()).message, '資料庫尚未套用 062（商品評論）');
  } finally { server.close(); }
});

test('評論照片: up to 3 under a written review of one\'s own; a new picture sends the review back to 待審核', async () => {
  const adding = (old, n = 0) => fakePool([
    [/FROM product_reviews WHERE id=\? AND user_id=\? FOR UPDATE/, () => [[old]]],
    [/COUNT\(\*\) AS n FROM product_review_photos/, () => [[{ n }]]],
    [/INSERT INTO product_review_photos/, () => [{ insertId: 11 }]],
    [/UPDATE product_reviews SET status='pending'/, () => [{ affectedRows: 1 }]],
    [/FROM product_reviews WHERE id=\?$/, () => [[{ ...old, status: 'pending', version: 2 }]]],
    [/FROM product_review_photos WHERE review_id IN/, () => [[{ id: 11, review_id: 5 }]]],
  ]);
  const p = adding(row({ status: 'approved', reviewed_at: '2026-12-10T03:00:00.000000Z' }));
  const { review } = await S.addPhoto(p, 2, '5', { version: '1' }, 'review-photos/a.webp');
  assert.equal(review.status, 'pending');
  assert.deepEqual(review.photos, ['11']);
  assert.ok(p.log.some((x) => x.sql === 'COMMIT'));
  await assert.rejects(S.addPhoto(adding(row(), 3), 2, '5', { version: '1' }, 'review-photos/a.webp'), /最多 3 張/);
  await assert.rejects(S.addPhoto(adding(row({ body: null, status: 'approved' })), 2, '5', { version: '1' }, 'review-photos/a.webp'), /先寫下使用心得/);
  await assert.rejects(S.addPhoto(adding(row({ version: 4 })), 2, '5', { version: '1' }, 'review-photos/a.webp'), { code: 'REVIEW_VERSION' });
  await assert.rejects(S.addPhoto(adding(undefined), 2, '5', { version: '1' }, 'review-photos/a.webp'), { code: 'REVIEW_NOT_FOUND' });
  // A review with pictures keeps its text.
  const withPhoto = fakePool([
    [/^\s*SELECT .* FROM product_reviews WHERE id=\? AND user_id=\?/s, () => [[row()]]],
    [/FROM product_review_photos WHERE review_id IN/, () => [[{ id: 11, review_id: 5 }]]],
  ]);
  await assert.rejects(S.edit(withPhoto, 2, '5', { version: '1', rating: 3, body: '' }), /保留使用心得/);
});

test('評論照片 are shown to anyone only once approved; to the writer and 後台 at any time; removing one keeps the status', async () => {
  const pic = (status) => fakePool([[/FROM product_review_photos p JOIN product_reviews r/, () => [[{ stored_path: 'review-photos/a.webp', status, user_id: 2 }]]]]);
  assert.deepEqual(await S.photoFile(pic('approved'), '11'), { path: 'review-photos/a.webp', approved: true });
  assert.equal(await S.photoFile(pic('pending'), '11'), null);
  assert.equal(await S.photoFile(pic('pending'), '11', { userId: 3 }), null);
  assert.ok(await S.photoFile(pic('pending'), '11', { userId: 2 }));
  assert.ok(await S.photoFile(pic('rejected'), '11', { admin: true }));
  const missing = { query: async () => { throw Object.assign(Error("Table 'product_review_photos' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.equal(await S.photoFile(missing, '11'), null);
  const p = fakePool([
    [/SELECT id,version FROM product_reviews/, () => [[{ id: 5, version: 2 }]]],
    [/SELECT stored_path FROM product_review_photos/, () => [[{ stored_path: 'review-photos/a.webp' }]]],
    [/DELETE FROM product_review_photos/, () => [{ affectedRows: 1 }]],
    [/UPDATE product_reviews SET version/, () => [{ affectedRows: 1 }]],
    [/FROM product_reviews WHERE id=\?$/, () => [[row({ status: 'approved', version: 3, reviewed_at: '2026-12-10T03:00:00.000000Z' })]]],
  ]);
  const out = await S.removePhoto(p, 2, '5', '11', { version: '2' });
  assert.deepEqual(out.oldImages, ['review-photos/a.webp']);
  assert.equal(out.review.status, 'approved');
  assert.ok(!p.log.some((x) => /status=/.test(x.sql) && /UPDATE/.test(x.sql)));
});

test('敏感字遮蔽 (081): list words and the words picked from a review show as one * per character on the storefront only', async () => {
  assert.equal(S.maskText('擦了三天就根治痘痘，ABC 也說有療效', ['根治', '療效', 'abc']), '擦了三天就**痘痘，*** 也說有**');
  assert.equal(S.maskText('抗發炎和發炎', ['發炎', '抗發炎']), '***和**'); // overlapping words
  assert.equal(S.maskText('沒有要遮的字', []), '沒有要遮的字');
  const body = '用了一週痘痘消炎了，推薦給 LINE 好友 abc123';
  const p = fakePool([
    [/SELECT rating, COUNT/, () => [[{ rating: 5, n: 1, texts: 1 }]]],
    [/WHERE family_id=\? AND status='approved'/, () => [[{ id: 5, rating: 5, body, display_name: null, reply: null, created_at: '2026-12-10T02:00:00.000000Z' }]]],
    [/FROM review_masked_terms/, () => [[{ id: 1, term: '消炎' }]]],
    [/SELECT id, mask_terms FROM/, () => [[{ id: 5, mask_terms: ['abc123'] }]]],
  ]);
  const page = await S.publicList(p, '7');
  assert.equal(page.items[0].body, '用了一週痘痘**了，推薦給 LINE 好友 ******');
  // 後台 picks words: each must be in the text; at most 20; the earlier pick is replaced.
  const rowFor = fakePool([[/SELECT id, body, version FROM product_reviews/, () => [[{ id: 5, body, version: 3 }]]],
    [/UPDATE product_reviews SET mask_terms=\?/, () => [{ affectedRows: 1 }]]]);
  await assert.rejects(S.setMask(rowFor, '5', { version: '3', terms: ['不存在'] }), /不在這則評論/);
  await assert.rejects(S.setMask(rowFor, '5', { version: '3', terms: Array(21).fill('痘') }), /最多遮蔽 20/);
  const done = await S.setMask(rowFor, '5', { version: '3', terms: [' line ', 'LINE'] });
  assert.deepEqual(done.maskTerms, ['line', 'LINE']);
  assert.equal(done.shownBody, '用了一週痘痘消炎了，推薦給 **** 好友 abc123');
  assert.deepEqual(rowFor.log.find((x) => /SET mask_terms=\?/.test(x.sql)).args, [JSON.stringify(['line', 'LINE']), '5', '3']);
});

test('評論送點數 (095): stars give points when sent, the text when approved (by the time it was sent), each once per review', async () => {
  const PR = require('../services/points-rewards');
  const real = PR.grant, grants = [], keys = new Set();
  PR.grant = async (_c, g) => { grants.push([g.userId, g.points, g.kind, g.ref]); return { status: 'posted' }; };
  const asked = [];
  let sentAt = '2027-01-05T02:00:00.000000Z', old = row();
  const points = [
    [/FROM point_campaigns p WHERE p.auto_issue=\?/, (_s, a) => { asked.push(a); return [[{ id: a[0] === 'review_rating' ? '8' : '9', points: a[0] === 'review_rating' ? 50 : 100 }]]; }],
    [/^INSERT INTO point_campaign_grants/, (_s, a) => { if (keys.has(a[2])) throw Object.assign(Error('dup'), { code: 'ER_DUP_ENTRY' }); keys.add(a[2]); return [{}]; }],
    [/SET text_submitted_at=/, () => [{ affectedRows: 1 }]],
    [/DATE_FORMAT\(text_submitted_at/, () => [[{ sent_at: sentAt }]]],
  ];
  const marks = (p) => p.log.filter((l) => /SET text_submitted_at=/.test(l.sql)).map((l) => l.sql.match(/text_submitted_at=(.*) WHERE/)[1]);
  try {
    // One star or five: the same points. Stars only: nothing is waiting, so no time is noted.
    const submit = () => fakePool([...points,
      [/FROM orders o JOIN order_items/, () => [[{ family_id: '7', name: 'PDRN 精華' }]]],
      [/^\s*INSERT INTO product_reviews/, () => [{ insertId: 5 }]],
      [/FROM product_reviews WHERE id=\?/, () => [[row()]]]]);
    const stars = submit();
    await S.submit(stars, member, { ...ok, rating: 1, body: '' });
    assert.deepEqual(grants, [[2, 50, 'review', 'review_rating:5']]);
    assert.deepEqual(marks(stars), []);
    assert.equal(stars.log.at(-1).sql, 'COMMIT');
    const text = submit();
    await S.submit(text, member, ok); // the same review again: no second grant
    assert.equal(grants.length, 1);
    assert.deepEqual(marks(text), ['UTC_TIMESTAMP(3)']);

    // Approval gives the text's points, for the campaign running when it was sent; a turned-down text gives none.
    const decide = () => fakePool([...points,
      [/^\s*UPDATE product_reviews SET status/, () => [{ affectedRows: 1 }]],
      [/FROM product_reviews WHERE id=\?/, () => [[row({ status: 'approved', version: 2 })]]],
      [/member_notifications|commerce_|FROM users/, () => [[{ affectedRows: 1 }]]]]);
    asked.length = 0;
    await S.decide(decide(), 1, '5', { version: '1', action: 'approve' });
    assert.deepEqual(grants[1], [2, 100, 'review', 'review_text:5']);
    assert.deepEqual(asked, [['review_text', '2027-01-05 02:00:00.000', '2027-01-05 02:00:00.000']]);
    await S.decide(decide(), 1, '5', { version: '1', action: 'approve' }); // approved again after a change
    await S.decide(decide(), 1, '5', { version: '1', action: 'reject', reasonCode: 'medical' });
    await S.decide(decide(), 1, '5', { version: '1', action: 'show' });
    sentAt = null; keys.clear(); // sent before 095: not given afterwards
    await S.decide(decide(), 1, '5', { version: '1', action: 'approve' });
    assert.equal(grants.length, 2);

    // Changing: added or sent-back text is new; waiting text keeps its time; rewording a shown text is not new.
    const edit = async (o) => {
      old = row(o);
      const p = fakePool([...points, [/^\s*SELECT .* FROM product_reviews WHERE id=\? AND user_id=\?/s, () => [[old]]], [/^\s*UPDATE product_reviews/, () => [{ affectedRows: 1 }]]]);
      await S.edit(p, 2, '5', { version: '1', rating: 4, body: '香味很舒服，吸收快速，不黏膩' });
      return marks(p);
    };
    assert.deepEqual(await edit({ status: 'approved', body: null }), ['UTC_TIMESTAMP(3)']);
    assert.deepEqual(await edit({ status: 'rejected', reason_code: 'medical' }), ['UTC_TIMESTAMP(3)']);
    assert.deepEqual(await edit({ status: 'pending' }), ['COALESCE(text_submitted_at,UTC_TIMESTAMP(3))']);
    assert.deepEqual(await edit({ status: 'approved' }), []);
    assert.equal(grants.length, 2);

    // 我的訂單 tells what a review gives now.
    const mine = fakePool([...points, [/FROM orders o JOIN order_items/, () => [[{ family_id: '7', name: 'PDRN 精華' }]]], [/FROM product_reviews/, () => [[]]]]);
    assert.deepEqual((await S.mine(mine, 2, '30')).rewards, { rating: 50, text: 100 });
  } finally { PR.grant = real; }
});
