'use strict';
/**
 * 點數活動 (schema 094): 後台 › 行銷 › 點數活動, managed like 優惠券. A campaign gives a set number of points, usable at
 * once and valid for 12 months (points-rewards), in one of these ways:
 *   none (手動發放)        後台 gives it by e-mail or 會員等級, once per member per campaign;
 *   event (問卷獎勵)       a 問卷 picks it, and each member who answers gets the points;
 *   referral_reward / referral_welcome (推薦好友・推薦人 / 新會員)  when the new member's first order is completed;
 *   review_rating / review_text (商品評論・評分 / 心得、照片; schema 095)  when stars are sent / when the text or pictures are approved.
 * Every grant is a point_campaign_grants row (the campaign's 發放紀錄) keyed by the event, so nothing is given twice.
 * Before 094 the tables are missing (or, for the site account, not granted): lists are empty and saving says so.
 */
const V = require('./sku-validation');
const T = require('./campaign-tags');
const PR = require('./points-rewards');

const ID = /^[1-9]\d{0,9}$/;
const AUTO = ['none', 'event', 'referral_reward', 'referral_welcome', 'review_rating', 'review_text'];
const AUTO_LABEL = Object.freeze({ none: '手動發放', event: '問卷獎勵', referral_reward: '推薦好友・推薦人', referral_welcome: '推薦好友・新會員',
  review_rating: '商品評論・評分', review_text: '商品評論・心得 / 照片' });
/** The points-rewards kind (member history label) for each way of giving. */
const SOURCE_KIND = Object.freeze({ manual: 'manual', survey: 'survey', referral_reward: 'referral', referral_welcome: 'referral_welcome', review_rating: 'review', review_text: 'review' });
const OPEN_END = '9999-12-31T23:59:59.000Z';
const CONTROL = /[\u0000-\u001f\u007f]/;
const PAGE = 20;
const TIER_MAX = 5000;
const MEMBERS = "u.role NOT IN ('admin','guest') AND u.status='active' AND u.is_deleted=0";
const utc = (col, as) => `DATE_FORMAT(${col},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${as}`;
const COLS = `CAST(p.id AS CHAR) AS id,p.name,p.campaign_tag,p.auto_issue,p.points,${utc('p.starts_at', 'starts_at')},${utc('p.ends_at', 'ends_at')},p.is_enabled,CAST(p.version AS CHAR) AS version`;

const bad = (message) => V.fail('POINT_CAMPAIGN_INPUT_INVALID', message);
const sqlDate = (d) => d.toISOString().slice(0, 23).replace('T', ' ');
/** A DATE_FORMAT(...'%fZ') value (microseconds) as an ISO time. */
const iso = (v) => (v == null ? null : new Date(String(v).replace(/(\.\d{3})\d*Z$/, '$1Z')).toISOString());
/** Before 094: no table, or (site account) no grant on it, or (surveys) no column. */
const missing = (e) => !!e && ['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR', 'ER_BAD_FIELD_ERROR'].includes(e.code);
const notReady = () => V.fail('POINT_CAMPAIGNS_NOT_READY', '資料庫尚未套用點數活動（094），請先完成升級', 503);

function when(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value))) bad(`請填寫${label}`);
  return new Date(value);
}

/** 後台 input for a campaign. How it is given cannot change once points were given (the caller checks). */
function input(body = {}) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || Array.from(name).length > 60 || CONTROL.test(name)) bad('名稱為 1～60 個字');
  if (!AUTO.includes(body.autoIssue)) bad('請選擇發放方式');
  const points = Number(body.points);
  if (body.points === '' || body.points == null || !Number.isInteger(points) || points < 1 || points > PR.MAX) bad('贈送點數須為 1～100,000 的整數');
  const noEnd = body.noEnd === true;
  const startsAt = when(body.startsAt, '開始時間'), endsAt = noEnd ? new Date(OPEN_END) : when(body.endsAt, '結束時間');
  if (endsAt <= startsAt) bad('結束時間須晚於開始時間');
  if (!noEnd && endsAt.getUTCFullYear() >= 9999) bad('結束時間不正確');
  return { name, campaignTag: T.tag(body.campaignTag, bad), autoIssue: body.autoIssue, points, startsAt, endsAt, isEnabled: body.isEnabled !== false };
}

