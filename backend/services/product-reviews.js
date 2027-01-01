'use strict';
// 商品評論 (schema 062). Members review general products they bought (order shipped, not cancelled), one review per
// product per order: stars, and optionally a written 使用心得. Stars count toward the product's score as soon as they
// are sent, whatever happens to the text; only the text is checked in 後台 before it is shown, and it is turned down
// only for one of the published reasons (評論刊登規範). The result reaches the member as an in-app notice (no LINE push:
// review kinds are not in COMMERCE_LINE_KINDS). Treatments and the points mall are not reviewed.
const N = require('./commerce-notifications');
const Campaigns = require('./point-campaigns');

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const invalid = (message) => fail(400, 'REVIEW_INVALID', message);
const ID = /^[1-9]\d{0,18}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const chars = (s) => Array.from(s).length;
const PAGE = 10;
/** 評論照片 (schema 074): at most this many pictures under one written review. */
const MAX_PHOTOS = 3;
const photosMissing = (e) => e && e.code === 'ER_NO_SUCH_TABLE' && /product_review_photos/.test(e.message || '');
/** The only reasons a written review is sent back or hidden (評論刊登規範); the member sees the label. */
const REASONS = Object.freeze({
  medical: '含醫療效能或療效用語',
  personal_data: '含個人資料',
  advertising: '含廣告、推銷或外部連結',
  abusive: '含不當言論',
  off_topic: '與商品或使用經驗無關',
});

