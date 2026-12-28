'use strict';
// 優惠券 (schema 063). 優惠代碼 the buyer types, and 會員優惠券 given to one member (birthday / first order automatically,
// or by hand in 後台). One coupon per order, after 行銷活動, on general (shipped) goods only. The quote checks the coupon
// and prices it; the order checks it again under a lock (limits cannot be overrun by two orders at once) and records
// it. An order cancelled before payment releases it; after payment it stays used.
const crypto = require('node:crypto');
const V = require('./sku-validation');
const T = require('./campaign-tags');

const CODE = /^[A-Z0-9]{4,20}$/;
const ID = /^[1-9]\d{0,18}$/;
const DAY = 86400000;
const KINDS = ['code', 'member'];
// referral_*: 推薦好友 (075); tier_*: 升級禮, given when a member reaches 藍鑽 / 紅鑽 (會員等級 084).
// first_treatment (087) = 療程首次體驗券: like 首購券, given to members who never bought a treatment, for their first 單堂.
const AUTO = ['none', 'birthday', 'first_order', 'first_treatment', 'referral_welcome', 'referral_reward', 'tier_blue', 'tier_red'];
// 優惠代碼 使用對象: everyone, members, 藍鑽以上 (blue) or 紅鑽 (red) (084).
const AUDIENCES = ['all', 'members', 'blue', 'red'];
const TIER_LABEL = { blue: '藍鑽以上會員', red: '紅鑽會員' };
const TYPES = ['amount', 'percent', 'free_shipping'];
// 適用對象 (087): goods = 商品 (as before); treatment = 療程（單堂與包堂）; all = 商品與療程.
const SCOPES = ['goods', 'treatment', 'all'];
const SCOPE_LABEL = { goods: '商品', treatment: '療程', all: '商品與療程' };
/** Which coupons an order may use: a goods order (商品), a treatment 單堂, or a treatment 包堂. */
const FITS = { goods: ['goods', 'all'], treatment: ['treatment', 'all'], treatment_plan: ['treatment', 'all'] };
/** 不限時間 (087): a coupon with no end is stored with this end (the column stays NOT NULL). */
const OPEN_END = '9999-12-31T23:59:59.000Z';
const openEnded = (v) => v != null && String(v) >= '9999-01-01';
const CONTROL = /[\u0000-\u001f\u007f]/;
const PAGE = 20;

const missing = (e) => e && e.code === 'ER_NO_SUCH_TABLE';
const utc = (col, as = col.split('.').pop()) => `DATE_FORMAT(${col},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${as}`;
const sqlDate = (d) => d.toISOString().slice(0, 23).replace('T', ' ');
const iso = (v) => (v == null ? null : new Date(String(v).replace(/(\.\d{3})\d*Z$/, '$1Z')).toISOString());
const reject = (message) => ({ ok: false, message });
/** Taiwan calendar date (UTC+8, no daylight saving) of an instant: year and month (1-12). */
const taipei = (d) => { const t = new Date(d.getTime() + 8 * 3600000); return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1 }; };

let scopeReady = false;
/** Whether coupons.scope exists (087); before it every coupon is for goods. */
async function hasScope(c) {
  if (scopeReady) return true;
  try { await c.query('SELECT scope FROM coupons LIMIT 0'); scopeReady = true; return true; }
  catch (e) { if (e.code === 'ER_BAD_FIELD_ERROR') return false; throw e; }
}
const scopeCol = async (c) => ((await hasScope(c)) ? 'c.scope' : "'goods' AS scope");
const COUPON_BASE = `CAST(c.id AS CHAR) AS id,c.name,c.kind,c.code,c.auto_issue,c.audience,c.discount_type,c.amount_off,c.percent_off_bps,
c.max_discount,c.min_amount,c.valid_days,c.total_limit,c.per_buyer_limit,${utc('c.starts_at')},${utc('c.ends_at')},c.is_enabled,
CAST(c.version AS CHAR) AS version`;
const cols = async (c) => `${COUPON_BASE},${await scopeCol(c)}`;

/** What the coupon gives, for every page: amount / percent / free shipping and the minimum. */
function terms(r) {
  return {
    discountType: r.discount_type,
    amountOff: r.amount_off == null ? null : Number(r.amount_off),
    percentOff: r.percent_off_bps == null ? null : Number(r.percent_off_bps) / 100,
    maxDiscount: r.max_discount == null ? null : Number(r.max_discount),
    minAmount: r.min_amount == null ? null : Number(r.min_amount),
    scope: r.scope || 'goods', scopeLabel: SCOPE_LABEL[r.scope || 'goods'],
  };
}

/** The coupon a quote asks for: { code } typed by the buyer, or { memberCouponId } from the member's own coupons. */
function request(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) V.fail('COUPON_INVALID', '優惠券資料不正確');
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === 'code') {
    const code = typeof value.code === 'string' ? value.code.trim().toUpperCase() : '';
    if (!CODE.test(code)) V.fail('COUPON_CODE_INVALID', '優惠代碼為 4～20 個英文字母或數字');
    return { code };
  }
  if (keys.length === 1 && keys[0] === 'memberCouponId' && ID.test(String(value.memberCouponId ?? '')))
    return { memberCouponId: String(value.memberCouponId) };
  return V.fail('COUPON_INVALID', '優惠券資料不正確');
}

const buyerKey = (owner, member, phone) => (member ? 'u:' + owner
  : 'p:' + crypto.createHash('sha256').update(String(phone || '').replace(/\D/g, '')).digest('hex'));

