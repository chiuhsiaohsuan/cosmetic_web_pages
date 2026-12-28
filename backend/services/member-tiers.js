'use strict';
// 會員等級 (schema 084): 白鑽 (white, every member) / 藍鑽 VIP (blue) / 紅鑽 VVIP (red).
// - A member's 消費額 is the paid amount of their completed orders in the last 12 months (goods after discounts and
//   coupons, refunds taken off, shipping not counted; cash orders only, not 點數商城).
// - Reaching a tier's min_spend upgrades the member at once (order completion). The tier is then kept 12 months
//   (tier_until) and reviewed: renewed if the last 12 months still reach it, otherwise lowered to the tier they do.
// - A refund of an order the tier rests on (completed in the 12 months before tier_since) re-checks that window: if it
//   no longer reaches the tier, the member goes back to the tier it does reach.
// - 後台 can set a member's tier by hand (kept 12 months, then reviewed like any other).
// Before 084 every function is a no-op (no table / column): members are simply all 白鑽.
const TIERS = ['white', 'blue', 'red'];
const RANK = { white: 0, blue: 1, red: 2 };
const NAMES = { white: '白鑽會員', blue: '藍鑽會員', red: '紅鑽會員' };
const SHORT = { white: '白鑽', blue: '藍鑽', red: '紅鑽' };
const MONTHS = 12;
const DAY = 86400000;
const REMIND_DAYS = 30;

const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const sqlDate = (d) => d.toISOString().slice(0, 23).replace('T', ' ');
const utc = (col, as) => `DATE_FORMAT(${col},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${as}`;
const iso = (v) => (v == null ? null : new Date(String(v).replace(/(\.\d{3})\d*Z$/, '$1Z')).toISOString());
const bad = (message, code = 'TIER_INVALID', status = 400) => { throw Object.assign(new Error(message), { code, status, publicMessage: message }); };
const rank = (t) => RANK[t] ?? 0;
/** At least `tier`: 'blue' is met by 藍鑽 and 紅鑽. */
const reaches = (viewer, tier) => rank(viewer) >= rank(tier);

/** The same instant n months later (Jan 31 + 1 month → Feb 28/29), in UTC. */
function addMonths(d, n) {
  const t = new Date(d.getTime());
  const day = t.getUTCDate();
  t.setUTCDate(1);
  t.setUTCMonth(t.getUTCMonth() + n);
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t;
}