function id(value, label = '評論') {
  const s = String(value ?? '');
  if (!ID.test(s)) invalid(`${label}編號不正確`);
  return s;
}
function version(value) {
  const s = String(value ?? '');
  if (!ID.test(s)) invalid('版本不正確，請重新整理後再試');
  return s;
}
/** Member input: 1-5 stars; 使用心得 empty (stars only) or 10-500 characters; a nickname (1-20) or empty for 匿名. */
function input(body = {}) {
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) invalid('請選擇 1 到 5 顆星');
  const rawBody = body.body == null ? '' : body.body;
  if (typeof rawBody !== 'string') invalid('使用心得格式不正確');
  const text = rawBody.replace(/\r\n?/g, '\n').trim();
  if (text && chars(text) < 10) invalid('使用心得至少 10 個字，或留空只給評分');
  if (chars(text) > 500) invalid('使用心得最多 500 個字');
  if (CONTROL.test(text)) invalid('使用心得含有無法顯示的字元');
  const raw = body.displayName == null ? '' : body.displayName;
  if (typeof raw !== 'string') invalid('暱稱格式不正確');
  const name = raw.trim();
  if (chars(name) > 20) invalid('暱稱最多 20 個字');
  if (/[\n\r]/.test(name) || CONTROL.test(name)) invalid('暱稱含有無法顯示的字元');
  return { rating, body: text || null, displayName: name || null };
}
function text(value, label, max, required = true) {
  if (value == null || (typeof value === 'string' && !value.trim())) { if (required) invalid(`請填寫${label}`); return null; }
  if (typeof value !== 'string') invalid(`${label}格式不正確`);
  const s = value.replace(/\r\n?/g, '\n').trim();
  if (chars(s) > max) invalid(`${label}最多 ${max} 個字`);
  if (CONTROL.test(s)) invalid(`${label}含有無法顯示的字元`);
  return s;
}
// Times are stored in UTC; they leave SQL as ISO text so the server's own time zone never shifts them.
const utc = (col, as = col) => `DATE_FORMAT(${col},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${as}`;
const iso = (v) => (v == null ? null : String(v).replace(/(\.\d{3})\d{3}Z$/, '$1Z'));
const COLS = `id,family_id,order_id,user_id,rating,body,display_name,status,reason_code,reason_note,reply,version,${utc('created_at')},${utc('reviewed_at')},${utc('replied_at')}`;
// 評論敏感字遮蔽 (schema 081): words of the 敏感字詞清單 and the words 後台 picked out of a review show as * on the
// storefront, one per character; the member's own text is kept. Before 081 nothing is masked.
const MAX_TERMS = 500, MAX_REVIEW_TERMS = 20, TERM_CHARS = 30;
const maskMissing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
/** The text with every occurrence of the terms (letters compared without case) turned into one * per character. */
function maskText(value, terms) {
  if (!value || !terms.length) return value;
  const cps = Array.from(value), low = cps.map((c) => c.toLowerCase()), hide = new Array(cps.length).fill(false);
  for (const term of terms) {
    const t = Array.from(String(term).toLowerCase());
    if (!t.length) continue;
    for (let i = 0; i + t.length <= low.length; i++) {
      let k = 0;
      while (k < t.length && low[i + k] === t[k]) k++;
      if (k === t.length) for (k = 0; k < t.length; k++) hide[i + k] = true;
    }
  }
  return cps.map((c, i) => (hide[i] && !/\s/.test(c) ? '*' : c)).join('');
}
/** 敏感字詞清單 (oldest first); empty before 081. */
async function listTerms(pool) {
  try {
    const [rows] = await pool.query('SELECT id, term FROM review_masked_terms ORDER BY id');
    return rows.map((r) => ({ id: String(r.id), term: r.term }));
  } catch (e) { if (maskMissing(e)) return []; throw e; }
}
/** The extra words 後台 picked for each review (review id → [terms]); none before 081. */
async function reviewTerms(pool, ids) {
  const out = new Map();
  if (!ids.length) return out;
  try {
    const [rows] = await pool.query(`SELECT id, mask_terms FROM product_reviews WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    for (const r of rows) {
      let list = r.mask_terms;
      if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
      out.set(String(r.id), Array.isArray(list) ? list.filter((t) => typeof t === 'string') : []);
    }
  } catch (e) { if (!maskMissing(e)) throw e; }
  return out;
}
/** A function giving the storefront text of a review: the list's words and the review's own picked words masked. */
async function masker(pool, ids) {
  if (!ids.length) return (_rid, body) => body;
  const [list, own] = await Promise.all([listTerms(pool), reviewTerms(pool, ids)]);
  const shared = list.map((t) => t.term);
  return (rid, body) => maskText(body, [...shared, ...(own.get(String(rid)) || [])]);
}
function term(value) {
  if (typeof value !== 'string') invalid('字詞格式不正確');
  const s = value.trim();
  if (!s || chars(s) > TERM_CHARS) invalid(`字詞須為 1 到 ${TERM_CHARS} 個字`);
  if (/[\n\r]/.test(s) || CONTROL.test(s)) invalid('字詞含有無法顯示的字元');
  return s;
}
async function addTerm(pool, body = {}) {
  const value = term(body.term);
  try {
    const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM review_masked_terms');
    if (Number(n.n) >= MAX_TERMS) invalid(`敏感字詞最多 ${MAX_TERMS} 個`);
    await pool.query('INSERT INTO review_masked_terms(term, created_at) VALUES(?, UTC_TIMESTAMP(3))', [value]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') fail(409, 'REVIEW_TERM_EXISTS', '這個字詞已在清單中');
    if (maskMissing(e)) fail(503, 'REVIEW_MASKING_UNAVAILABLE', '資料庫尚未套用 081（評論敏感字遮蔽）');
    throw e;
  }
  return { items: await listTerms(pool) };
}
async function removeTerm(pool, termId) {
  const tid = id(termId, '字詞');
  try { await pool.query('DELETE FROM review_masked_terms WHERE id=?', [tid]); }
  catch (e) { if (maskMissing(e)) fail(503, 'REVIEW_MASKING_UNAVAILABLE', '資料庫尚未套用 081（評論敏感字遮蔽）'); throw e; }
  return { items: await listTerms(pool) };
}
/** 後台 picks the words of one written review to mask (replacing the earlier pick); each must appear in the text. */
async function setMask(pool, reviewId, body = {}) {
  const rid = id(reviewId), ver = version(body.version);
  if (!Array.isArray(body.terms) || body.terms.length > MAX_REVIEW_TERMS) invalid(`每則評論最多遮蔽 ${MAX_REVIEW_TERMS} 個字詞`);
  const [[old]] = await pool.query('SELECT id, body, version FROM product_reviews WHERE id=?', [rid]);
  if (!old || !old.body) fail(404, 'REVIEW_NOT_FOUND', '找不到這則評論');
  const low = old.body.toLowerCase();
  const terms = [...new Set(body.terms.map(term))];
  if (terms.some((t) => !low.includes(t.toLowerCase()))) invalid('要遮蔽的字詞不在這則評論中');
  let r;
  try {
    [r] = await pool.query('UPDATE product_reviews SET mask_terms=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?',
      [terms.length ? JSON.stringify(terms) : null, rid, ver]);
  } catch (e) { if (maskMissing(e)) fail(503, 'REVIEW_MASKING_UNAVAILABLE', '資料庫尚未套用 081（評論敏感字遮蔽）'); throw e; }
  if (!r.affectedRows) fail(409, 'REVIEW_VERSION', '評論已有變更，請重新整理後再試');
  const shown = maskText(old.body, [...(await listTerms(pool)).map((t) => t.term), ...terms]);
  return { id: rid, maskTerms: terms, shownBody: shown, version: String(Number(ver) + 1) };
}
// 評論送點數 (schema 095, 點數活動): the stars give points when sent, whatever their number; the text or pictures give
// more when approved. Each once per review. Nothing is given before 095 or while no campaign of that kind runs.
/** Notes when the text or picture to check was sent (sql: a fixed expression); does nothing before 095. */
async function markTextSent(c, rid, sql = 'UTC_TIMESTAMP(3)') {
  try { await c.query(`UPDATE product_reviews SET text_submitted_at=${sql} WHERE id=?`, [rid]); }
  catch (e) { if (e.code !== 'ER_BAD_FIELD_ERROR') throw e; }
}
/** When the approved text was sent, or null (before 095, or sent before it). */
async function textSentAt(c, rid) {
  try {
    const [[r]] = await c.query(`SELECT ${utc('text_submitted_at', 'sent_at')} FROM product_reviews WHERE id=?`, [rid]);
    return r && r.sent_at ? new Date(iso(r.sent_at)) : null;
  } catch (e) { if (e.code === 'ER_BAD_FIELD_ERROR') return null; throw e; }
}
/** Gives the points of the `kind` campaign that ran when the member sent it (`sentAt`), in the caller's transaction. */
async function reward(c, kind, rid, userId, sentAt = new Date()) {
  const campaign = await Campaigns.autoCampaign(c, kind, sentAt);
  return campaign ? Campaigns.give(c, { campaign, userId, source: kind, key: `${kind}:${rid}` }) : false;
}
/** What a review sent now gives: { rating, text } points, null where no campaign runs. */
async function rewardsNow(pool) {
  const [rating, body] = [await Campaigns.autoCampaign(pool, 'review_rating'), await Campaigns.autoCampaign(pool, 'review_text')];
  return { rating: rating ? Number(rating.points) : null, text: body ? Number(body.points) : null };
}
const reasonText = (r) => (r.reason_code ? REASONS[r.reason_code] + (r.reason_note ? `：${r.reason_note}` : '') : null);

// The general products of one of the member's own orders that may be reviewed.
const ELIGIBLE = `SELECT CAST(oi.family_id_snapshot AS CHAR) AS family_id, MIN(oi.product_name_snapshot) AS name
 FROM orders o JOIN order_items oi ON oi.order_id=o.id JOIN product_families f ON f.id=oi.family_id_snapshot
 WHERE o.id=? AND o.user_id=? AND o.shipped_at IS NOT NULL AND o.order_status<>'已取消' AND o.payment_method<>'points'
 AND f.product_kind='fixed_physical'`;

/** Picture ids of each review (oldest first); before 074 there are none. */
async function photosOf(pool, ids) {
  const out = new Map();
  if (!ids.length) return out;
  try {
    const [rows] = await pool.query(
      `SELECT id, review_id FROM product_review_photos WHERE review_id IN (${ids.map(() => '?').join(',')}) ORDER BY review_id, id`, ids);
    for (const r of rows) {
      const k = String(r.review_id);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(String(r.id));
    }
  } catch (e) { if (!photosMissing(e)) throw e; }
  return out;
}
function memberView(r, photos = [], shown = r.body) {
  return {
    photos, ...(shown !== r.body ? { shownBody: shown } : {}),
    id: String(r.id), rating: Number(r.rating), body: r.body, displayName: r.display_name, status: r.status,
    reason: reasonText(r), reply: r.reply, createdAt: iso(r.created_at), version: String(r.version),
  };
}
// Stars only: nothing to check, shown at once. Text: waits for checking.
const statusFor = (v) => (v.body ? 'pending' : 'approved');

/** 我的訂單: the products of an order the member may review, each with the review already written (if any). */
async function mine(pool, userId, orderId) {
  const o = id(orderId, '訂單');
  const [items] = await pool.query(ELIGIBLE + ' GROUP BY oi.family_id_snapshot ORDER BY MIN(oi.id)', [o, userId]);
  if (!items.length) return { items: [] };
  const [rows] = await pool.query(`SELECT ${COLS} FROM product_reviews WHERE order_id=? AND user_id=?`, [o, userId]);
  const by = new Map(rows.map((r) => [String(r.family_id), r]));
  const photos = await photosOf(pool, rows.map((r) => String(r.id)));
  const mask = await masker(pool, rows.map((r) => String(r.id)));
  const view = (r) => memberView(r, photos.get(String(r.id)) || [], mask(r.id, r.body));
  return { items: items.map((x) => ({ familyId: x.family_id, name: x.name, review: by.has(x.family_id) ? view(by.get(x.family_id)) : null })), rewards: await rewardsNow(pool) };
}

async function submit(pool, user, body = {}) {
  if (user.role === 'admin') fail(403, 'REVIEW_NOT_ALLOWED', '管理員帳號不能評論商品');
  const orderId = id(body.orderId, '訂單'), familyId = id(body.familyId, '商品'), v = input(body);
  const [[ok]] = await pool.query(ELIGIBLE + ' AND oi.family_id_snapshot=? GROUP BY oi.family_id_snapshot', [orderId, user.id, familyId]);
  if (!ok) fail(403, 'REVIEW_NOT_ALLOWED', '訂單出貨後才能評論，且只能評論這筆訂單買過的商品');
  const status = statusFor(v);
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [r] = await c.query(
      `INSERT INTO product_reviews(family_id,order_id,user_id,rating,body,display_name,status,reviewed_at,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,${status === 'approved' ? 'UTC_TIMESTAMP(3)' : 'NULL'},UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,
      [familyId, orderId, user.id, v.rating, v.body, v.displayName, status]);
    if (v.body) await markTextSent(c, r.insertId);
    await reward(c, 'review_rating', r.insertId, user.id);
    const [[row]] = await c.query(`SELECT ${COLS} FROM product_reviews WHERE id=?`, [r.insertId]);
    await c.commit();
    return { review: memberView(row) };
  } catch (e) {
    await c.rollback().catch(() => {});
    if (e.code === 'ER_DUP_ENTRY') fail(409, 'REVIEW_EXISTS', '這筆訂單的這項商品已經寫過評論');
    throw e;
  } finally { c.release(); }
}

/**
 * The member may change a review at any time. New stars count at once. Text that is unchanged keeps its status (so a
 * new score does not take an approved text off the page); changed text is checked again; no text is shown at once.
 */
async function edit(pool, userId, reviewId, body = {}) {
  const rid = id(reviewId), ver = version(body.version), v = input(body);
  const [[old]] = await pool.query(`SELECT ${COLS} FROM product_reviews WHERE id=? AND user_id=?`, [rid, userId]);
  if (!old) fail(404, 'REVIEW_NOT_FOUND', '找不到這則評論');
  const photos = (await photosOf(pool, [rid])).get(rid) || [];
  if (!v.body && photos.length) invalid('有照片的評論需保留使用心得，或先移除照片');
  const sameText = (old.body ?? null) === v.body;
  let set;
  if (sameText) set = { status: old.status, reviewed: 'reviewed_at', reasonCode: old.reason_code, reasonNote: old.reason_note };
  else set = { status: statusFor(v), reviewed: statusFor(v) === 'approved' ? 'UTC_TIMESTAMP(3)' : 'reviewed_at', reasonCode: null, reasonNote: null };
  const [r] = await pool.query(
    `UPDATE product_reviews SET rating=?,body=?,display_name=?,status=?,reason_code=?,reason_note=?,reviewed_at=${set.reviewed},
     version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND user_id=? AND version=?`,
    [v.rating, v.body, v.displayName, set.status, set.reasonCode, set.reasonNote, rid, userId, ver]);
  if (!r.affectedRows) fail(409, 'REVIEW_VERSION', '評論已有變更，請重新整理後再試');
  // New text: the words 後台 picked from the old text no longer apply.
  if (!sameText) await pool.query('UPDATE product_reviews SET mask_terms=NULL WHERE id=?', [rid]).catch((e) => { if (!maskMissing(e)) throw e; });
  // New or sent-back text counts as sent now; text still waiting keeps its first time; rewording a shown text is not new.
  if (!sameText && v.body) {
    if (old.body == null || old.status === 'rejected') await markTextSent(pool, rid);
    else if (old.status === 'pending') await markTextSent(pool, rid, 'COALESCE(text_submitted_at,UTC_TIMESTAMP(3))');
  }
  const [[row]] = await pool.query(`SELECT ${COLS} FROM product_reviews WHERE id=? AND user_id=?`, [rid, userId]);
  return { review: memberView(row, photos, (await masker(pool, [rid]))(rid, row.body)) };
}

/**
 * 評論照片: a member adds a picture (already saved by the uploader as storedPath) to a written review of their own.
 * The picture has not been checked yet, so the review goes back to 待審核 (its stars still count).
 */
async function addPhoto(pool, userId, reviewId, body = {}, storedPath) {
  const rid = id(reviewId), ver = version(body.version);
  if (!storedPath) invalid('請選擇照片');
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [[old]] = await c.query(`SELECT ${COLS} FROM product_reviews WHERE id=? AND user_id=? FOR UPDATE`, [rid, userId]);
    if (!old) fail(404, 'REVIEW_NOT_FOUND', '找不到這則評論');
    if (String(old.version) !== ver) fail(409, 'REVIEW_VERSION', '評論已有變更，請重新整理後再試');
    if (!old.body) invalid('請先寫下使用心得，再加入照片');
    const [[n]] = await c.query('SELECT COUNT(*) AS n FROM product_review_photos WHERE review_id=?', [rid]);
    if (Number(n.n) >= MAX_PHOTOS) invalid(`每則評論最多 ${MAX_PHOTOS} 張照片`);
    await c.query('INSERT INTO product_review_photos(review_id,stored_path,created_at) VALUES(?,?,UTC_TIMESTAMP(3))', [rid, storedPath]);
    await c.query(
      `UPDATE product_reviews SET status='pending',reason_code=NULL,reason_note=NULL,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [rid]);
    await markTextSent(c, rid, old.status === 'pending' ? 'COALESCE(text_submitted_at,UTC_TIMESTAMP(3))' : 'UTC_TIMESTAMP(3)');
    const [[row]] = await c.query(`SELECT ${COLS} FROM product_reviews WHERE id=?`, [rid]);
    const photos = (await photosOf(c, [rid])).get(rid) || [];
    await c.commit();
    return { review: memberView(row, photos) };
  } catch (e) {
    await c.rollback().catch(() => {});
    if (photosMissing(e)) fail(503, 'REVIEW_PHOTOS_UNAVAILABLE', '資料庫尚未套用 074（評論照片）');
    throw e;
  } finally { c.release(); }
}

/** The member takes a picture off their review; the rest of the review keeps its status. Returns the file to delete. */
async function removePhoto(pool, userId, reviewId, photoId, body = {}) {
  const rid = id(reviewId), pid = id(photoId, '照片'), ver = version(body.version);
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [[old]] = await c.query('SELECT id,version FROM product_reviews WHERE id=? AND user_id=? FOR UPDATE', [rid, userId]);
    if (!old) fail(404, 'REVIEW_NOT_FOUND', '找不到這則評論');
    if (String(old.version) !== ver) fail(409, 'REVIEW_VERSION', '評論已有變更，請重新整理後再試');
    const [[photo]] = await c.query('SELECT stored_path FROM product_review_photos WHERE id=? AND review_id=?', [pid, rid]);
    if (!photo) fail(404, 'REVIEW_PHOTO_NOT_FOUND', '找不到這張照片');
    await c.query('DELETE FROM product_review_photos WHERE id=?', [pid]);
    await c.query('UPDATE product_reviews SET version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?', [rid]);
    const [[row]] = await c.query(`SELECT ${COLS} FROM product_reviews WHERE id=?`, [rid]);
    const photos = (await photosOf(c, [rid])).get(rid) || [];
    await c.commit();
    return { review: memberView(row, photos), oldImages: [photo.stored_path] };
  } catch (e) {
    await c.rollback().catch(() => {});
    if (photosMissing(e)) fail(503, 'REVIEW_PHOTOS_UNAVAILABLE', '資料庫尚未套用 074（評論照片）');
    throw e;
  } finally { c.release(); }
}

/**
 * The stored file of a picture, for whoever may see it: anyone once the review is approved, its writer, or 後台.
 * Returns { path, approved } or null.
 */
async function photoFile(pool, photoId, { userId = null, admin = false } = {}) {
  const pid = id(photoId, '照片');
  try {
    const [[r]] = await pool.query(
      `SELECT p.stored_path, r.status, r.user_id FROM product_review_photos p JOIN product_reviews r ON r.id=p.review_id WHERE p.id=?`, [pid]);
    if (!r) return null;
    const approved = r.status === 'approved';
    if (approved || admin || (userId != null && Number(r.user_id) === Number(userId))) return { path: r.stored_path, approved };
    return null;
  } catch (e) { if (photosMissing(e)) return null; throw e; }
}

const SORTS = { new: 'created_at DESC, id DESC', high: 'rating DESC, created_at DESC, id DESC', low: 'rating ASC, created_at DESC, id DESC' };
/**
 * 商品頁: the score counts every review's stars, whatever the status of its text; the list shows approved texts only.
 */
async function publicList(pool, familyId, { sort = 'new', page = 1 } = {}) {
  const fid = id(familyId, '商品');
  const order = SORTS[sort] || SORTS.new;
  const p = Math.min(Math.max(Number.parseInt(page, 10) || 1, 1), 1000);
  const [dist] = await pool.query(
    `SELECT rating, COUNT(*) AS n, SUM(status='approved' AND body IS NOT NULL) AS texts FROM product_reviews WHERE family_id=? GROUP BY rating`, [fid]);
  const stars = [0, 0, 0, 0, 0];
  let texts = 0;
  for (const d of dist) { stars[Number(d.rating) - 1] = Number(d.n); texts += Number(d.texts || 0); }
  const count = stars.reduce((a, b) => a + b, 0);
  const average = count ? Math.round((stars.reduce((a, n, i) => a + n * (i + 1), 0) / count) * 10) / 10 : null;
  const [rows] = texts ? await pool.query(
    `SELECT id,rating,body,display_name,reply,${utc('replied_at')},${utc('created_at')} FROM product_reviews
     WHERE family_id=? AND status='approved' AND body IS NOT NULL ORDER BY ${order} LIMIT ? OFFSET ?`, [fid, PAGE, (p - 1) * PAGE]) : [[]];
  const photos = await photosOf(pool, rows.map((r) => String(r.id)));
  const mask = await masker(pool, rows.map((r) => String(r.id)));
  return {
    summary: { count, average, stars, texts },
    page: p, pages: Math.max(1, Math.ceil(texts / PAGE)),
    items: rows.map((r) => ({ id: String(r.id), rating: Number(r.rating), body: mask(r.id, r.body), name: r.display_name || '匿名', verified: true,
      createdAt: iso(r.created_at), reply: r.reply, repliedAt: iso(r.replied_at), photos: photos.get(String(r.id)) || [] })),
  };
}

/** 商品卡片: average and count of every review's stars for up to 60 products (products without reviews are left out). */
async function summaries(pool, ids) {
  const list = [...new Set(String(ids || '').split(',').filter((x) => ID.test(x)))].slice(0, 60);
  if (!list.length) return { items: [] };
  const [rows] = await pool.query(
    `SELECT CAST(family_id AS CHAR) AS family_id, COUNT(*) AS n, AVG(rating) AS avg FROM product_reviews
     WHERE family_id IN (${list.map(() => '?').join(',')}) GROUP BY family_id`, list);
  return { items: rows.map((r) => ({ familyId: r.family_id, count: Number(r.n), average: Math.round(Number(r.avg) * 10) / 10 })) };
}

const STATUSES = ['pending', 'approved', 'rejected', 'hidden'];
/** 後台 › 商品評論: written reviews only (stars alone need no checking), one status at a time, with each status' count. */
async function adminList(pool, { status = 'pending', page = 1 } = {}) {
  if (!STATUSES.includes(status)) invalid('狀態不正確');
  const p = Math.min(Math.max(Number.parseInt(page, 10) || 1, 1), 1000), size = 20;
  const [counts] = await pool.query('SELECT status, COUNT(*) AS n FROM product_reviews WHERE body IS NOT NULL GROUP BY status');
  const [rows] = await pool.query(
    `SELECT r.id,r.family_id,r.order_id,r.rating,r.body,r.display_name,r.status,r.reason_code,r.reason_note,r.reply,r.version,
     ${utc('r.created_at', 'created_at')},${utc('r.reviewed_at', 'reviewed_at')}, f.name AS product_name, f.slug
     FROM product_reviews r JOIN product_families f ON f.id=r.family_id
     WHERE r.status=? AND r.body IS NOT NULL ORDER BY r.created_at ${status === 'pending' ? 'ASC' : 'DESC'}, r.id LIMIT ? OFFSET ?`,
    [status, size, (p - 1) * size]);
  const total = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const c of counts) total[c.status] = Number(c.n);
  const photos = await photosOf(pool, rows.map((r) => String(r.id)));
  const own = await reviewTerms(pool, rows.map((r) => String(r.id))), mask = await masker(pool, rows.map((r) => String(r.id)));
  return {
    counts: total, page: p, pages: Math.max(1, Math.ceil(total[status] / size)),
    items: rows.map((r) => ({
      id: String(r.id), familyId: String(r.family_id), productName: r.product_name, slug: r.slug, orderId: String(r.order_id),
      rating: Number(r.rating), body: r.body, displayName: r.display_name, status: r.status, reasonCode: r.reason_code,
      reasonNote: r.reason_note, reply: r.reply, createdAt: iso(r.created_at), reviewedAt: iso(r.reviewed_at), version: String(r.version),
      photos: photos.get(String(r.id)) || [], maskTerms: own.get(String(r.id)) || [], shownBody: mask(r.id, r.body),
    })),
  };
}

// What each action may change: from which status, to which status. Reject and hide need one of the published reasons.
const MOVES = { approve: [['pending'], 'approved'], reject: [['pending'], 'rejected'], hide: [['approved'], 'hidden'], show: [['hidden'], 'approved'] };
async function decide(pool, adminId, reviewId, body = {}) {
  const rid = id(reviewId), ver = version(body.version), move = MOVES[body.action];
  if (!move) invalid('操作不正確');
  const needsReason = body.action === 'reject' || body.action === 'hide';
  if (needsReason && !Object.hasOwn(REASONS, body.reasonCode)) invalid('請選擇評論刊登規範中的理由');
  const code = needsReason ? body.reasonCode : null;
  const note = needsReason ? text(body.reasonNote, '補充說明', 200, false) : null;
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [r] = await c.query(
      `UPDATE product_reviews SET status=?,reason_code=?,reason_note=?,reviewed_at=UTC_TIMESTAMP(3),reviewed_by=?,version=version+1,updated_at=UTC_TIMESTAMP(3)
       WHERE id=? AND version=? AND body IS NOT NULL AND status IN (${move[0].map(() => '?').join(',')})`,
      [move[1], code, note, adminId, rid, ver, ...move[0]]);
    const [[row]] = await c.query(`SELECT ${COLS} FROM product_reviews WHERE id=?`, [rid]);
    if (!row) fail(404, 'REVIEW_NOT_FOUND', '找不到這則評論');
    if (!r.affectedRows) fail(409, 'REVIEW_VERSION', '評論已有變更，請重新整理後再試');
    const kind = { approve: 'review_approved', reject: 'review_rejected', hide: 'review_hidden' }[body.action];
    if (kind) await N.enqueue(c, { userId: row.user_id, kind, eventKey: `review:${rid}:${body.action}:${row.version}`, details: { orderId: String(row.order_id) } });
    if (body.action === 'approve') {
      const sentAt = await textSentAt(c, rid);
      if (sentAt) await reward(c, 'review_text', rid, row.user_id, sentAt);
    }
    await c.commit();
    return { id: rid, status: row.status, version: String(row.version) };
  } catch (e) {
    await c.rollback().catch(() => {});
    throw e;
  } finally { c.release(); }
}

/** The company's answer under a review whose text is shown (or hidden); an empty text removes it. */
async function reply(pool, reviewId, body = {}) {
  const rid = id(reviewId), ver = version(body.version);
  const value = text(body.reply, '回覆', 500, false);
  const [r] = await pool.query(
    `UPDATE product_reviews SET reply=?,replied_at=IF(? IS NULL,NULL,UTC_TIMESTAMP(3)),version=version+1,updated_at=UTC_TIMESTAMP(3)
     WHERE id=? AND version=? AND body IS NOT NULL AND status IN ('approved','hidden')`, [value, value, rid, ver]);
  const [[row]] = await pool.query('SELECT id,status,body,reply,version FROM product_reviews WHERE id=?', [rid]);
  if (!row) fail(404, 'REVIEW_NOT_FOUND', '找不到這則評論');
  const open = (row.status === 'approved' || row.status === 'hidden') && row.body != null;
  if (!r.affectedRows) fail(409, open ? 'REVIEW_VERSION' : 'REVIEW_NOT_APPROVED', open ? '評論已有變更，請重新整理後再試' : '審核通過的心得才能回覆');
  return { id: rid, reply: row.reply, version: String(row.version) };
}

module.exports = { REASONS, MAX_PHOTOS, maskText, listTerms, addTerm, removeTerm, setMask, input, addPhoto, removePhoto, photoFile, mine, submit, edit, publicList, summaries, adminList, decide, reply };