/**
 * Check the coupon for this buyer and order, and what it takes off. goodsCents: the goods after 行銷活動 (the order's
 * subtotal before the coupon); shippingCents: the shipping fee after 滿額免運. lock: the order path locks the coupon
 * (and the member coupon) so limits are counted once. Never throws for a coupon that cannot be used: it returns
 * { ok: false, message } and the quote goes on without it.
 */
async function evaluate(c, { owner, member, phone, req, goodsCents, shippingCents, now = new Date(), lock = false, scope = 'goods' }) {
  // scope: the order this is for: goods, treatment (單堂) or treatment_plan (包堂).
  if (!FITS[scope]) scope = 'goods';
  const forUpdate = lock ? ' FOR UPDATE' : '';
  let coupon, given = null;
  try {
    if (req.code) {
      [[coupon]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.code=?${forUpdate}`, [req.code]);
      if (!coupon || coupon.kind !== 'code' || !Number(coupon.is_enabled) || new Date(iso(coupon.starts_at)) > now || new Date(iso(coupon.ends_at)) <= now)
        return reject('查無此優惠代碼，或已過期');
      if (coupon.audience === 'members' && !member) return reject('此優惠代碼限會員使用，請先登入會員');
    } else {
      if (!member) return reject('請先登入會員');
      [[given]] = await c.query(`SELECT CAST(m.id AS CHAR) AS id,CAST(m.coupon_id AS CHAR) AS coupon_id,m.source,m.status,
${utc('m.valid_from')},${utc('m.valid_until')} FROM member_coupons m WHERE m.id=? AND m.user_id=?${forUpdate}`, [req.memberCouponId, owner]);
      if (!given) return reject('找不到這張優惠券');
      if (given.status !== 'available') return reject('這張優惠券已使用');
      if (new Date(iso(given.valid_from)) > now || new Date(iso(given.valid_until)) <= now) return reject('這張優惠券已過期');
      [[coupon]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.id=?${forUpdate}`, [given.coupon_id]);
      if (!coupon || !Number(coupon.is_enabled)) return reject('這張優惠券已停用');
      if (given.source === 'first_order') {
        const [[o]] = await c.query("SELECT COUNT(*) AS n FROM orders WHERE user_id=? AND order_status<>'已取消'", [owner]);
        if (Number(o.n) > 0) return reject('首購券限第一筆訂單使用');
      }
    }
  } catch (e) {
    if (missing(e)) return reject('目前無法使用優惠券');
    throw e;
  }
  // 適用對象 (087): each coupon is for 商品, 療程 or both.
  const own = coupon.scope || 'goods';
  if (!FITS[scope].includes(own)) {
    if (scope === 'goods') return reject(`此優惠券限${SCOPE_LABEL[own] || '療程'}使用`);
    return reject('此優惠券限商品使用，不適用療程');
  }
  if (scope !== 'goods' && coupon.discount_type === 'free_shipping') return reject('免運費優惠券不適用療程');
  // 療程首次體驗券 (087): like 首購券, only before the member's first treatment, and only on a 單堂.
  if (given && given.source === 'first_treatment') {
    if (scope !== 'treatment') return reject(scope === 'goods' ? '療程首次體驗券限療程使用' : '療程首次體驗券限單堂使用，包堂方案不能使用');
    const [[n]] = await c.query("SELECT COUNT(*) AS n FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id WHERE o.user_id=? AND t.kind='service' AND o.order_status<>'已取消'", [owner]);
    if (Number(n.n) > 0) return reject('療程首次體驗券限第一次購買療程使用');
  }
  if (TIER_LABEL[coupon.audience]) {
    if (!member) return reject(`此優惠代碼限${TIER_LABEL[coupon.audience]}使用，請先登入會員`);
    const Tiers = require('./member-tiers');
    if (!Tiers.reaches(await Tiers.viewerTier(c, owner), coupon.audience)) return reject(`此優惠代碼限${TIER_LABEL[coupon.audience]}使用`);
  }
  const key = buyerKey(owner, member, phone);
  if (coupon.kind === 'code' && (coupon.total_limit != null || coupon.per_buyer_limit != null)) {
    const [[n]] = await c.query("SELECT COUNT(*) AS total,COALESCE(SUM(buyer_key=?),0) AS mine FROM coupon_redemptions WHERE coupon_id=? AND status='active'", [key, coupon.id]);
    if (coupon.total_limit != null && Number(n.total) >= Number(coupon.total_limit)) return reject('此優惠代碼已兌換完畢');
    if (coupon.per_buyer_limit != null && Number(n.mine) >= Number(coupon.per_buyer_limit))
      return reject(Number(coupon.per_buyer_limit) === 1 ? '您已使用過此優惠代碼' : `此優惠代碼每人限用 ${coupon.per_buyer_limit} 次，您已用完`);
  }
  const goods = BigInt(goodsCents), shipping = BigInt(shippingCents);
  if (coupon.min_amount != null && goods < BigInt(coupon.min_amount) * 100n)
    return reject(`${scope === 'goods' ? '商品金額（行銷活動折扣後）' : '療程金額'}未達 NT$${Number(coupon.min_amount).toLocaleString('en-US')}，無法使用`);
  let discount = 0n, waived = 0n;
  const goodsDollars = goods / 100n;
  if (coupon.discount_type === 'amount') discount = BigInt(coupon.amount_off) < goodsDollars ? BigInt(coupon.amount_off) : goodsDollars;
  else if (coupon.discount_type === 'percent') {
    discount = (goodsDollars * BigInt(coupon.percent_off_bps)) / 10000n;
    if (coupon.max_discount != null && discount > BigInt(coupon.max_discount)) discount = BigInt(coupon.max_discount);
  } else {
    if (shipping <= 0n) return reject('這筆訂單已免運費，不需要使用免運券');
    waived = shipping;
  }
  if (coupon.discount_type !== 'free_shipping' && discount <= 0n) return reject('這筆訂單無法使用此優惠券');
  return {
    ok: true,
    applied: {
      couponId: coupon.id, memberCouponId: given ? given.id : null, name: coupon.name, code: coupon.code || null,
      ...terms(coupon), discountCents: discount * 100n, shippingWaivedCents: waived, buyerKey: key,
    },
  };
}

