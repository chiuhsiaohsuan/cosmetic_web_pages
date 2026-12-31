'use strict';
/**
 * 會員資料分析 (後台 › 會員管理 › 會員分析): who the members are, read only, as of now. Counts members (role member,
 * not deleted): new registrations per month (registered_at, 088; older members are counted as 「088 之前註冊」), 會員等級,
 * 得知管道 and 職業 (086; members before 086 as 未填寫), age and birthday month, 縣市 (the default or newest saved
 * address), LINE binding, and how recently they bought (paid, not cancelled, non-points orders), with what each
 * 得知管道 has bought so far. Every part reads as empty before the schema that adds it.
 */
const TIERS = [['white', '白鑽'], ['blue', '藍鑽'], ['red', '紅鑽']];
const SOURCES = [['friend', '親友介紹'], ['social', '社群媒體'], ['onsite', '現場體驗'], ['other', '其他']];
const AGES = [[0, 20, '未滿 20 歲'], [20, 30, '20–29 歲'], [30, 40, '30–39 歲'], [40, 50, '40–49 歲'], [50, 60, '50–59 歲'], [60, 200, '60 歲以上']];
const RECENCY = [[0, 30, '30 天內'], [31, 90, '31–90 天'], [91, 180, '91–180 天'], [181, 365, '181–365 天'], [366, 100000, '超過一年']];
const IDLE = [[0, 30, '30 天內'], [31, 90, '31–90 天'], [91, 180, '91–180 天'], [181, Infinity, '超過 180 天']];
const MEMBER = "u.role='member' AND u.is_deleted=0";
const SALE = "o.payment_status='已付款' AND o.order_status<>'已取消' AND o.payment_method<>'points'";
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const money = (v) => Math.round(Number(v || 0));
/** A query that reads as `fallback` before its schema. */
async function optional(pool, sql, args, fallback) {
  try { const [rows] = await pool.query(sql, args); return rows; } catch (e) { if (missing(e)) return fallback; throw e; }
}
/** Taipei YYYY-MM for each of the last n months, oldest first. */
function months(now, n = 12) {
  const t = new Date(now.getTime() + 8 * 3600000), out = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - i, 1)); out.push(d.toISOString().slice(0, 7)); }
  return out;
}