function adminRow(r) {
  const endsAt = iso(r.ends_at);
  return {
    id: r.id, name: r.name, campaignTag: r.campaign_tag || '', autoIssue: r.auto_issue, points: Number(r.points), startsAt: iso(r.starts_at), endsAt,
    noEnd: endsAt >= '9999-01-01', isEnabled: !!Number(r.is_enabled), version: r.version,
    granted: Number(r.granted || 0), grantedPoints: Number(r.granted_points || 0),
  };
}

/** 後台 list (deleted ones hidden), with how many grants and points each gave. ready:false before 094. */
async function adminList(pool) {
  try {
    const [rows] = await pool.query(`SELECT ${COLS},g.granted,g.granted_points FROM point_campaigns p
LEFT JOIN (SELECT campaign_id,COUNT(*) AS granted,SUM(points) AS granted_points FROM point_campaign_grants GROUP BY campaign_id) g ON g.campaign_id=p.id
WHERE p.deleted_at IS NULL ORDER BY p.is_enabled DESC,p.id DESC`);
    return { ready: true, items: rows.map(adminRow) };
  } catch (e) {
    if (missing(e)) return { ready: false, items: [] };
    throw e;
  }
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
    if (missing(e)) notReady();
    // Before 095 the 商品評論 ways of giving are not in the column's list.
    if (e.code === 'WARN_DATA_TRUNCATED') V.fail('POINT_CAMPAIGNS_NOT_READY', '資料庫尚未套用評論送點數（095），請先完成升級', 503);
    throw e;
  } finally { c.release(); }
}

/** Only one enabled automatic (推薦好友 / 商品評論) campaign of each kind may overlap, or it would be unclear which one is given. */
async function assertSingleAuto(c, v, id) {
  if (v.autoIssue === 'none' || v.autoIssue === 'event' || !v.isEnabled) return;
  const [[other]] = await c.query('SELECT name FROM point_campaigns WHERE auto_issue=? AND is_enabled=1 AND deleted_at IS NULL AND id<>? AND ends_at>? AND starts_at<? LIMIT 1',
    [v.autoIssue, id || 0, sqlDate(v.startsAt), sqlDate(v.endsAt)]);
  if (other) V.fail('POINT_CAMPAIGN_AUTO_TAKEN', `同一期間已有啟用中的${AUTO_LABEL[v.autoIssue]}點數活動「${other.name}」，請先停用或錯開期間`, 409);
}