/**
 * 結帳的「可使用的優惠券」: each of the member's coupons that is still open, checked against this order (no lock, nothing
 * recorded), soonest to expire first. usable + what it takes off, or the reason it cannot be used on this order.
 */
async function options(c, { owner, phone = null, goodsCents, shippingCents, now = new Date(), scope = 'goods' }) {
  let rows;
  try {
    // 適用對象 (087): only the coupons for this kind of order are listed.
    const scoped = await hasScope(c);
    if (!FITS[scope]) scope = 'goods';
    if (!scoped && scope !== 'goods') return [];
    [rows] = await c.query(`SELECT CAST(m.id AS CHAR) AS id,c.name,c.discount_type,c.amount_off,c.percent_off_bps,c.max_discount,c.min_amount,${await scopeCol(c)},${utc('m.valid_until')}
FROM member_coupons m JOIN coupons c ON c.id=m.coupon_id WHERE m.user_id=? AND m.status='available' AND c.is_enabled=1 AND m.valid_from<=? AND m.valid_until>?${scoped ? ' AND c.scope IN (?)' : ''}
ORDER BY m.valid_until,m.id LIMIT 30`, [owner, sqlDate(now), sqlDate(now), ...(scoped ? [FITS[scope]] : [])]);
  } catch (e) { if (missing(e)) return []; throw e; }
  const M = require('./money');
  const out = [];
  for (const r of rows) {
    const x = await evaluate(c, { owner, member: true, phone, req: { memberCouponId: r.id }, goodsCents, shippingCents, now, scope });
    out.push({ memberCouponId: r.id, name: r.name, ...terms(r), validUntil: iso(r.valid_until), usable: x.ok,
      ...(x.ok ? { discount: M.formatCents(x.applied.discountCents), freeShipping: x.applied.shippingWaivedCents > 0n } : { message: x.message }) });
  }
  return out;
}

/** What the buyer and the order see of an applied coupon (money as strings; no buyer key). */
function publicApplied(a, discountCents) {
  const M = require('./money');
  return {
    couponId: a.couponId, memberCouponId: a.memberCouponId, name: a.name, code: a.code, discountType: a.discountType,
    discount: M.formatCents(discountCents), shippingWaived: M.formatCents(a.shippingWaivedCents),
  };
}

/** Keep the coupon the order used; a member coupon is used up with it. Same transaction as the order. */
async function record(c, { orderId, owner, applied, discountCents }) {
  await c.query(`INSERT INTO coupon_redemptions(coupon_id,member_coupon_id,order_id,user_id,buyer_key,code,discount,shipping_waived,status,created_at)
VALUES(?,?,?,?,?,?,?,?,'active',UTC_TIMESTAMP(3))`, [applied.couponId, applied.memberCouponId, orderId, owner, applied.buyerKey, applied.code,
    Number(BigInt(discountCents) / 100n), Number(BigInt(applied.shippingWaivedCents) / 100n)]);
  if (applied.memberCouponId) {
    const [r] = await c.query("UPDATE member_coupons SET status='used',used_order_id=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND user_id=? AND status='available'",
      [orderId, applied.memberCouponId, owner]);
    if (r.affectedRows !== 1) V.fail('COUPON_ALREADY_USED', '這張優惠券已使用，請重新確認金額', 409);
  }
}

/**
 * An order cancelled before payment gives its coupon back (a member coupon is usable again until it expires).
 * Callers check the order was unpaid. Before 063 there is nothing to release.
 */
async function release(c, orderId) {
  let rows;
  try {
    [rows] = await c.query("SELECT CAST(id AS CHAR) AS id,CAST(member_coupon_id AS CHAR) AS member_coupon_id FROM coupon_redemptions WHERE order_id=? AND status='active' FOR UPDATE", [orderId]);
  } catch (e) {
    if (missing(e)) return { released: false };
    throw e;
  }
  if (!rows.length) return { released: false };
  await c.query("UPDATE coupon_redemptions SET status='released',released_at=UTC_TIMESTAMP(3) WHERE id=? AND status='active'", [rows[0].id]);
  if (rows[0].member_coupon_id)
    await c.query("UPDATE member_coupons SET status='available',used_order_id=NULL,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND status='used' AND used_order_id=?",
      [rows[0].member_coupon_id, orderId]);
  return { released: true };
}

// ---------- giving 會員優惠券 ----------

/** The enabled automatic coupon of a kind running now (the newest if several were left on). */
async function autoCoupon(c, kind, now) {
  const at = sqlDate(now);
  const [[r]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.kind='member' AND c.auto_issue=? AND c.is_enabled=1
AND c.starts_at<=? AND c.ends_at>? ORDER BY c.id DESC LIMIT 1`, [kind, at, at]);
  return r || null;
}

async function give(c, { coupon, userId, key, source, now, issuedBy = null }) {
  const until = new Date(now.getTime() + Number(coupon.valid_days) * DAY);
  try {
    const [r] = await c.query(`INSERT INTO member_coupons(coupon_id,user_id,issue_key,source,status,valid_from,valid_until,issued_by,created_at,updated_at)
VALUES(?,?,?,?,'available',?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [coupon.id, userId, key, source, sqlDate(now), sqlDate(until), issuedBy]);
    await require('./commerce-notifications').enqueue(c, { userId, kind: 'coupon_issued', eventKey: 'coupon:' + r.insertId + ':issued', details: { name: coupon.name } });
    return true;
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return false;
    throw e;
  }
}