async function report(pool, { now = new Date() } = {}) {
  const [[total]] = await pool.query(`SELECT COUNT(*) AS members,SUM(u.status='active') AS active FROM users u WHERE ${MEMBER}`);
  const members = Number(total.members);

  const span = months(now);
  const reg = await optional(pool, `SELECT DATE_FORMAT(u.registered_at + INTERVAL 8 HOUR,'%Y-%m') AS month,COUNT(*) AS n FROM users u
WHERE ${MEMBER} AND u.registered_at IS NOT NULL GROUP BY month`, [], null);
  const regMap = new Map((reg || []).map((r) => [r.month, Number(r.n)]));
  const registered = (reg || []).reduce((s, r) => s + Number(r.n), 0);
  const thisMonth = span[span.length - 1];

  const tiers = await optional(pool, `SELECT u.tier AS k,COUNT(*) AS n FROM users u WHERE ${MEMBER} GROUP BY u.tier`, [], null);
  const sources = await optional(pool, `SELECT u.signup_source AS k,COUNT(*) AS n FROM users u WHERE ${MEMBER} GROUP BY u.signup_source`, [], null);
  const occupations = await optional(pool, `SELECT TRIM(u.occupation) AS k,COUNT(*) AS n FROM users u WHERE ${MEMBER} AND u.occupation IS NOT NULL AND TRIM(u.occupation)<>''
GROUP BY TRIM(u.occupation) ORDER BY n DESC,k LIMIT 10`, [], null);
  const [[occupationTotal]] = sources ? await pool.query(`SELECT COUNT(*) AS n FROM users u WHERE ${MEMBER} AND u.occupation IS NOT NULL AND TRIM(u.occupation)<>''`).catch(() => [[{ n: 0 }]]) : [[{ n: 0 }]];

  const [ages] = await pool.query(`SELECT TIMESTAMPDIFF(YEAR,u.birthday,DATE(UTC_TIMESTAMP() + INTERVAL 8 HOUR)) AS age,COUNT(*) AS n FROM users u WHERE ${MEMBER} AND u.birthday IS NOT NULL GROUP BY age`);
  const [birthMonths] = await pool.query(`SELECT MONTH(u.birthday) AS m,COUNT(*) AS n FROM users u WHERE ${MEMBER} AND u.birthday IS NOT NULL GROUP BY m`);

  // 縣市: the default address, else the newest one.
  const counties = await optional(pool, `SELECT a.county AS k,COUNT(*) AS n FROM users u JOIN member_addresses a ON a.id=COALESCE(
  (SELECT d.address_id FROM member_address_defaults d WHERE d.user_id=u.id),(SELECT MAX(x.id) FROM member_addresses x WHERE x.user_id=u.id))
WHERE ${MEMBER} GROUP BY a.county ORDER BY n DESC,k`, [], []);

  const line = await optional(pool, `SELECT COUNT(*) AS bound,SUM(b.notifications_enabled=1 AND b.blocked=0 AND b.friendship_confirmed_at IS NOT NULL) AS reachable
FROM line_bindings b JOIN users u ON u.id=b.user_id WHERE ${MEMBER} AND b.line_user_id IS NOT NULL`, [], [{ bound: 0, reachable: 0 }]);

  // 最近一次消費 and lifetime spend per member.
  const [buyers] = await pool.query(`SELECT u.id,DATEDIFF(UTC_TIMESTAMP(),MAX(o.paid_at)) AS days,COUNT(o.id) AS orders,SUM(o.total_amount) AS revenue
FROM users u JOIN orders o ON o.user_id=u.id WHERE ${MEMBER} AND ${SALE} GROUP BY u.id`);
  const recency = RECENCY.map(([lo, hi, label]) => ({ label, count: buyers.filter((b) => Number(b.days) >= lo && Number(b.days) <= hi).length }));
  recency.push({ label: '尚未消費', count: Math.max(0, members - buyers.length) });

  // 儲值會員 (091): members holding a balance, and how long since they last paid with it (never used = 儲值後尚未使用).
  const held = await optional(pool, `SELECT a.principal,a.bonus,DATEDIFF(UTC_TIMESTAMP(),MAX(IF(e.kind='spend',e.created_at,NULL))) AS idle
FROM stored_value_accounts a JOIN users u ON u.id=a.user_id LEFT JOIN stored_value_entries e ON e.user_id=a.user_id
WHERE ${MEMBER} AND a.principal+a.bonus>0 GROUP BY a.user_id,a.principal,a.bonus`, [], null);
  let storedValue = null;
  if (held) {
    const principal = held.reduce((s, r) => s + Number(r.principal), 0), bonus = held.reduce((s, r) => s + Number(r.bonus), 0);
    const used = held.filter((r) => r.idle != null);
    storedValue = { holders: held.length, principal, bonus, average: held.length ? Math.round((principal + bonus) / held.length) : 0,
      idle: [...IDLE.map(([lo, hi, label]) => ({ label, count: used.filter((r) => Number(r.idle) >= lo && Number(r.idle) <= hi).length })),
        { label: '儲值後尚未使用', count: held.length - used.length }] };
  }

  // 得知管道 → what those members bought so far (086).
  let bySource = [];
  if (sources) {
    const rows = await optional(pool, `SELECT u.signup_source AS k,COUNT(*) AS members,COUNT(s.id) AS buyers,COALESCE(SUM(s.orders),0) AS orders,COALESCE(SUM(s.revenue),0) AS revenue
FROM users u LEFT JOIN (SELECT o.user_id AS id,COUNT(*) AS orders,SUM(o.total_amount) AS revenue FROM orders o WHERE ${SALE} GROUP BY o.user_id) s ON s.id=u.id
WHERE ${MEMBER} GROUP BY u.signup_source`, [], []);
    const row = (k, label) => { const r = rows.find((x) => (x.k || null) === k) || { members: 0, buyers: 0, orders: 0, revenue: 0 };
      return { key: k || 'none', label, members: Number(r.members), buyers: Number(r.buyers), orders: Number(r.orders), revenue: money(r.revenue),
        perMember: Number(r.members) ? money(Number(r.revenue) / Number(r.members)) : 0 }; };
    bySource = [...SOURCES.map(([k, label]) => row(k, label)), row(null, '未填寫')].filter((r) => r.members);
  }

  const share = (n) => (members ? Math.round((n / members) * 1000) / 10 : 0);
  const count = (rows, k) => Number((rows || []).find((r) => (r.k ?? null) === k)?.n || 0);
  const withBirthday = ages.reduce((s, r) => s + Number(r.n), 0);
  return {
    asOf: now.toISOString(),
    totals: {
      members, active: Number(total.active || 0), buyers: buyers.length, buyerRate: share(buyers.length),
      newThisMonth: regMap.get(thisMonth) || 0, lineBound: Number(line[0]?.bound || 0), lineReachable: Number(line[0]?.reachable || 0),
    },
    registrations: reg ? { months: span.map((m) => ({ month: m, count: regMap.get(m) || 0 })), before: Math.max(0, members - registered) } : null,
    tiers: tiers ? TIERS.map(([k, label]) => ({ key: k, label, count: count(tiers, k), share: share(count(tiers, k)) })) : null,
    sources: sources ? [...SOURCES.map(([k, label]) => ({ key: k, label, count: count(sources, k) })), { key: 'none', label: '未填寫', count: count(sources, null) }] : null,
    occupations: occupations ? { top: occupations.map((r) => ({ label: r.k, count: Number(r.n) })), answered: Number(occupationTotal.n), unanswered: Math.max(0, members - Number(occupationTotal.n)) } : null,
    ages: [...AGES.map(([lo, hi, label]) => ({ label, count: ages.filter((r) => Number(r.age) >= lo && Number(r.age) < hi).reduce((s, r) => s + Number(r.n), 0) })),
      { label: '未填生日', count: Math.max(0, members - withBirthday) }],
    birthMonths: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, count: Number(birthMonths.find((r) => Number(r.m) === i + 1)?.n || 0) })),
    counties: { top: counties.map((r) => ({ label: r.k, count: Number(r.n) })), unknown: Math.max(0, members - counties.reduce((s, r) => s + Number(r.n), 0)) },
    recency,
    bySource,
    storedValue,
  };
}

module.exports = { report, months, TIERS, SOURCES };