/** 後台 thresholds: { blue: { minSpend, freeShippingMin, version }, red: {...} }, or null before 084. */
async function settings(c) {
  try {
    const [rows] = await c.query('SELECT tier,min_spend,free_shipping_min,CAST(version AS CHAR) AS version FROM member_tier_settings');
    const out = {};
    for (const r of rows) out[r.tier] = { minSpend: Number(r.min_spend), freeShippingMin: r.free_shipping_min == null ? null : Number(r.free_shipping_min), version: r.version };
    return out.blue && out.red ? out : null;
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

/** The tier a 12-month amount (whole NT$) reaches. */
function qualify(s, spend) {
  if (!s) return 'white';
  if (spend >= s.red.minSpend) return 'red';
  if (spend >= s.blue.minSpend) return 'blue';
  return 'white';
}

/** 消費額 of the orders completed in (from, to]: whole NT$, refunds taken off. */
async function spend(c, userId, from, to) {
  const [[r]] = await c.query(`SELECT COALESCE(SUM(t.goods_paid-t.refunded_goods),0) AS n FROM commerce_order_terms t JOIN orders o ON o.id=t.order_id
WHERE o.user_id=? AND o.order_status='已完成' AND o.payment_status='已付款' AND t.completed_at>? AND t.completed_at<=?`, [userId, sqlDate(from), sqlDate(to)]);
  return Math.max(0, Math.floor(Number(r.n)));
}

async function member(c, userId, lock) {
  const [[u]] = await c.query(`SELECT id,role,status,is_deleted,tier,${utc('tier_since', 'since')},${utc('tier_until', 'until')} FROM users WHERE id=?${lock ? ' FOR UPDATE' : ''}`, [userId]);
  return u && u.role === 'member' && u.status === 'active' && !Number(u.is_deleted) ? u : null;
}

/** A buyer's tier for prices, coupons and the points mall ('white' for anyone without one, or before 084). */
async function viewerTier(c, userId) {
  if (userId == null) return 'white';
  try {
    const [[u]] = await c.query('SELECT role,tier FROM users WHERE id=?', [userId]);
    return u && u.role === 'member' && TIERS.includes(u.tier) ? u.tier : 'white';
  } catch (e) {
    if (missing(e)) return 'white';
    throw e;
  }
}

/** Writes a change, its history row, the notice and (upgrades) the tier's 升級禮 coupon. */
async function change(c, u, { to, reason, spend: amount, now, since, until, actor = null, note = null }) {
  const from = u.tier;
  await c.query('UPDATE users SET tier=?,tier_since=?,tier_until=? WHERE id=?', [to, since ? sqlDate(since) : null, until ? sqlDate(until) : null, u.id]);
  await c.query('INSERT INTO member_tier_events(user_id,from_tier,to_tier,reason,spend,actor_user_id,note,created_at) VALUES(?,?,?,?,?,?,?,?)',
    [u.id, from, to, reason, Math.min(amount, 4294967295), actor, note, sqlDate(now)]);
  const notices = require('./commerce-notifications');
  const stamp = now.toISOString().slice(0, 19).replace(/[^0-9]/g, '');
  const kind = to === from ? 'tier_renewed' : rank(to) > rank(from) ? 'tier_upgraded' : 'tier_downgraded';
  await notices.enqueue(c, { userId: u.id, kind, eventKey: `tier:${u.id}:${stamp}:${to}`, details: { tierName: NAMES[to] } });
  if (rank(to) > rank(from)) {
    const Coupons = require('./coupons');
    const gift = await Coupons.autoCoupon(c, 'tier_' + to, now);
    if (gift) await Coupons.give(c, { coupon: gift, userId: u.id, key: `tier_upgrade:${to}:${u.id}:${stamp}`, source: 'tier_upgrade', now });
  }
  return { from, to, reason };
}

/**
 * Runs a tier step inside the caller's (order) transaction without ever failing it: a problem here rolls back only
 * this step (savepoint) and the worker's review catches up later.
 */
async function guarded(c, label, work) {
  try {
    await c.query('SAVEPOINT member_tier');
  } catch {
    return null;
  }
  try {
    const value = await work();
    await c.query('RELEASE SAVEPOINT member_tier').catch(() => {});
    return value;
  } catch (e) {
    await c.query('ROLLBACK TO SAVEPOINT member_tier').catch(() => {});
    if (!missing(e)) console.warn(`[member-tiers] ${label} skipped:`, e.code || e.message);
    return null;
  }
}

/** Order completed: upgrade the buyer when the last 12 months now reach a higher tier. */
async function afterCompletion(c, userId, now = new Date()) {
  return guarded(c, 'completion', async () => {
    const s = await settings(c);
    if (!s) return null;
    const u = await member(c, userId, true);
    if (!u) return null;
    const amount = await spend(c, userId, addMonths(now, -MONTHS), now);
    const to = qualify(s, amount);
    if (rank(to) <= rank(u.tier)) return null;
    return change(c, u, { to, reason: 'upgrade', spend: amount, now, since: now, until: addMonths(now, MONTHS) });
  });
}

/** Refund approved on an order: if the tier rested on it and its window no longer reaches the tier, go back down. */
async function afterRefund(c, userId, orderId, now = new Date()) {
  return guarded(c, 'refund', async () => {
    const s = await settings(c);
    if (!s) return null;
    const u = await member(c, userId, true);
    if (!u || u.tier === 'white' || !u.since) return null;
    const since = new Date(iso(u.since)), from = addMonths(since, -MONTHS);
    const [[o]] = await c.query(`SELECT ${utc('t.completed_at', 'completed')} FROM commerce_order_terms t WHERE t.order_id=?`, [orderId]);
    if (!o?.completed) return null;
    const completed = new Date(iso(o.completed));
    if (completed <= from || completed > since) return null; // not one the tier rests on
    const amount = await spend(c, userId, from, since);
    const to = qualify(s, amount);
    if (rank(to) >= rank(u.tier)) return null;
    // Back to the tier the window reaches; it keeps the same review date (白鑽 has none).
    return change(c, u, { to, reason: 'refund', spend: amount, now, since: to === 'white' ? null : since, until: to === 'white' ? null : new Date(iso(u.until)) });
  });
}

/**
 * Worker: members whose 12 months are up are renewed or lowered; members whose last 12 months reach a higher tier
 * (orders completed before 084, or a missed step) are upgraded; members whose tier ends within 30 days are told once.
 * At most `limit` members per step. Returns counts.
 */
async function review(c, { now = new Date(), limit = 100 } = {}) {
  const s = await settings(c);
  if (!s) return { reviewed: 0, upgraded: 0, reminded: 0 };
  const out = { reviewed: 0, upgraded: 0, reminded: 0 };
  const yearAgo = addMonths(now, -MONTHS);
  const [due] = await c.query("SELECT id FROM users WHERE role='member' AND status='active' AND is_deleted=0 AND tier<>'white' AND tier_until<=? ORDER BY tier_until,id LIMIT ?", [sqlDate(now), limit]);
  for (const { id } of due) {
    const u = await member(c, id, true);
    if (!u || u.tier === 'white' || !u.until || new Date(iso(u.until)) > now) continue;
    const amount = await spend(c, id, yearAgo, now);
    const to = qualify(s, amount);
    const reason = rank(to) > rank(u.tier) ? 'upgrade' : rank(to) === rank(u.tier) ? 'renew' : 'downgrade';
    await change(c, u, { to, reason, spend: amount, now, since: to === 'white' ? null : now, until: to === 'white' ? null : addMonths(now, MONTHS) });
    out.reviewed++;
  }
  const [rich] = await c.query(`SELECT o.user_id AS id,SUM(t.goods_paid-t.refunded_goods) AS n FROM commerce_order_terms t JOIN orders o ON o.id=t.order_id
JOIN users u ON u.id=o.user_id WHERE u.role='member' AND u.status='active' AND u.is_deleted=0 AND u.tier<>'red'
AND o.order_status='已完成' AND o.payment_status='已付款' AND t.completed_at>? AND t.completed_at<=?
GROUP BY o.user_id HAVING n>=? ORDER BY o.user_id LIMIT ?`, [sqlDate(yearAgo), sqlDate(now), s.blue.minSpend, limit]);
  for (const r of rich) {
    const u = await member(c, r.id, true);
    if (!u) continue;
    const amount = await spend(c, r.id, yearAgo, now);
    const to = qualify(s, amount);
    if (rank(to) <= rank(u.tier)) continue;
    await change(c, u, { to, reason: 'upgrade', spend: amount, now, since: now, until: addMonths(now, MONTHS) });
    out.upgraded++;
  }
  const [ending] = await c.query(`SELECT id,tier,${utc('tier_until', 'until')} FROM users WHERE role='member' AND status='active' AND is_deleted=0 AND tier<>'white' AND tier_until>? AND tier_until<=?
ORDER BY tier_until,id LIMIT ?`, [sqlDate(now), sqlDate(new Date(now.getTime() + REMIND_DAYS * DAY)), limit]);
  const notices = require('./commerce-notifications');
  for (const r of ending) {
    const until = iso(r.until);
    const key = `tier:${r.id}:${until.slice(0, 10).replace(/-/g, '')}:expiring`;
    const [[sent]] = await c.query('SELECT 1 AS x FROM commerce_notifications WHERE event_key=? LIMIT 1', [key]);
    if (sent) continue;
    await notices.enqueue(c, { userId: r.id, kind: 'tier_expiring', eventKey: key, details: { tierName: NAMES[r.tier], until } });
    out.reminded++;
  }
  return out;
}

// ---------- 會員中心 ----------

/** 我的會員等級: the tier, its dates, the last 12 months' 消費額, the next tier and the tiers' thresholds. */
async function summary(pool, userId, now = new Date()) {
  const s = await settings(pool);
  if (!s) return { available: false };
  const u = await member(pool, userId, false);
  if (!u) bad('請以會員帳號查看', 'TIER_MEMBER_REQUIRED', 403);
  const amount = await spend(pool, userId, addMonths(now, -MONTHS), now);
  const next = u.tier === 'red' ? null : u.tier === 'blue' ? 'red' : 'blue';
  const [events] = await pool.query(`SELECT from_tier,to_tier,reason,${utc('created_at', 'at')} FROM member_tier_events WHERE user_id=? ORDER BY id DESC LIMIT 10`, [userId]);
  return {
    available: true,
    tier: u.tier, name: NAMES[u.tier], since: iso(u.since), until: iso(u.until), spend: amount,
    next: next ? { tier: next, name: NAMES[next], minSpend: s[next].minSpend, missing: Math.max(0, s[next].minSpend - amount) } : null,
    tiers: TIERS.map((t) => ({ tier: t, name: NAMES[t], minSpend: t === 'white' ? 0 : s[t].minSpend, freeShippingMin: t === 'white' ? null : s[t].freeShippingMin })),
    history: events.map((e) => ({ from: e.from_tier, to: e.to_tier, reason: e.reason, at: iso(e.at) })),
  };
}

// ---------- 後台 ----------

function whole(value, label, min, max, required) {
  if (value == null || value === '') { if (required) bad(`請填寫${label}`); return null; }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${label}須為 ${min.toLocaleString('en-US')}～${max.toLocaleString('en-US')} 的整數`);
  return n;
}

async function adminSettings(pool) {
  const s = await settings(pool);
  if (!s) bad('資料庫尚未套用 084（會員等級）', 'TIER_SCHEMA_MISSING', 503);
  return { tiers: ['blue', 'red'].map((t) => ({ tier: t, name: NAMES[t], ...s[t] })) };
}

/** 後台 › 會員等級: both tiers at once; 紅鑽 must need more than 藍鑽. */
async function saveSettings(pool, adminId, body = {}) {
  const rows = Array.isArray(body.tiers) ? body.tiers : [];
  const v = {};
  for (const t of ['blue', 'red']) {
    const r = rows.find((x) => x && x.tier === t);
    if (!r) bad('請填寫藍鑽與紅鑽的門檻');
    if (!/^[1-9]\d{0,18}$/.test(String(r.version ?? ''))) bad('版本不正確，請重新整理後再試');
    v[t] = { minSpend: whole(r.minSpend, `${SHORT[t]}消費門檻`, 1, 100000000, true), freeShippingMin: whole(r.freeShippingMin, `${SHORT[t]}免運門檻`, 0, 10000000, false), version: String(r.version) };
  }
  if (v.red.minSpend <= v.blue.minSpend) bad('紅鑽消費門檻須高於藍鑽');
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    for (const t of ['blue', 'red']) {
      const [r] = await c.query('UPDATE member_tier_settings SET min_spend=?,free_shipping_min=?,version=version+1,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE tier=? AND version=?',
        [v[t].minSpend, v[t].freeShippingMin, adminId, t, v[t].version]);
      if (r.affectedRows !== 1) bad('設定已有變更，請重新整理後再試', 'TIER_VERSION', 409);
    }
    await c.commit();
  } catch (e) {
    await c.rollback().catch(() => {});
    if (missing(e)) bad('資料庫尚未套用 084（會員等級）', 'TIER_SCHEMA_MISSING', 503);
    throw e;
  } finally { c.release(); }
  return adminSettings(pool);
}

/** 後台 sets a member's tier by hand: kept 12 months from now (白鑽: no date), with a note in the history. */
async function setManual(pool, adminId, userId, body = {}, now = new Date()) {
  if (!/^[1-9]\d{0,9}$/.test(String(userId))) bad('會員編號不正確');
  if (!TIERS.includes(body.tier)) bad('請選擇會員等級');
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (Array.from(note).length > 100 || /[\u0000-\u001f\u007f]/.test(note)) bad('備註最多 100 字');
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const u = await member(c, userId, true);
    if (!u) bad('找不到這位會員，或帳號已停用', 'TIER_MEMBER_NOT_FOUND', 404);
    if (u.tier === body.tier) bad('會員已是這個等級', 'TIER_UNCHANGED', 409);
    const amount = await spend(c, userId, addMonths(now, -MONTHS), now);
    const white = body.tier === 'white';
    await change(c, u, { to: body.tier, reason: 'manual', spend: amount, now, since: white ? null : now, until: white ? null : addMonths(now, MONTHS), actor: adminId, note: note || null });
    await c.commit();
    return { tier: body.tier, name: NAMES[body.tier], until: white ? null : addMonths(now, MONTHS).toISOString() };
  } catch (e) {
    await c.rollback().catch(() => {});
    if (missing(e)) bad('資料庫尚未套用 084（會員等級）', 'TIER_SCHEMA_MISSING', 503);
    throw e;
  } finally { c.release(); }
}

/** A member's tier history for 後台 (newest first). */
async function history(pool, userId) {
  if (!/^[1-9]\d{0,9}$/.test(String(userId))) bad('會員編號不正確');
  try {
    const [rows] = await pool.query(`SELECT e.from_tier,e.to_tier,e.reason,e.spend,e.note,${utc('e.created_at', 'at')},a.name AS actor FROM member_tier_events e
LEFT JOIN users a ON a.id=e.actor_user_id WHERE e.user_id=? ORDER BY e.id DESC LIMIT 50`, [userId]);
    return { items: rows.map((r) => ({ from: r.from_tier, to: r.to_tier, reason: r.reason, spend: Number(r.spend), note: r.note || '', actor: r.actor || null, at: iso(r.at) })) };
  } catch (e) {
    if (missing(e)) return { items: [] };
    throw e;
  }
}

module.exports = {
  TIERS, NAMES, SHORT, RANK, rank, reaches, addMonths, qualify, settings, spend, viewerTier,
  afterCompletion, afterRefund, review, summary, adminSettings, saveSettings, setManual, history,
};