const MEMBERS = "u.role NOT IN ('admin','guest') AND u.status='active' AND u.is_deleted=0";

/**
 * 生日券: once a year, in the member's birthday month (Taiwan time), whatever the birthday is changed to.
 * 首購券: once, to a member with no order (cancelled ones aside). userId limits the run to one member (their 我的優惠券
 * page); the worker runs it for everyone, `limit` members per kind at a time. Returns how many coupons were given.
 */
async function issueAutomatic(c, { now = new Date(), userId = null, limit = 100 } = {}) {
  let given = 0;
  const one = userId == null ? '' : ' AND u.id=?';
  const args = userId == null ? [] : [userId];
  try {
    const birthday = await autoCoupon(c, 'birthday', now);
    if (birthday) {
      const { year, month } = taipei(now);
      const [rows] = await c.query(`SELECT u.id FROM users u WHERE ${MEMBERS} AND u.birthday IS NOT NULL AND MONTH(u.birthday)=?${one}
AND NOT EXISTS(SELECT 1 FROM member_coupons m WHERE m.issue_key=CONCAT('birthday:',?,':',u.id)) ORDER BY u.id LIMIT ?`, [month, ...args, year, limit]);
      for (const u of rows) if (await give(c, { coupon: birthday, userId: u.id, key: `birthday:${year}:${u.id}`, source: 'birthday', now })) given++;
    }
    const first = await autoCoupon(c, 'first_order', now);
    if (first) {
      const [rows] = await c.query(`SELECT u.id FROM users u WHERE ${MEMBERS}${one}
AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.order_status<>'已取消')
AND NOT EXISTS(SELECT 1 FROM member_coupons m WHERE m.issue_key=CONCAT('first_order:',u.id)) ORDER BY u.id LIMIT ?`, [...args, limit]);
      for (const u of rows) if (await give(c, { coupon: first, userId: u.id, key: `first_order:${u.id}`, source: 'first_order', now })) given++;
    }
    // 療程首次體驗券 (087): once, to a member with no treatment order (cancelled ones aside).
    const trial = await autoCoupon(c, 'first_treatment', now);
    if (trial) {
      const [rows] = await c.query(`SELECT u.id FROM users u WHERE ${MEMBERS}${one}
AND NOT EXISTS(SELECT 1 FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id WHERE o.user_id=u.id AND t.kind='service' AND o.order_status<>'已取消')
AND NOT EXISTS(SELECT 1 FROM member_coupons m WHERE m.issue_key=CONCAT('first_treatment:',u.id)) ORDER BY u.id LIMIT ?`, [...args, limit]);
      for (const u of rows) if (await give(c, { coupon: trial, userId: u.id, key: `first_treatment:${u.id}`, source: 'first_treatment', now })) given++;
    }
  } catch (e) {
    if (missing(e)) return 0;
    throw e;
  }
  return given;
}

/**
 * 到期提醒: one in-app notice per member coupon, in its last 3 days, while it is still usable. A coupon given less
 * than a day ago is skipped (its 「新的優惠券」 notice is enough). Returns how many reminders were queued.
 */
async function remindExpiring(c, { now = new Date(), limit = 100 } = {}) {
  try {
    const [rows] = await c.query(`SELECT CAST(m.id AS CHAR) AS id,m.user_id,c.name FROM member_coupons m JOIN coupons c ON c.id=m.coupon_id
JOIN users u ON u.id=m.user_id WHERE m.status='available' AND c.is_enabled=1 AND m.valid_until>? AND m.valid_until<=? AND m.valid_from<=?
AND ${MEMBERS} AND NOT EXISTS(SELECT 1 FROM commerce_notifications n WHERE n.event_key=CONCAT('coupon:',m.id,':expiring'))
ORDER BY m.valid_until,m.id LIMIT ?`, [sqlDate(now), sqlDate(new Date(now.getTime() + 3 * DAY)), sqlDate(new Date(now.getTime() - DAY)), limit]);
    const notices = require('./commerce-notifications');
    for (const r of rows) await notices.enqueue(c, { userId: r.user_id, kind: 'coupon_expiring', eventKey: `coupon:${r.id}:expiring`, details: { name: r.name } });
    return rows.length;
  } catch (e) {
    if (missing(e)) return 0;
    throw e;
  }
}

// ---------- 我的優惠券 ----------

function walletItem(r, now) {
  const expired = new Date(iso(r.valid_until)) <= now;
  const status = r.status === 'used' ? 'used' : !Number(r.is_enabled) ? 'disabled' : expired ? 'expired' : 'available';
  return {
    id: r.id, name: r.name, source: r.source, status, ...terms(r),
    validFrom: iso(r.valid_from), validUntil: iso(r.valid_until), usedOrderId: r.used_order_id || null,
  };
}