async function create(pool, adminId, body = {}) {
  const v = input(body);
  return transaction(pool, async (c) => {
    await assertSingleAuto(c, v, null);
    const [r] = await c.query(`INSERT INTO point_campaigns(name,campaign_tag,auto_issue,points,starts_at,ends_at,is_enabled,created_by,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [v.name, v.campaignTag, v.autoIssue, v.points, sqlDate(v.startsAt), sqlDate(v.endsAt), v.isEnabled ? 1 : 0, adminId ?? null]);
    return { id: String(r.insertId) };
  });
}

async function update(pool, id, body = {}) {
  if (!ID.test(String(id))) bad('點數活動編號不正確');
  if (!/^[1-9]\d{0,18}$/.test(String(body.version ?? ''))) bad('版本不正確，請重新整理後再試');
  const v = input(body);
  return transaction(pool, async (c) => {
    const [[row]] = await c.query(`SELECT ${COLS} FROM point_campaigns p WHERE p.id=? AND p.deleted_at IS NULL FOR UPDATE`, [id]);
    if (!row) V.fail('POINT_CAMPAIGN_NOT_FOUND', '找不到這個點數活動', 404);
    if (v.autoIssue !== row.auto_issue) {
      const [[n]] = await c.query('SELECT COUNT(*) AS n FROM point_campaign_grants WHERE campaign_id=?', [id]);
      const [[s]] = await c.query('SELECT COUNT(*) AS n FROM surveys WHERE reward_point_campaign_id=?', [id]);
      if (Number(n.n) || Number(s.n)) V.fail('POINT_CAMPAIGN_KIND_LOCKED', '已發放過或有問卷使用中的點數活動不能修改發放方式；可以停用後另建一個', 409);
    }
    await assertSingleAuto(c, v, id);
    const [r] = await c.query(`UPDATE point_campaigns SET name=?,campaign_tag=?,auto_issue=?,points=?,starts_at=?,ends_at=?,is_enabled=?,version=version+1,updated_at=UTC_TIMESTAMP(3)
WHERE id=? AND version=? AND deleted_at IS NULL`, [v.name, v.campaignTag, v.autoIssue, v.points, sqlDate(v.startsAt), sqlDate(v.endsAt), v.isEnabled ? 1 : 0, id, String(body.version)]);
    if (r.affectedRows !== 1) V.fail('POINT_CAMPAIGN_VERSION', '點數活動已有變更，請重新整理後再試', 409);
    return { id: String(id) };
  });
}

/** Deletes a switched-off campaign from 後台. Its row and grants stay (members keep their points). */
async function remove(pool, id, version) {
  if (!ID.test(String(id))) bad('點數活動編號不正確');
  if (!/^[1-9]\d{0,18}$/.test(String(version ?? ''))) bad('版本不正確，請重新整理後再試');
  return transaction(pool, async (c) => {
    const [[row]] = await c.query('SELECT is_enabled,CAST(version AS CHAR) AS version FROM point_campaigns WHERE id=? AND deleted_at IS NULL FOR UPDATE', [id]);
    if (!row) V.fail('POINT_CAMPAIGN_NOT_FOUND', '找不到這個點數活動', 404);
    if (row.version !== String(version)) V.fail('POINT_CAMPAIGN_VERSION', '點數活動已有變更，請重新整理後再試', 409);
    if (Number(row.is_enabled)) V.fail('POINT_CAMPAIGN_ENABLED', '請先停用點數活動再刪除', 409);
    const [[s]] = await c.query('SELECT title FROM surveys WHERE reward_point_campaign_id=? LIMIT 1', [id]);
    if (s) V.fail('POINT_CAMPAIGN_IN_USE', `問卷「${s.title}」使用這個點數活動作為獎勵，請先在問卷改掉`, 409);
    await c.query('UPDATE point_campaigns SET deleted_at=UTC_TIMESTAMP(3),version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?', [id]);
    return { deleted: true };
  });
}

/**
 * Gives a campaign's points to a member for the event `key` (manual:<campaign>:<member>, survey:<response>,
 * referral:<referee>, referral_welcome:<referee>, review_rating:<review>, review_text:<review>), in the caller's transaction. False when that event already gave them.
 */
async function give(c, { campaign, userId, source, key, now = new Date(), by = null, notifyName = false }) {
  if (!Object.hasOwn(SOURCE_KIND, source)) throw Error('unknown point campaign source');
  try {
    await c.query('INSERT INTO point_campaign_grants(campaign_id,user_id,grant_key,source,points,granted_by,created_at) VALUES(?,?,?,?,?,?,?)',
      [campaign.id, userId, key, source, Number(campaign.points), by, sqlDate(now)]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return false;
    throw e;
  }
  await PR.grant(c, { userId, points: Number(campaign.points), kind: SOURCE_KIND[source], ref: key, now, label: notifyName ? campaign.name : undefined });
  return true;
}

/** The enabled campaign of a kind running at `now` (the newest), or null (also before 094). */
async function autoCampaign(c, kind, now = new Date()) {
  const at = sqlDate(now);
  try {
    const [[r]] = await c.query(`SELECT ${COLS} FROM point_campaigns p WHERE p.auto_issue=? AND p.is_enabled=1 AND p.deleted_at IS NULL AND p.starts_at<=? AND p.ends_at>?
ORDER BY p.id DESC LIMIT 1`, [kind, at, at]);
    return r || null;
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

/** A 問卷獎勵 campaign by id (for a 問卷): enabled and not deleted; with `now`, only while it runs. Null otherwise. */
async function eventCampaign(c, id, now = null) {
  if (id == null || !ID.test(String(id))) return null;
  try {
    const [[r]] = await c.query(`SELECT ${COLS} FROM point_campaigns p WHERE p.id=? AND p.auto_issue='event' AND p.is_enabled=1 AND p.deleted_at IS NULL`, [String(id)]);
    if (!r) return null;
    if (now && !(new Date(iso(r.starts_at)) <= now && now < new Date(iso(r.ends_at)))) return null;
    return r;
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

/** The 問卷獎勵 campaigns a 問卷 can pick (enabled, not ended); null before 094. */
async function eventOptions(c, now = new Date()) {
  try {
    const [rows] = await c.query(`SELECT ${COLS} FROM point_campaigns p WHERE p.auto_issue='event' AND p.is_enabled=1 AND p.deleted_at IS NULL AND p.ends_at>?
ORDER BY p.id DESC LIMIT 100`, [sqlDate(now)]);
    return rows.map((r) => ({ id: r.id, name: r.name, points: Number(r.points), endsAt: iso(r.ends_at) }));
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

/** 後台 發放 of a 手動發放 campaign: { emails } (up to 200) or { tier } (that 會員等級 and up). Once per member. */
async function issue(pool, adminId, id, body = {}, now = new Date()) {
  if (!ID.test(String(id))) bad('點數活動編號不正確');
  let emails = null, tiers = null;
  if (body.tier !== undefined) {
    const Tiers = require('./member-tiers');
    if (!Tiers.TIERS.includes(body.tier)) bad('請選擇會員等級');
    tiers = Tiers.TIERS.filter((t) => Tiers.reaches(t, body.tier));
  } else {
    const list = typeof body.emails === 'string' ? body.emails.split(/[\s,;，、]+/).map((x) => x.trim().toLowerCase()).filter(Boolean) : [];
    emails = [...new Set(list)];
    if (!emails.length) bad('請輸入會員 Email');
    if (emails.length > 200) bad('一次最多發給 200 位會員');
  }
  return transaction(pool, async (c) => {
    const [[campaign]] = await c.query(`SELECT ${COLS} FROM point_campaigns p WHERE p.id=? AND p.deleted_at IS NULL`, [id]);
    if (!campaign) V.fail('POINT_CAMPAIGN_NOT_FOUND', '找不到這個點數活動', 404);
    if (campaign.auto_issue !== 'none') V.fail('POINT_CAMPAIGN_NOT_MANUAL', '只有「手動發放」的點數活動可以從這裡發放', 409);
    if (!Number(campaign.is_enabled)) V.fail('POINT_CAMPAIGN_DISABLED', '這個點數活動已停用，請先啟用', 409);
    if (!(new Date(iso(campaign.starts_at)) <= now && now < new Date(iso(campaign.ends_at)))) V.fail('POINT_CAMPAIGN_OUT_OF_PERIOD', '不在活動期間內，請先修改活動期間', 409);
    let users, notFound = [];
    if (tiers) {
      try {
        [users] = await c.query(`SELECT u.id FROM users u WHERE u.tier IN (?) AND ${MEMBERS} ORDER BY u.id LIMIT ?`, [tiers, TIER_MAX + 1]);
      } catch (e) {
        if (e.code === 'ER_BAD_FIELD_ERROR') V.fail('POINT_CAMPAIGN_SCHEMA_MISSING', '資料庫尚未套用 084（會員等級）', 503);
        throw e;
      }
      if (users.length > TIER_MAX) V.fail('POINT_CAMPAIGN_TIER_TOO_MANY', `這個等級超過 ${TIER_MAX.toLocaleString('en-US')} 位會員，請改用 Email 分批發放`, 409);
    } else {
      const [found] = await c.query(`SELECT u.id,u.email_canonical AS email FROM users u WHERE u.email_canonical IN (?) AND ${MEMBERS}`, [emails]);
      const known = new Set(found.map((u) => u.email));
      notFound = emails.filter((e) => !known.has(e));
      users = found;
    }
    let given = 0, already = 0;
    for (const u of users) {
      if (await give(c, { campaign, userId: u.id, source: 'manual', key: `manual:${id}:${u.id}`, now, by: adminId, notifyName: true })) given++;
      else already++;
    }
    return { given, already, notFound };
  });
}

/** 發放紀錄: grants of a campaign (newest first) and the totals. */
async function grants(pool, id, page = 1) {
  if (!ID.test(String(id))) bad('點數活動編號不正確');
  const p = Math.max(1, Math.min(1000, Number.parseInt(page, 10) || 1));
  try {
    const [rows] = await pool.query(`SELECT g.source,g.points,${utc('g.created_at', 'created_at')},u.email,u.name FROM point_campaign_grants g JOIN users u ON u.id=g.user_id
WHERE g.campaign_id=? ORDER BY g.id DESC LIMIT ? OFFSET ?`, [id, PAGE + 1, (p - 1) * PAGE]);
    const [[t]] = await pool.query('SELECT COUNT(*) AS n,COALESCE(SUM(points),0) AS points FROM point_campaign_grants WHERE campaign_id=?', [id]);
    return {
      page: p, more: rows.length > PAGE, granted: Number(t.n), grantedPoints: Number(t.points),
      items: rows.slice(0, PAGE).map((r) => ({ source: r.source, points: Number(r.points), createdAt: iso(r.created_at), email: r.email, name: r.name || null })),
    };
  } catch (e) {
    if (missing(e)) notReady();
    throw e;
  }
}

module.exports = { AUTO, AUTO_LABEL, OPEN_END, input, adminList, create, update, remove, give, autoCampaign, eventCampaign, eventOptions, issue, grants, missing };