/** The member's coupons: usable ones first (soonest to expire first), then the latest used / expired ones. */
async function wallet(pool, userId, now = new Date()) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    await issueAutomatic(c, { now, userId, limit: 1 });
    await c.commit();
    const [rows] = await c.query(`SELECT CAST(m.id AS CHAR) AS id,m.source,m.status,CAST(m.used_order_id AS CHAR) AS used_order_id,${utc('m.valid_from')},
${utc('m.valid_until')},c.name,c.discount_type,c.amount_off,c.percent_off_bps,c.max_discount,c.min_amount,c.is_enabled,${await scopeCol(c)}
FROM member_coupons m JOIN coupons c ON c.id=m.coupon_id WHERE m.user_id=? ORDER BY m.id DESC LIMIT 200`, [userId]);
    const items = rows.map((r) => walletItem(r, now));
    const available = items.filter((x) => x.status === 'available').sort((a, b) => a.validUntil.localeCompare(b.validUntil));
    return { available, others: items.filter((x) => x.status !== 'available').slice(0, 30) };
  } catch (e) {
    await c.rollback().catch(() => {});
    if (missing(e)) return { available: [], others: [] };
    throw e;
  } finally { c.release(); }
}

/**
 * 新增優惠碼 (082): a member keeps an 優惠代碼 with their coupons, once per code. Only a code that is on and running;
 * a code whose limits are already used up (for everyone, or for this member) is refused here too. It stays valid until
 * the code ends; using it still counts toward the code's limits. No notice is sent (the member did it).
 */
async function claim(pool, userId, body = {}, now = new Date()) {
  const { code } = request({ code: body.code });
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [[coupon]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.code=? FOR UPDATE`, [code]);
    if (!coupon || coupon.kind !== 'code' || !Number(coupon.is_enabled) || new Date(iso(coupon.starts_at)) > now || new Date(iso(coupon.ends_at)) <= now)
      V.fail('COUPON_CODE_NOT_FOUND', '查無此優惠代碼，或已過期', 404);
    if (TIER_LABEL[coupon.audience]) {
      const Tiers = require('./member-tiers');
      if (!Tiers.reaches(await Tiers.viewerTier(c, userId), coupon.audience)) V.fail('COUPON_CODE_TIER', `此優惠代碼限${TIER_LABEL[coupon.audience]}使用`, 409);
    }
    if (coupon.total_limit != null || coupon.per_buyer_limit != null) {
      const [[n]] = await c.query("SELECT COUNT(*) AS total,COALESCE(SUM(buyer_key=?),0) AS mine FROM coupon_redemptions WHERE coupon_id=? AND status='active'", [buyerKey(userId, true), coupon.id]);
      if (coupon.total_limit != null && Number(n.total) >= Number(coupon.total_limit)) V.fail('COUPON_CODE_USED_UP', '此優惠代碼已兌換完畢', 409);
      if (coupon.per_buyer_limit != null && Number(n.mine) >= Number(coupon.per_buyer_limit)) V.fail('COUPON_CODE_USED_UP', '您已使用過此優惠代碼', 409);
    }
    try {
      await c.query(`INSERT INTO member_coupons(coupon_id,user_id,issue_key,source,status,valid_from,valid_until,created_at,updated_at)
VALUES(?,?,?,'code','available',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [coupon.id, userId, `code:${coupon.id}:${userId}`, sqlDate(now), sqlDate(new Date(iso(coupon.ends_at)))]);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') V.fail('COUPON_CODE_SAVED', '這個優惠代碼已在您的優惠券中', 409);
      throw e;
    }
    await c.commit();
    return { name: coupon.name, ...terms(coupon), validUntil: iso(coupon.ends_at) };
  } catch (e) {
    await c.rollback().catch(() => {});
    throw e;
  } finally { c.release(); }
}

// ---------- 後台 › 優惠券 ----------

const bad = (message) => V.fail('COUPON_INPUT_INVALID', message);
function whole(value, label, min, max, required) {
  if (value == null || value === '') { if (required) bad(`請填寫${label}`); return null; }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${label}須為 ${min}～${max.toLocaleString('en-US')} 的整數`);
  return n;
}
function when(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value))) bad(`請填寫${label}`);
  return new Date(value);
}

/** 後台 input for a coupon. kind cannot change after it is created (the caller keeps the stored one). */
function input(body = {}, kind) {
  if (!KINDS.includes(kind)) bad('請選擇優惠券種類');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || Array.from(name).length > 60 || CONTROL.test(name)) bad('名稱為 1～60 個字');
  const type = body.discountType;
  if (!TYPES.includes(type)) bad('請選擇折扣方式');
  const scope = body.scope == null || body.scope === '' ? 'goods' : body.scope;
  if (!SCOPES.includes(scope)) bad('請選擇適用對象');
  if (scope === 'treatment' && type === 'free_shipping') bad('療程券不能設為免運費');
  if (kind === 'member' && body.autoIssue === 'first_treatment' && scope !== 'treatment') bad('療程首次體驗券的適用對象請選「療程」');
  // 不限時間 (087): from the start given (now for a new coupon) with no end.
  const noEnd = body.noEnd === true;
  const startsAt = when(body.startsAt, '開始時間'), endsAt = noEnd ? new Date(OPEN_END) : when(body.endsAt, '結束時間');
  if (endsAt <= startsAt) bad('結束時間須晚於開始時間');
  if (!noEnd && endsAt.getUTCFullYear() >= 9999) bad('結束時間不正確');
  const out = {
    name, campaignTag: T.tag(body.campaignTag, bad), kind, scope, discountType: type, startsAt, endsAt, isEnabled: body.isEnabled !== false,
    amountOff: type === 'amount' ? whole(body.amountOff, '折抵金額', 1, 1000000, true) : null,
    percentOffBps: type === 'percent' ? whole(body.percentOff, '折扣百分比', 1, 95, true) * 100 : null,
    maxDiscount: type === 'percent' ? whole(body.maxDiscount, '最高折抵金額', 1, 1000000, false) : null,
    minAmount: whole(body.minAmount, '最低消費金額', 1, 10000000, false),
  };
  if (kind === 'code') {
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!CODE.test(code)) bad('優惠代碼為 4～20 個英文字母或數字');
    if (!AUDIENCES.includes(body.audience)) bad('請選擇使用對象');
    Object.assign(out, { code, audience: body.audience, autoIssue: 'none', validDays: null,
      totalLimit: whole(body.totalLimit, '總使用次數', 1, 1000000, false), perBuyerLimit: whole(body.perBuyerLimit, '每人限用次數', 1, 100, false) });
  } else {
    if (!AUTO.includes(body.autoIssue)) bad('請選擇發放方式');
    Object.assign(out, { code: null, audience: 'members', autoIssue: body.autoIssue, validDays: whole(body.validDays, '使用期限（天）', 1, 366, true),
      totalLimit: null, perBuyerLimit: null });
  }
  return out;
}

function adminRow(r) {
  return {
    id: r.id, name: r.name, campaignTag: r.campaign_tag || '', kind: r.kind, scope: r.scope || 'goods', code: r.code, autoIssue: r.auto_issue, audience: r.audience, ...terms(r),
    validDays: r.valid_days == null ? null : Number(r.valid_days), totalLimit: r.total_limit == null ? null : Number(r.total_limit),
    perBuyerLimit: r.per_buyer_limit == null ? null : Number(r.per_buyer_limit), startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), noEnd: openEnded(iso(r.ends_at)),
    isEnabled: !!Number(r.is_enabled), version: r.version, used: Number(r.used || 0), issued: Number(r.issued || 0),
    orders: Number(r.orders || 0), discountTotal: Number(r.discount_total || 0), salesTotal: Math.round(Number(r.sales_total || 0)),
  };
}

async function adminList(pool) {
  // 064: deleted coupons are not listed; campaign_tag groups them in 後台.
  const tagged = await T.has064(pool, 'coupons');
  const [rows] = await pool.query(`SELECT ${await cols(pool)},${tagged ? 'c.campaign_tag,' : ''}
(SELECT COUNT(*) FROM coupon_redemptions x WHERE x.coupon_id=c.id AND x.status='active') AS used,
(SELECT COUNT(*) FROM member_coupons m WHERE m.coupon_id=c.id) AS issued,
s.orders,s.discount_total,s.sales_total
FROM coupons c LEFT JOIN (
  -- 成效只算未取消的訂單：付款後取消雖不退券，但沒有帶來營業額
  SELECT r.coupon_id,COUNT(*) AS orders,SUM(r.discount+r.shipping_waived) AS discount_total,SUM(o.total_amount) AS sales_total
  FROM coupon_redemptions r JOIN orders o ON o.id=r.order_id
  WHERE r.status='active' AND o.order_status<>'已取消' GROUP BY r.coupon_id
) s ON s.coupon_id=c.id${tagged ? '\nWHERE c.deleted_at IS NULL' : ''}
ORDER BY c.is_enabled DESC,c.id DESC`);
  return { items: rows.map(adminRow) };
}

async function transaction(pool, work) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const value = await work(c);
    await c.commit();
    return value;
  } catch (e) {
    await c.rollback().catch(() => {});
    if (e.code === 'ER_DUP_ENTRY' && /uq_coupons_code/.test(e.message || '')) V.fail('COUPON_CODE_TAKEN', '這個優惠代碼已經用過（包含已刪除的優惠券），請換一個', 409);
    throw e;
  } finally { c.release(); }
}

/** Only one automatic coupon of each kind may be on at a time, or members could not tell which one they get. */
async function assertSingleAuto(c, v, id) {
  if (v.kind !== 'member' || v.autoIssue === 'none' || !v.isEnabled) return;
  const [[other]] = await c.query("SELECT c.name FROM coupons c WHERE c.kind='member' AND c.auto_issue=? AND c.is_enabled=1 AND c.id<>? AND c.ends_at>? AND c.starts_at<? LIMIT 1",
    [v.autoIssue, id || 0, sqlDate(v.startsAt), sqlDate(v.endsAt)]);
  const label = { birthday: '生日券', first_order: '首購券', first_treatment: '療程首次體驗券', referral_welcome: '推薦好友（新會員）券', referral_reward: '推薦好友（推薦人）券',
    tier_blue: '藍鑽升級禮', tier_red: '紅鑽升級禮' }[v.autoIssue];
  if (other) V.fail('COUPON_AUTO_TAKEN', `同一期間已有啟用中的${label}「${other.name}」，請先停用或錯開期間`, 409);
}

const VALUES = (v) => [v.name, v.code, v.autoIssue, v.audience, v.discountType, v.amountOff, v.percentOffBps, v.maxDiscount, v.minAmount, v.validDays,
  v.totalLimit, v.perBuyerLimit, sqlDate(v.startsAt), sqlDate(v.endsAt), v.isEnabled ? 1 : 0];

async function create(pool, body = {}) {
  const v = input(body, body.kind);
  return transaction(pool, async (c) => {
    await assertSingleAuto(c, v, null);
    const tagged = await tagColumns(c, v), scoped = await scopeColumn(c, v);
    const [r] = await c.query(`INSERT INTO coupons(${tagged ? 'campaign_tag,' : ''}${scoped ? 'scope,' : ''}name,code,auto_issue,audience,discount_type,amount_off,percent_off_bps,max_discount,min_amount,valid_days,
total_limit,per_buyer_limit,starts_at,ends_at,is_enabled,kind,created_at,updated_at) VALUES(${tagged ? '?,' : ''}${scoped ? '?,' : ''}?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,
    [...(tagged ? [v.campaignTag] : []), ...(scoped ? [v.scope] : []), ...VALUES(v), v.kind]);
    return { id: String(r.insertId) };
  });
}

async function update(pool, id, body = {}) {
  if (!ID.test(String(id))) bad('優惠券編號不正確');
  if (!ID.test(String(body.version ?? ''))) bad('版本不正確，請重新整理後再試');
  return transaction(pool, async (c) => {
    const live = (await T.has064(c, 'coupons')) ? ' AND c.deleted_at IS NULL' : '';
    const [[row]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.id=?${live} FOR UPDATE`, [id]);
    if (!row) V.fail('COUPON_NOT_FOUND', '找不到這張優惠券', 404);
    const v = input(body, row.kind);
    const tagged = await tagColumns(c, v), scoped = await scopeColumn(c, v);
    // 適用對象 cannot change once the coupon was given or used (members already hold it for one kind of order).
    if (scoped && v.scope !== (row.scope || 'goods')) {
      const [[n]] = await c.query('SELECT (SELECT COUNT(*) FROM coupon_redemptions WHERE coupon_id=?)+(SELECT COUNT(*) FROM member_coupons WHERE coupon_id=?) AS n', [id, id]);
      if (Number(n.n)) V.fail('COUPON_SCOPE_LOCKED', '已發放或使用過的優惠券不能修改適用對象；可以停用後另建一張', 409);
    }
    if (row.kind === 'code' && v.code !== row.code) {
      const [[n]] = await c.query('SELECT COUNT(*) AS n FROM coupon_redemptions WHERE coupon_id=?', [id]);
      if (Number(n.n)) V.fail('COUPON_CODE_LOCKED', '已有訂單使用過這個代碼，不能修改代碼；可以停用後另建一個', 409);
    }
    await assertSingleAuto(c, v, id);
    const [r] = await c.query(`UPDATE coupons SET ${tagged ? 'campaign_tag=?,' : ''}${scoped ? 'scope=?,' : ''}name=?,code=?,auto_issue=?,audience=?,discount_type=?,amount_off=?,percent_off_bps=?,max_discount=?,min_amount=?,
valid_days=?,total_limit=?,per_buyer_limit=?,starts_at=?,ends_at=?,is_enabled=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?`,
    [...(tagged ? [v.campaignTag] : []), ...(scoped ? [v.scope] : []), ...VALUES(v), id, String(body.version)]);
    if (r.affectedRows !== 1) V.fail('COUPON_VERSION', '優惠券已有變更，請重新整理後再試', 409);
    return { id: String(id) };
  });
}

/** Whether 適用對象 can be written: before 087 only a goods coupon can be saved. */
async function scopeColumn(c, v) {
  if (await hasScope(c)) return true;
  if (v.scope !== 'goods') V.fail('COUPON_SCOPE_NOT_READY', '資料庫尚未套用優惠券適用對象（087），請先完成升級', 409);
  return false;
}

/** Whether the tag can be written: before 064 only an untagged coupon can be saved. */
async function tagColumns(c, v) {
  if (await T.has064(c, 'coupons')) return true;
  if (v.campaignTag) throw T.schemaMissing('COUPON_SCHEMA_MISSING');
  return false;
}

/** Deletes a switched-off coupon from 後台 (064). Its row, given coupons and redemptions stay; a code is never reused. */
async function remove(pool, id, version) {
  if (!ID.test(String(id))) bad('優惠券編號不正確');
  if (!ID.test(String(version ?? ''))) bad('版本不正確，請重新整理後再試');
  if (!(await T.has064(pool, 'coupons'))) throw T.schemaMissing('COUPON_SCHEMA_MISSING');
  const [r] = await pool.query('UPDATE coupons SET deleted_at=UTC_TIMESTAMP(3),version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=? AND is_enabled=0 AND deleted_at IS NULL',
    [id, String(version)]);
  if (r.affectedRows === 1) return { deleted: true };
  const [[row]] = await pool.query('SELECT is_enabled,CAST(version AS CHAR) AS version FROM coupons WHERE id=? AND deleted_at IS NULL', [id]);
  if (!row) V.fail('COUPON_NOT_FOUND', '找不到這張優惠券', 404);
  if (row.version !== String(version)) V.fail('COUPON_VERSION', '優惠券已有變更，請重新整理後再試', 409);
  V.fail('COUPON_ENABLED', '請先停用優惠券再刪除', 409);
}

/** 後台 gives a member coupon to the members with these e-mails. batchId makes a repeated click give nothing twice. */
async function issue(pool, adminId, id, body = {}, now = new Date()) {
  if (!ID.test(String(id))) bad('優惠券編號不正確');
  if (typeof body.batchId !== 'string' || !/^[A-Za-z0-9]{8,32}$/.test(body.batchId)) bad('請重新整理後再試');
  // 會員等級 (084): { tier: 'white' | 'blue' | 'red' } gives it to every active member of that tier and up.
  if (body.tier !== undefined) return issueToTier(pool, adminId, id, body, now);
  const list = typeof body.emails === 'string' ? body.emails.split(/[\s,;，、]+/).map((x) => x.trim().toLowerCase()).filter(Boolean) : [];
  const emails = [...new Set(list)];
  if (!emails.length) bad('請輸入會員 Email');
  if (emails.length > 200) bad('一次最多發給 200 位會員');
  return transaction(pool, async (c) => {
    const [[coupon]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.id=?`, [id]);
    if (!coupon) V.fail('COUPON_NOT_FOUND', '找不到這張優惠券', 404);
    if (coupon.kind !== 'member') V.fail('COUPON_NOT_MEMBER', '優惠代碼不需要發放，請直接公布代碼', 409);
    if (!Number(coupon.is_enabled)) V.fail('COUPON_DISABLED', '這張優惠券已停用，請先啟用', 409);
    const [users] = await c.query(`SELECT u.id,u.email_canonical AS email FROM users u WHERE u.email_canonical IN (?) AND ${MEMBERS}`, [emails]);
    const found = new Map(users.map((u) => [u.email, u.id]));
    let given = 0, already = 0;
    for (const e of emails) {
      const userId = found.get(e);
      if (!userId) continue;
      if (await give(c, { coupon, userId, key: `manual:${id}:${body.batchId}:${userId}`, source: 'manual', now, issuedBy: adminId })) given++;
      else already++;
    }
    return { given, already, notFound: emails.filter((e) => !found.has(e)) };
  });
}

const TIER_MAX = 5000;
async function issueToTier(pool, adminId, id, body, now) {
  const Tiers = require('./member-tiers');
  if (!Tiers.TIERS.includes(body.tier)) bad('請選擇會員等級');
  const tiers = Tiers.TIERS.filter((t) => Tiers.reaches(t, body.tier));
  return transaction(pool, async (c) => {
    const [[coupon]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.id=?`, [id]);
    if (!coupon) V.fail('COUPON_NOT_FOUND', '找不到這張優惠券', 404);
    if (coupon.kind !== 'member') V.fail('COUPON_NOT_MEMBER', '優惠代碼不需要發放，請直接公布代碼', 409);
    if (!Number(coupon.is_enabled)) V.fail('COUPON_DISABLED', '這張優惠券已停用，請先啟用', 409);
    let users;
    try {
      [users] = await c.query(`SELECT u.id FROM users u WHERE u.tier IN (?) AND ${MEMBERS} ORDER BY u.id LIMIT ?`, [tiers, TIER_MAX + 1]);
    } catch (e) {
      if (e.code === 'ER_BAD_FIELD_ERROR') V.fail('COUPON_SCHEMA_MISSING', '資料庫尚未套用 084（會員等級）', 503);
      throw e;
    }
    if (users.length > TIER_MAX) V.fail('COUPON_TIER_TOO_MANY', `這個等級超過 ${TIER_MAX.toLocaleString('en-US')} 位會員，請改用 Email 分批發放`, 409);
    let given = 0, already = 0;
    for (const u of users) {
      if (await give(c, { coupon, userId: u.id, key: `manual:${id}:${body.batchId}:${u.id}`, source: 'manual', now, issuedBy: adminId })) given++;
      else already++;
    }
    return { given, already, notFound: [] };
  });
}

/** Orders that used the coupon (newest first), and how many members hold it. */
async function usage(pool, id, page = 1) {
  if (!ID.test(String(id))) bad('優惠券編號不正確');
  const p = Math.max(1, Math.min(1000, Number.parseInt(page, 10) || 1));
  const [rows] = await pool.query(`SELECT CAST(r.order_id AS CHAR) AS order_id,r.status,r.discount,r.shipping_waived,r.buyer_key,${utc('r.created_at')},
${utc('r.released_at')},u.role,u.email FROM coupon_redemptions r JOIN users u ON u.id=r.user_id WHERE r.coupon_id=? ORDER BY r.id DESC LIMIT ? OFFSET ?`,
  [id, PAGE + 1, (p - 1) * PAGE]);
  const [[given]] = await pool.query("SELECT COUNT(*) AS issued,COALESCE(SUM(status='used'),0) AS used FROM member_coupons WHERE coupon_id=?", [id]);
  return {
    page: p, more: rows.length > PAGE, issued: Number(given.issued), issuedUsed: Number(given.used),
    items: rows.slice(0, PAGE).map((r) => ({
      orderId: r.order_id, status: r.status, discount: Number(r.discount), shippingWaived: Number(r.shipping_waived),
      buyer: r.role === 'guest' ? '訪客' : r.email, createdAt: iso(r.created_at), releasedAt: iso(r.released_at),
    })),
  };
}

/** 問卷獎勵 (088): a 會員優惠券 given by hand (not an automatic one), enabled; null otherwise. */
async function rewardCoupon(c, id) {
  if (id == null || !ID.test(String(id))) return null;
  const [[r]] = await c.query(`SELECT ${await cols(c)} FROM coupons c WHERE c.id=? AND c.kind='member' AND c.auto_issue='none' AND c.is_enabled=1`, [String(id)]);
  return r || null;
}
/** The coupons 後台 can pick as a 問卷獎勵. */
async function rewardOptions(c) {
  const [rows] = await c.query("SELECT CAST(id AS CHAR) AS id,name,valid_days AS validDays FROM coupons WHERE kind='member' AND auto_issue='none' AND is_enabled=1 ORDER BY id DESC LIMIT 100");
  return rows.map((r) => ({ id: r.id, name: r.name, validDays: Number(r.validDays) }));
}

module.exports = { SCOPES, SCOPE_LABEL, FITS, OPEN_END, openEnded, _resetScope: () => { scopeReady = false; }, claim, options, autoCoupon, give, terms, request, evaluate, publicApplied, record, release, issueAutomatic, remindExpiring, wallet, input, adminList, create, update, remove, issue, usage, taipei, buyerKey, rewardCoupon, rewardOptions };
