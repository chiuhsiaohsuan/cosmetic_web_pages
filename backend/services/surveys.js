'use strict';
/**
 * 問卷 (schema 088), built in 後台 › 問卷: 療程體驗, 商品使用心得, 滿意度調查, 活動回饋 ...
 * - A survey is answered through a member's own invitation link (/survey/i/<token>, no sign-in needed, also from LINE)
 *   or the survey's 公開連結 (/survey/<code>; audience 'anyone' lets people without an account answer).
 * - Invitations are made by the commerce worker (trigger service_session / order_completed, delay_hours after the
 *   event) or by 後台 › 發送問卷 (members picked by tier, 得知管道, purchases, LINE). Each one is in-app, and on LINE
 *   when the survey's line_push is on.
 * - A member who answers gets the survey's reward coupon (if any), once per answer.
 * - Once answers exist, a question keeps its type and its options (they can be reworded or hidden); a removed question
 *   is hidden, so 問卷結果 still shows what was answered.
 * Before 088 is applied every call here says the database is not updated.
 */
const crypto = require('crypto');
const P = require('./commerce-policy');

const TYPES = Object.freeze(['section', 'single', 'multi', 'dropdown', 'text', 'textarea', 'number', 'date', 'rating', 'nps']);
const CHOICE = Object.freeze(['single', 'multi', 'dropdown']);
const TYPE_LABELS = Object.freeze({ section: '分類標題', single: '單選題', multi: '複選題', dropdown: '下拉選單', text: '單行文字',
  textarea: '多行文字', number: '數字題', date: '日期題', rating: '星級評分', nps: '推薦分數' });
const TRIGGERS = Object.freeze(['none', 'service_session', 'order_completed']);
const LIMITS = Object.freeze({ title: 100, intro: 1000, thanks: 300, question: 200, help: 500, option: 100, options: 30, questions: 60,
  text: 200, textarea: 1000, other: 200 });
const DAY = 86400000, HOUR = 3600000, LOOKBACK_DAYS = 7, RUN_LIMIT = 100, SEND_MAX = 5000, PAGE = 50;
const ID = /^[1-9][0-9]{0,18}$/;
const TOKEN = /^[a-f0-9]{32}$/, CODE = /^[A-Za-z0-9]{12}$/, OPTION = /^o[1-9][0-9]{0,3}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const MEMBER = "u.role='member' AND u.status='active' AND u.is_deleted=0";
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const fail = (code, message, status = 400, extra = {}) => { const e = new Error(message); Object.assign(e, { code, status }, extra); throw e; };
const notReady = () => fail('SURVEY_SCHEMA_MISSING', '資料庫尚未套用 088（問卷）', 503);
const iso = (v) => (v == null ? null : P.fromSql(v));
/** A datetime column as a UTC string (the pool returns Date objects otherwise). */
const D = (col, as) => `DATE_FORMAT(${col},'%Y-%m-%d %H:%i:%s.%f') AS ${as}`;
const json = (v) => (v == null ? null : typeof v === 'string' ? JSON.parse(v) : v);
const newCode = () => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; return Array.from(crypto.randomBytes(12), (b) => a[b % a.length]).join(''); };
const newToken = () => crypto.randomBytes(16).toString('hex');
async function guard(work) { try { return await work(); } catch (e) { if (missing(e)) notReady(); throw e; } }
async function transaction(pool, work) {
  if (typeof pool.getConnection !== 'function') return work(pool);
  const c = await pool.getConnection();
  try { await c.beginTransaction(); const r = await work(c); await c.commit(); return r; }
  catch (e) { try { await c.rollback(); } catch { /* keep the first error */ } throw e; }
  finally { c.release(); }
}

// ---------- 後台: 問卷設計 ----------

function text(v, label, max, { required = false, multiline = false } = {}) {
  if (v == null || v === '') { if (required) fail('SURVEY_INPUT_INVALID', `請填寫${label}`); return null; }
  if (typeof v !== 'string') fail('SURVEY_INPUT_INVALID', `${label}不正確`);
  const s = multiline ? v.replace(/\r\n/g, '\n').trim() : v.trim();
  if (!s) { if (required) fail('SURVEY_INPUT_INVALID', `請填寫${label}`); return null; }
  if (s.length > max || CONTROL.test(s) || (!multiline && /\n/.test(s))) fail('SURVEY_INPUT_INVALID', `${label}最多 ${max} 字`);
  return s;
}
function whole(v, label, min, max) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isInteger(n) || n < min || n > max) fail('SURVEY_INPUT_INVALID', `${label}須為 ${min} 到 ${max} 的整數`);
  return n;
}
const optionalNumber = (v, label) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e9) fail('SURVEY_INPUT_INVALID', `${label}不正確`);
  return n;
};

/** One question from the editor: {id?, type, title, help, required, config}. */
function question(q, i) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) fail('SURVEY_INPUT_INVALID', `第 ${i + 1} 題資料不正確`);
  if (!TYPES.includes(q.type)) fail('SURVEY_INPUT_INVALID', `第 ${i + 1} 題的題型不正確`);
  const at = `第 ${i + 1} 題`;
  const out = { id: q.id == null || q.id === '' ? null : String(q.id), type: q.type, title: text(q.title, `${at}的題目`, LIMITS.question, { required: true }),
    help: text(q.help, `${at}的說明`, LIMITS.help, { multiline: true }), required: q.type !== 'section' && q.required === true, config: null };
  if (out.id != null && !ID.test(out.id)) fail('SURVEY_INPUT_INVALID', `${at}資料不正確`);
  const c = q.config && typeof q.config === 'object' && !Array.isArray(q.config) ? q.config : {};
  if (CHOICE.includes(q.type)) {
    const list = Array.isArray(c.options) ? c.options : [];
    if (list.length > LIMITS.options) fail('SURVEY_INPUT_INVALID', `${at}最多 ${LIMITS.options} 個選項`);
    const options = list.map((o, k) => ({ id: o && o.id != null && o.id !== '' ? String(o.id) : null,
      label: text(o?.label, `${at}的第 ${k + 1} 個選項`, LIMITS.option, { required: true }), hidden: o?.hidden === true }));
    for (const o of options) if (o.id != null && !OPTION.test(o.id)) fail('SURVEY_INPUT_INVALID', `${at}的選項資料不正確`);
    const ids = options.map((o) => o.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) fail('SURVEY_INPUT_INVALID', `${at}的選項資料不正確`);
    if (options.filter((o) => !o.hidden).length + (c.allowOther === true ? 1 : 0) < 2) fail('SURVEY_INPUT_INVALID', `${at}至少要有 2 個選項`);
    out.config = { options, allowOther: c.allowOther === true };
  } else if (q.type === 'text') {
    out.config = { format: ['email', 'phone'].includes(c.format) ? c.format : 'plain' };
  } else if (q.type === 'number') {
    const min = optionalNumber(c.min, `${at}的最小值`), max = optionalNumber(c.max, `${at}的最大值`);
    if (min != null && max != null && min > max) fail('SURVEY_INPUT_INVALID', `${at}的最小值不能大於最大值`);
    out.config = { min, max };
  } else if (q.type === 'rating' || q.type === 'nps') {
    out.config = { low: text(c.low, `${at}的最低分說明`, 20), high: text(c.high, `${at}的最高分說明`, 20) };
  }
  return out;
}

/** The editor's survey: settings and questions. */
function surveyInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('SURVEY_INPUT_INVALID', '問卷資料不正確');
  const s = {
    title: text(body.title, '問卷名稱', LIMITS.title, { required: true }),
    intro: text(body.intro, '問卷說明', LIMITS.intro, { multiline: true }),
    thanks: text(body.thanks, '完成後的感謝語', LIMITS.thanks, { multiline: true }),
    audience: body.audience === 'anyone' ? 'anyone' : 'members',
    triggerKind: TRIGGERS.includes(body.triggerKind) ? body.triggerKind : 'none',
    triggerScope: body.triggerScope === 'products' ? 'products' : 'all',
    delayHours: whole(body.delayHours ?? 3, '發送時間', 0, 720),
    openDays: whole(body.openDays ?? 30, '填寫期限', 1, 180),
    linePush: body.linePush === true,
    rewardCouponId: body.rewardCouponId == null || body.rewardCouponId === '' ? null : String(body.rewardCouponId),
    // 點數活動 (094): a 活動獎勵 campaign; null / '' = none.
    rewardPointCampaignId: body.rewardPointCampaignId == null || body.rewardPointCampaignId === '' ? null : String(body.rewardPointCampaignId),
    onePerMember: body.onePerMember !== false,
  };
  if (s.rewardCouponId != null && !ID.test(s.rewardCouponId)) fail('SURVEY_INPUT_INVALID', '獎勵優惠券不正確');
  if (s.rewardPointCampaignId != null && !ID.test(s.rewardPointCampaignId)) fail('SURVEY_INPUT_INVALID', '獎勵點數活動不正確');
  const products = Array.isArray(body.triggerProducts) ? [...new Set(body.triggerProducts.map(String))] : [];
  if (products.some((p) => !ID.test(p)) || products.length > 200) fail('SURVEY_INPUT_INVALID', '指定商品資料不正確');
  s.triggerProducts = s.triggerKind === 'none' || s.triggerScope === 'all' ? [] : products;
  if (s.triggerKind !== 'none' && s.triggerScope === 'products' && !s.triggerProducts.length) fail('SURVEY_INPUT_INVALID', '請選擇要發送問卷的商品或療程');
  const qs = Array.isArray(body.questions) ? body.questions : [];
  if (qs.length > LIMITS.questions) fail('SURVEY_INPUT_INVALID', `一份問卷最多 ${LIMITS.questions} 題`);
  s.questions = qs.map(question);
  const ids = s.questions.map((q) => q.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) fail('SURVEY_INPUT_INVALID', '題目資料不正確');
  return s;
}

const SURVEY_COLS = `CAST(s.id AS CHAR) AS id,s.seed_key AS seedKey,s.title,s.intro,s.thanks,s.status,s.audience,s.public_code AS publicCode,s.trigger_kind AS triggerKind,
s.trigger_scope AS triggerScope,s.delay_hours AS delayHours,s.open_days AS openDays,s.line_push AS linePush,CAST(s.reward_coupon_id AS CHAR) AS rewardCouponId,
s.one_per_member AS onePerMember,CAST(s.version AS CHAR) AS version,${D('s.created_at', 'createdAt')},${D('s.updated_at', 'updatedAt')}`;
// 點數活動 (094): before it there is no reward_point_campaign_id column, and the site account cannot read point_campaigns
// (remembered once seen). rewardPoints is what the chosen 活動獎勵 gives now (null when it is off or outside its period).
let pointsColumn = false;
async function pointsReady(c) {
  if (pointsColumn) return true;
  try { await c.query('SELECT s.reward_point_campaign_id,p.points FROM surveys s,point_campaigns p LIMIT 0'); pointsColumn = true; }
  catch (e) { if (!require('./point-campaigns').missing(e)) throw e; }
  return pointsColumn;
}
const POINTS_NOW = `(SELECT pc.points FROM point_campaigns pc WHERE pc.id=s.reward_point_campaign_id AND pc.auto_issue='event' AND pc.is_enabled=1 AND pc.deleted_at IS NULL
AND pc.starts_at<=UTC_TIMESTAMP(3) AND pc.ends_at>UTC_TIMESTAMP(3))`;
const cols = async (c) => SURVEY_COLS + ((await pointsReady(c)) ? `,CAST(s.reward_point_campaign_id AS CHAR) AS rewardPointCampaignId,${POINTS_NOW} AS rewardPoints` : ',NULL AS rewardPointCampaignId,NULL AS rewardPoints');
const surveyOut = (r) => ({ id: r.id, builtIn: r.seedKey === 'service_experience', title: r.title, intro: r.intro, thanks: r.thanks, status: r.status, audience: r.audience,
  publicCode: r.publicCode, triggerKind: r.triggerKind, triggerScope: r.triggerScope, delayHours: Number(r.delayHours), openDays: Number(r.openDays),
  linePush: !!Number(r.linePush), rewardCouponId: r.rewardCouponId || null, rewardPointCampaignId: r.rewardPointCampaignId || null, rewardPoints: r.rewardPoints == null ? null : Number(r.rewardPoints), onePerMember: !!Number(r.onePerMember), version: r.version,
  createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt) });
const questionOut = (r) => ({ id: String(r.id), type: r.type, title: r.title, help: r.help, required: !!Number(r.required), config: json(r.config), hidden: !!Number(r.hidden) });

async function questionsOf(c, surveyId, { visible = false } = {}) {
  const [rows] = await c.query(`SELECT id,type,title,help,required,config,hidden FROM survey_questions WHERE survey_id=?${visible ? ' AND hidden=0' : ''} ORDER BY position,id`, [surveyId]);
  return rows.map(questionOut);
}
async function answeredCount(c, surveyId) {
  const [[r]] = await c.query('SELECT COUNT(*) AS n FROM survey_responses WHERE survey_id=?', [surveyId]);
  return Number(r.n);
}

/** 後台 › 問卷: every survey with its counts (newest first). */
async function adminList(pool) {
  return guard(async () => {
    const [rows] = await pool.query(`SELECT ${await cols(pool)},(SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id=s.id AND q.hidden=0 AND q.type<>'section') AS questions,
  (SELECT COUNT(*) FROM survey_invitations i WHERE i.survey_id=s.id) AS invited,(SELECT COUNT(*) FROM survey_invitations i WHERE i.survey_id=s.id AND i.response_id IS NOT NULL) AS invitedAnswered,
  (SELECT COUNT(*) FROM survey_responses r WHERE r.survey_id=s.id) AS responses,(SELECT ${D('MAX(r.submitted_at)', 'x')} FROM survey_responses r WHERE r.survey_id=s.id) AS lastAnswer
FROM surveys s ORDER BY s.status='closed',s.id DESC LIMIT 200`);
    return { items: rows.map((r) => ({ ...surveyOut(r), questions: Number(r.questions), invited: Number(r.invited), responses: Number(r.responses),
      responseRate: Number(r.invited) ? Math.round((Number(r.invitedAnswered) / Number(r.invited)) * 1000) / 10 : null, lastAnswerAt: iso(r.lastAnswer) })) };
  });
}

/** What the editor can pick: treatments and goods (for 自動發送), reward coupons. */
async function editorOptions(c) {
  const [products] = await c.query(`SELECT CAST(p.id AS CHAR) AS id,p.name,f.product_kind AS kind,p.status FROM products p JOIN product_families f ON f.id=p.family_id
ORDER BY f.product_kind='service' DESC,p.status='active' DESC,p.id DESC LIMIT 500`);
  return {
    treatments: products.filter((p) => p.kind === 'service').map((p) => ({ id: p.id, name: p.name, active: p.status === 'active' })),
    goods: products.filter((p) => p.kind !== 'service').map((p) => ({ id: p.id, name: p.name, active: p.status === 'active' })),
    coupons: await require('./coupons').rewardOptions(c),
    // 點數活動 (094) a survey can give; null before 094.
    pointCampaigns: (await pointsReady(c)) ? await require('./point-campaigns').eventOptions(c) : null,
  };
}

/** One survey for the editor: settings, questions (hidden ones too), chosen products, whether it has answers. */
async function adminGet(pool, id) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  return guard(async () => {
    const [[r]] = await pool.query(`SELECT ${await cols(pool)} FROM surveys s WHERE s.id=?`, [String(id)]);
    if (!r) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    const [products] = await pool.query('SELECT CAST(product_id AS CHAR) AS id FROM survey_trigger_products WHERE survey_id=? ORDER BY product_id', [String(id)]);
    return { survey: { ...surveyOut(r), triggerProducts: products.map((p) => p.id), questions: await questionsOf(pool, String(id)),
      responses: await answeredCount(pool, String(id)) }, options: await editorOptions(pool) };
  });
}

/** Checks that the reward coupon and the chosen products exist. */
async function checkRefs(c, s) {
  if (s.rewardCouponId && !(await require('./coupons').rewardCoupon(c, s.rewardCouponId)))
    fail('SURVEY_INPUT_INVALID', '獎勵優惠券須為啟用中、由後台發放的會員優惠券');
  if (s.rewardPointCampaignId && !(await require('./point-campaigns').eventCampaign(c, s.rewardPointCampaignId)))
    fail('SURVEY_INPUT_INVALID', '獎勵點數須為啟用中、發放方式為「活動獎勵」的點數活動');
  if (s.triggerProducts.length) {
    const kind = s.triggerKind === 'service_session' ? "f.product_kind='service'" : "f.product_kind<>'service'";
    const [[n]] = await c.query(`SELECT COUNT(*) AS n FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id IN (?) AND ${kind}`, [s.triggerProducts]);
    if (Number(n.n) !== s.triggerProducts.length) fail('SURVEY_INPUT_INVALID', s.triggerKind === 'service_session' ? '請選擇療程' : '請選擇商品');
  }
}

/** Writes the questions. With answers in: a kept question keeps its type and options, a removed one is hidden. */
async function writeQuestions(c, surveyId, questions, answered) {
  const old = new Map((await questionsOf(c, surveyId)).map((q) => [q.id, q]));
  const seen = new Set();
  let position = 0;
  for (const q of questions) {
    position++;
    const before = q.id ? old.get(q.id) : null;
    if (q.id && !before) fail('SURVEY_INPUT_INVALID', `第 ${position} 題已不存在，請重新整理`, 409);
    if (before && answered && before.type !== q.type) fail('SURVEY_QUESTION_LOCKED', `「${before.title}」已有人回答，不能改變題型；可以停用後新增一題`, 409);
    if (q.config?.options) {
      const prior = before?.config?.options || [];
      let next = Math.max(0, ...prior.map((o) => Number(o.id.slice(1))), ...q.config.options.map((o) => (o.id ? Number(o.id.slice(1)) : 0)));
      for (const o of q.config.options) {
        if (!o.id) o.id = 'o' + ++next;
        else if (!prior.some((p) => p.id === o.id)) fail('SURVEY_INPUT_INVALID', `第 ${position} 題的選項已不存在，請重新整理`, 409);
      }
      // With answers in, an option that was answered is never dropped: it comes back hidden.
      if (answered) for (const p of prior) if (!q.config.options.some((o) => o.id === p.id)) q.config.options.push({ ...p, hidden: true });
    }
    const cfg = q.config ? JSON.stringify(q.config) : null;
    if (before) {
      seen.add(q.id);
      await c.query('UPDATE survey_questions SET position=?,type=?,title=?,help=?,required=?,config=?,hidden=0,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND survey_id=?',
        [position, q.type, q.title, q.help, q.required ? 1 : 0, cfg, q.id, surveyId]);
    } else {
      await c.query('INSERT INTO survey_questions(survey_id,position,type,title,help,required,config,created_at,updated_at) VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))',
        [surveyId, position, q.type, q.title, q.help, q.required ? 1 : 0, cfg]);
    }
  }
  for (const id of old.keys()) {
    if (seen.has(id)) continue;
    if (answered) await c.query('UPDATE survey_questions SET hidden=1,required=0,position=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?', [++position, id]);
    else await c.query('DELETE FROM survey_questions WHERE id=?', [id]);
  }
}

async function writeProducts(c, surveyId, products) {
  await c.query('DELETE FROM survey_trigger_products WHERE survey_id=?', [surveyId]);
  if (products.length) await c.query('INSERT INTO survey_trigger_products(survey_id,product_id) VALUES ?', [products.map((p) => [surveyId, p])]);
}

/** 點數活動 (094). Before 094 only "none" can be saved. */
async function writePoints(c, surveyId, campaignId) {
  if (!(await pointsReady(c))) { if (campaignId) fail('SURVEY_POINTS_NOT_READY', '資料庫尚未套用點數活動（094），請先完成升級', 409); return; }
  await c.query('UPDATE surveys SET reward_point_campaign_id=? WHERE id=?', [campaignId, surveyId]);
}

/** A new survey (a draft). */
async function create(pool, actorId, body) {
  const s = surveyInput(body);
  return guard(() => transaction(pool, async (c) => {
    await checkRefs(c, s);
    const [r] = await c.query(`INSERT INTO surveys(title,intro,thanks,status,audience,public_code,trigger_kind,trigger_scope,delay_hours,open_days,line_push,reward_coupon_id,one_per_member,created_by,updated_by,created_at,updated_at)
VALUES(?,?,?,'draft',?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [s.title, s.intro, s.thanks, s.audience, newCode(), s.triggerKind, s.triggerScope, s.delayHours,
      s.openDays, s.linePush ? 1 : 0, s.rewardCouponId, s.onePerMember ? 1 : 0, actorId, actorId]);
    const id = String(r.insertId);
    await writeQuestions(c, id, s.questions, false);
    await writeProducts(c, id, s.triggerProducts);
    await writePoints(c, id, s.rewardPointCampaignId);
    return { id };
  }));
}

/** Saves the editor (expectedVersion guards against two people editing at once). */
async function update(pool, actorId, id, body) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  const s = surveyInput(body);
  await guard(() => transaction(pool, async (c) => {
    const [[row]] = await c.query('SELECT status,version FROM surveys WHERE id=? FOR UPDATE', [String(id)]);
    if (!row) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    if (String(row.version) !== String(body.expectedVersion ?? '')) fail('SURVEY_VERSION_CONFLICT', '問卷已被變更，請重新整理後再試', 409);
    if (row.status === 'open' && !s.questions.some((q) => q.type !== 'section')) fail('SURVEY_INPUT_INVALID', '開放中的問卷至少要有 1 題');
    await checkRefs(c, s);
    await writeQuestions(c, String(id), s.questions, (await answeredCount(c, String(id))) > 0);
    await writeProducts(c, String(id), s.triggerProducts);
    await c.query(`UPDATE surveys SET title=?,intro=?,thanks=?,audience=?,trigger_kind=?,trigger_scope=?,delay_hours=?,open_days=?,line_push=?,reward_coupon_id=?,one_per_member=?,
version=version+1,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [s.title, s.intro, s.thanks, s.audience, s.triggerKind, s.triggerScope, s.delayHours, s.openDays,
      s.linePush ? 1 : 0, s.rewardCouponId, s.onePerMember ? 1 : 0, actorId, String(id)]);
    await writePoints(c, String(id), s.rewardPointCampaignId);
  }));
  return adminGet(pool, id);
}

/** 發布 (open), 結束 (closed) or back to 草稿 (only without answers or invitations). */
async function setStatus(pool, actorId, id, body = {}) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  if (!['draft', 'open', 'closed'].includes(body.status)) fail('SURVEY_INPUT_INVALID', '問卷狀態不正確');
  await guard(() => transaction(pool, async (c) => {
    const [[row]] = await c.query('SELECT version FROM surveys WHERE id=? FOR UPDATE', [String(id)]);
    if (!row) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    if (String(row.version) !== String(body.expectedVersion ?? '')) fail('SURVEY_VERSION_CONFLICT', '問卷已被變更，請重新整理後再試', 409);
    if (body.status === 'open' && !(await questionsOf(c, String(id), { visible: true })).some((q) => q.type !== 'section')) fail('SURVEY_INPUT_INVALID', '請先新增至少 1 題再發布');
    if (body.status === 'draft') {
      const [[n]] = await c.query('SELECT (SELECT COUNT(*) FROM survey_responses WHERE survey_id=?)+(SELECT COUNT(*) FROM survey_invitations WHERE survey_id=?) AS n', [String(id), String(id)]);
      if (Number(n.n)) fail('SURVEY_STATUS_INVALID', '已發送或已有人填寫的問卷不能改回草稿，可以結束問卷', 409);
    }
    await c.query('UPDATE surveys SET status=?,version=version+1,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?', [body.status, actorId, String(id)]);
  }));
  return adminGet(pool, id);
}

/** A copy as a new draft (questions and settings; no answers). */
async function duplicate(pool, actorId, id) {
  const { survey } = await adminGet(pool, id);
  return create(pool, actorId, { ...survey, title: (survey.title + '（複製）').slice(0, LIMITS.title),
    questions: survey.questions.filter((q) => !q.hidden).map((q) => ({ ...q, id: null, config: q.config?.options
      ? { ...q.config, options: q.config.options.filter((o) => !o.hidden).map((o) => ({ label: o.label })) } : q.config })) });
}

/** Deletes a survey nobody was sent or answered (the built-in 療程體驗問卷 is kept). */
async function remove(pool, id) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  return guard(() => transaction(pool, async (c) => {
    const [[row]] = await c.query('SELECT seed_key FROM surveys WHERE id=? FOR UPDATE', [String(id)]);
    if (!row) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    if (row.seed_key) fail('SURVEY_BUILT_IN', '內建的療程體驗問卷不能刪除，可以結束問卷', 409);
    const [[n]] = await c.query('SELECT (SELECT COUNT(*) FROM survey_responses WHERE survey_id=?)+(SELECT COUNT(*) FROM survey_invitations WHERE survey_id=?) AS n', [String(id), String(id)]);
    if (Number(n.n)) fail('SURVEY_IN_USE', '已發送或已有人填寫的問卷不能刪除，可以結束問卷', 409);
    await c.query('DELETE FROM surveys WHERE id=?', [String(id)]);
    return { deleted: true };
  }));
}

// ---------- 邀請 ----------

/** Makes one invitation and its notice; false if this member already has one for the event. */
async function invite(c, survey, { userId, dedupeKey, source, orderId = null, sessionNo = null, productId = null, productName = null, resourceId = null, eventAt = null, now }) {
  const token = newToken();
  const [made] = await c.query(`INSERT IGNORE INTO survey_invitations(survey_id,token,user_id,dedupe_key,source,order_id,session_no,product_id,resource_id,event_at,invited_at,expires_at)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, [survey.id, token, userId, dedupeKey, source, orderId, sessionNo, productId, resourceId, eventAt, P.sqlDate(now),
    P.sqlDate(new Date(now.getTime() + Number(survey.openDays) * DAY))]);
  if (made.affectedRows !== 1) return false;
  await require('./commerce-notifications').enqueue(c, { userId, kind: 'survey_invite', eventKey: `survey:inv:${made.insertId}`,
    details: { surveyTitle: survey.title, productName, about: source === 'order_completed' ? 'goods' : source === 'service_session' ? 'service' : null, token, reward: !!survey.rewardCouponId, ...(survey.rewardPoints ? { rewardPoints: survey.rewardPoints } : {}), line: !!survey.linePush, ...(orderId ? { orderId: String(orderId) } : {}) } });
  return true;
}

/** The worker: invitations for the open surveys sent automatically. {surveyInvites}. */
async function run(c, { now = new Date(), limit = RUN_LIMIT } = {}) {
  const out = { surveyInvites: 0 };
  let surveys;
  try {
    [surveys] = await c.query(`SELECT ${await cols(c)} FROM surveys s WHERE s.status='open' AND s.trigger_kind<>'none' ORDER BY s.id`);
  } catch (e) { if (missing(e)) return out; throw e; }
  for (const raw of surveys) {
    const s = surveyOut(raw);
    const due = P.sqlDate(new Date(now.getTime() - s.delayHours * HOUR));
    const since = P.sqlDate(new Date(Math.max(new Date(s.createdAt).getTime(), now.getTime() - (s.delayHours * HOUR + LOOKBACK_DAYS * DAY))));
    const scoped = s.triggerScope === 'products';
    if (s.triggerKind === 'service_session') {
      const attended = await require('./service-no-shows').attendedOnly(c); // 未到 (扣堂) is not asked
      const [rows] = await c.query(`SELECT CAST(l.order_id AS CHAR) AS orderId,l.session_no AS sessionNo,${D('l.completed_at', 'completedAt')},e.user_id AS userId,
  CAST(e.product_id AS CHAR) AS productId,p.name,CAST(sl.resource_id AS CHAR) AS resourceId
FROM service_session_logs l JOIN service_entitlements e ON e.order_id=l.order_id JOIN users u ON u.id=e.user_id JOIN products p ON p.id=e.product_id
  LEFT JOIN service_schedule_slots sl ON sl.id=l.slot_id
WHERE l.completed_at<=? AND l.completed_at>? AND ${MEMBER}
  ${attended}
  ${scoped ? 'AND EXISTS(SELECT 1 FROM survey_trigger_products t WHERE t.survey_id=? AND t.product_id=e.product_id)' : ''}
  AND NOT EXISTS(SELECT 1 FROM survey_invitations v WHERE v.survey_id=? AND v.dedupe_key=CONCAT('session:',l.order_id,':',l.session_no))
ORDER BY l.completed_at,l.order_id LIMIT ?`, [due, since, ...(scoped ? [s.id] : []), s.id, limit]);
      for (const r of rows) {
        if (await invite(c, s, { userId: r.userId, dedupeKey: `session:${r.orderId}:${Number(r.sessionNo)}`, source: 'service_session', orderId: r.orderId,
          sessionNo: Number(r.sessionNo), productId: r.productId, productName: r.name, resourceId: r.resourceId || null, eventAt: P.sqlDate(P.fromSql(r.completedAt)), now })) out.surveyInvites++;
      }
    } else if (s.triggerKind === 'order_completed') {
      const [rows] = await c.query(`SELECT CAST(o.id AS CHAR) AS orderId,o.user_id AS userId,${D('t.completed_at', 'completedAt')},
  (SELECT MIN(i.product_name_snapshot) FROM order_items i WHERE i.order_id=o.id) AS name,(SELECT COUNT(*) FROM order_items i WHERE i.order_id=o.id) AS items
FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id JOIN users u ON u.id=o.user_id
WHERE t.kind='physical' AND o.order_status='已完成' AND o.payment_method<>'points' AND t.refund_state<>'full' AND t.completed_at<=? AND t.completed_at>? AND ${MEMBER}
  ${scoped ? 'AND EXISTS(SELECT 1 FROM order_items i JOIN survey_trigger_products tp ON tp.product_id=i.product_id AND tp.survey_id=? WHERE i.order_id=o.id)' : ''}
  AND NOT EXISTS(SELECT 1 FROM survey_invitations v WHERE v.survey_id=? AND v.dedupe_key=CONCAT('order:',o.id))
ORDER BY t.completed_at,o.id LIMIT ?`, [due, since, ...(scoped ? [s.id] : []), s.id, limit]);
      for (const r of rows) {
        const name = r.name ? r.name + (Number(r.items) > 1 ? ` 等 ${Number(r.items)} 項商品` : '') : null;
        if (await invite(c, s, { userId: r.userId, dedupeKey: `order:${r.orderId}`, source: 'order_completed', orderId: r.orderId, productName: name,
          eventAt: P.sqlDate(P.fromSql(r.completedAt)), now })) out.surveyInvites++;
      }
    }
  }
  return out;
}

/** The members a 後台 send reaches: {tier, source, buyers: all|buyers|none, lineOnly}. */
function audienceFilter(q = {}) {
  const where = [MEMBER], args = [];
  if (q.tier) { if (!['white', 'blue', 'red'].includes(q.tier)) fail('SURVEY_INPUT_INVALID', '會員等級不正確'); where.push('u.tier=?'); args.push(q.tier); }
  if (q.source) {
    if (q.source === 'none') where.push('u.signup_source IS NULL');
    else { if (!['friend', 'social', 'onsite', 'other'].includes(q.source)) fail('SURVEY_INPUT_INVALID', '得知管道不正確'); where.push('u.signup_source=?'); args.push(q.source); }
  }
  const sale = "SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.payment_status='已付款' AND o.order_status<>'已取消' AND o.payment_method<>'points'";
  if (q.buyers === 'buyers') where.push(`EXISTS(${sale})`);
  else if (q.buyers === 'none') where.push(`NOT EXISTS(${sale})`);
  const line = "EXISTS(SELECT 1 FROM line_bindings b WHERE b.user_id=u.id AND b.line_user_id IS NOT NULL AND b.consent_at IS NOT NULL AND b.notifications_enabled=1 AND b.blocked=0 AND b.friendship_confirmed_at IS NOT NULL)";
  if (q.lineOnly === true || q.lineOnly === 'true') where.push(line);
  return { where: where.join(' AND '), args, line };
}

/** How many members a send would reach (and how many of them get it on LINE). */
async function sendPreview(pool, id, q) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  const f = audienceFilter(q);
  return guard(async () => {
    const [[s]] = await pool.query('SELECT line_push FROM surveys WHERE id=?', [String(id)]);
    if (!s) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    const [[n]] = await pool.query(`SELECT COUNT(*) AS members,SUM(${f.line}) AS line,
  SUM(EXISTS(SELECT 1 FROM survey_invitations v WHERE v.survey_id=? AND v.user_id=u.id AND v.source='manual')) AS already FROM users u WHERE ${f.where}`, [String(id), ...f.args]);
    const members = Number(n.members || 0), already = Number(n.already || 0);
    return { members, already, toSend: members - already, line: Number(s.line_push) ? Number(n.line || 0) : 0, max: SEND_MAX };
  });
}

/** 發送問卷: one invitation per member (a member sent it before is skipped). */
async function send(pool, id, body = {}, { now = new Date() } = {}) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  const f = audienceFilter(body);
  return guard(() => transaction(pool, async (c) => {
    const [[raw]] = await c.query(`SELECT ${await cols(c)} FROM surveys s WHERE s.id=? FOR UPDATE`, [String(id)]);
    if (!raw) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    const s = surveyOut(raw);
    if (s.status !== 'open') fail('SURVEY_NOT_OPEN', '請先發布問卷再發送', 409);
    const [users] = await c.query(`SELECT u.id FROM users u WHERE ${f.where} ORDER BY u.id LIMIT ?`, [...f.args, SEND_MAX + 1]);
    if (users.length > SEND_MAX) fail('SURVEY_SEND_TOO_MANY', `一次最多發送給 ${SEND_MAX.toLocaleString('en-US')} 位會員，請縮小範圍`, 409);
    let sent = 0;
    for (const u of users) if (await invite(c, s, { userId: u.id, dedupeKey: `member:${u.id}`, source: 'manual', now })) sent++;
    return { sent, skipped: users.length - sent };
  }));
}

// ---------- 填寫 ----------

/** The survey behind a link: {by: 'invitation', token} or {by: 'link', code}. */
async function locate(c, ref, { lock = false } = {}) {
  if (ref.by === 'invitation') {
    if (!TOKEN.test(String(ref.token || ''))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    const [[i]] = await c.query(`SELECT CAST(i.id AS CHAR) AS id,CAST(i.survey_id AS CHAR) AS surveyId,i.user_id AS userId,CAST(i.product_id AS CHAR) AS productId,
  CAST(i.resource_id AS CHAR) AS resourceId,i.session_no AS sessionNo,${D('i.expires_at', 'expiresAt')},CAST(i.response_id AS CHAR) AS responseId,p.name AS productName,
  e.sessions_total AS sessionsTotal FROM survey_invitations i LEFT JOIN products p ON p.id=i.product_id LEFT JOIN service_entitlements e ON e.order_id=i.order_id AND i.session_no IS NOT NULL
WHERE i.token=?${lock ? ' FOR UPDATE' : ''}`, [ref.token]);
    if (!i) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    const [[s]] = await c.query(`SELECT ${await cols(c)} FROM surveys s WHERE s.id=?`, [i.surveyId]);
    return { survey: surveyOut(s), invitation: i };
  }
  if (!CODE.test(String(ref.code || ''))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  const [[s]] = await c.query(`SELECT ${await cols(c)} FROM surveys s WHERE s.public_code=?${lock ? ' FOR SHARE' : ''}`, [ref.code]);
  if (!s) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  return { survey: surveyOut(s), invitation: null };
}

const isMember = (user) => user && user.role === 'member' && ID.test(String(user.id));

/**
 * The page to fill in: state open / answered / expired / closed / login (members only, not signed in) and, when open,
 * the questions.
 */
async function form(pool, ref, user, { now = new Date() } = {}) {
  return guard(async () => {
    const { survey: s, invitation: inv } = await locate(pool, ref);
    let state = 'open';
    if (s.status === 'draft') fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    if (inv && inv.responseId) state = 'answered';
    else if (s.status === 'closed') state = 'closed';
    else if (inv && new Date(P.fromSql(inv.expiresAt)) <= now) state = 'expired';
    else if (!inv && s.audience === 'members' && !isMember(user)) state = 'login';
    else if (!inv && isMember(user) && s.onePerMember) {
      const [[done]] = await pool.query('SELECT 1 AS x FROM survey_responses WHERE survey_id=? AND member_once=?', [s.id, String(user.id)]);
      if (done) state = 'answered';
    }
    // A coupon (by name), points, or both.
    let reward = null, couponName = null;
    if (s.rewardCouponId) { const coupon = await require('./coupons').rewardCoupon(pool, s.rewardCouponId); if (coupon) couponName = coupon.name; }
    if (couponName || s.rewardPoints) reward = { name: couponName, points: s.rewardPoints || null };
    return {
      state, title: s.title, intro: s.intro, thanks: s.thanks, audience: s.audience,
      about: inv && inv.productName ? { productName: inv.productName, sessionNo: inv.sessionNo == null ? null : Number(inv.sessionNo),
        sessionsTotal: inv.sessionsTotal == null ? null : Number(inv.sessionsTotal) } : null,
      expiresAt: inv ? iso(inv.expiresAt) : null,
      // The reward goes to members only: on the 公開連結 a visitor is told to sign in for it.
      reward: reward ? { ...reward, needsLogin: !inv && !isMember(user) } : null,
      questions: state === 'open' ? (await questionsOf(pool, s.id, { visible: true })).map((q) => ({ ...q,
        config: q.config?.options ? { ...q.config, options: q.config.options.filter((o) => !o.hidden).map((o) => ({ id: o.id, label: o.label })) } : q.config })) : [],
    };
  });
}

const invalid = (q, message) => fail('SURVEY_ANSWER_INVALID', message, 400, { questionId: q.id });
/** The validated answers {"<question id>": value} for the visible questions. */
function answersFor(questions, body) {
  const given = body && typeof body === 'object' && !Array.isArray(body) && body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : null;
  if (!given) fail('SURVEY_ANSWER_INVALID', '問卷資料不正確');
  const out = {};
  for (const q of questions) {
    if (q.type === 'section') continue;
    const v = given[q.id];
    const empty = v == null || v === '' || (typeof v === 'object' && !Array.isArray(v) && !v.choice && !(Array.isArray(v.choices) && v.choices.length) && !(typeof v.other === 'string' && v.other.trim()));
    if (empty) { if (q.required) fail('SURVEY_ANSWER_REQUIRED', `請回答「${q.title}」`, 400, { questionId: q.id }); continue; }
    const visible = (q.config?.options || []).filter((o) => !o.hidden).map((o) => o.id);
    const other = (o) => {
      if (o == null || o === '') return null;
      if (typeof o !== 'string' || !q.config?.allowOther) invalid(q, `「${q.title}」的答案不正確`);
      const t = o.trim();
      if (t.length > LIMITS.other || CONTROL.test(t)) invalid(q, `「${q.title}」的其他說明最多 ${LIMITS.other} 字`);
      return t || null;
    };
    switch (q.type) {
      case 'single': case 'dropdown': {
        if (typeof v !== 'object' || Array.isArray(v)) invalid(q, `「${q.title}」的答案不正確`);
        if (v.choice === 'other') { const t = other(v.other); if (!t) invalid(q, `請填寫「${q.title}」的其他說明`); out[q.id] = { choice: 'other', other: t }; }
        else { if (!visible.includes(v.choice)) invalid(q, `「${q.title}」的答案不正確`); out[q.id] = { choice: v.choice }; }
        break;
      }
      case 'multi': {
        if (typeof v !== 'object' || Array.isArray(v)) invalid(q, `「${q.title}」的答案不正確`);
        const picked = Array.isArray(v.choices) ? [...new Set(v.choices)] : [];
        if (picked.some((x) => !visible.includes(x))) invalid(q, `「${q.title}」的答案不正確`);
        const t = other(v.other);
        if (!picked.length && !t) { if (q.required) fail('SURVEY_ANSWER_REQUIRED', `請回答「${q.title}」`, 400, { questionId: q.id }); break; }
        out[q.id] = t ? { choices: picked, other: t } : { choices: picked };
        break;
      }
      case 'text': {
        if (typeof v !== 'string') invalid(q, `「${q.title}」的答案不正確`);
        let t = v.trim();
        if (t.length > LIMITS.text || CONTROL.test(t) || /\n/.test(t)) invalid(q, `「${q.title}」最多 ${LIMITS.text} 字`);
        if (q.config?.format === 'email' && !EMAIL.test(t)) invalid(q, `「${q.title}」請填寫正確的 Email`);
        if (q.config?.format === 'phone') { t = t.replace(/[\s-]/g, ''); if (!/^09\d{8}$/.test(t)) invalid(q, `「${q.title}」請填寫 09 開頭的 10 碼手機號碼`); }
        out[q.id] = t;
        break;
      }
      case 'textarea': {
        if (typeof v !== 'string') invalid(q, `「${q.title}」的答案不正確`);
        const t = v.replace(/\r\n/g, '\n').trim();
        if (t.length > LIMITS.textarea || CONTROL.test(t)) invalid(q, `「${q.title}」最多 ${LIMITS.textarea} 字`);
        out[q.id] = t;
        break;
      }
      case 'number': {
        const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d{1,2})?$/.test(v.trim()) ? Number(v.trim()) : NaN;
        if (!Number.isFinite(n) || Math.abs(n) > 1e9) invalid(q, `「${q.title}」請填寫數字`);
        if (q.config?.min != null && n < q.config.min) invalid(q, `「${q.title}」不能小於 ${q.config.min}`);
        if (q.config?.max != null && n > q.config.max) invalid(q, `「${q.title}」不能大於 ${q.config.max}`);
        out[q.id] = n;
        break;
      }
      case 'date': {
        const m = typeof v === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
        const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        if (!m || !d || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3] || +m[1] < 1900 || +m[1] > 2100) invalid(q, `「${q.title}」請選擇正確的日期`);
        out[q.id] = v;
        break;
      }
      case 'rating': case 'nps': {
        const n = Number(v), max = q.type === 'rating' ? 5 : 10, min = q.type === 'rating' ? 1 : 0;
        if (!Number.isInteger(n) || n < min || n > max) invalid(q, `「${q.title}」的分數不正確`);
        out[q.id] = n;
        break;
      }
      default: break;
    }
  }
  return out;
}

// ---------- 低分提醒 (schema 089) ----------
const LOW_MAX = Object.freeze({ rating: 2, nps: 6 });
const SCALE_MAX = Object.freeze({ rating: 5, nps: 10 });
const lowMissing = (e) => e && e.code === 'ER_BAD_FIELD_ERROR';
const lowNotReady = () => fail('SURVEY_LOW_SCHEMA_MISSING', '資料庫尚未套用 089（問卷低分提醒）', 503);
/** The 星級評分 answers of 1–2 and 推薦分數 answers of 0–6, in question order. */
function lowItems(questions, answers) {
  return questions.filter((q) => (q.type === 'rating' || q.type === 'nps') && Number.isInteger(answers[q.id]) && answers[q.id] <= LOW_MAX[q.type])
    .map((q) => ({ questionId: q.id, title: q.title, type: q.type, value: answers[q.id], max: SCALE_MAX[q.type] }));
}
/** One line per low answer, e.g. 「整體滿意度：1 / 5 顆星」. */
const lowText = (items) => items.map((x) => `${x.title}：${x.value} / ${x.max} ${x.type === 'rating' ? '顆星' : '分'}`);

/** Answers a survey (once per invitation; on the 公開連結 once per member when the survey says so). */
async function submit(pool, ref, user, body, { now = new Date() } = {}) {
  return guard(() => transaction(pool, async (c) => {
    const { survey: s, invitation: inv } = await locate(c, ref, { lock: true });
    if (s.status === 'draft') fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    if (inv && inv.responseId) fail('SURVEY_ALREADY_SUBMITTED', '這份問卷已經填寫過了，謝謝您', 409);
    if (s.status !== 'open') fail('SURVEY_CLOSED', '這份問卷已經結束，謝謝您', 409);
    if (inv && new Date(P.fromSql(inv.expiresAt)) <= now) fail('SURVEY_EXPIRED', '這份問卷已超過填寫期限', 409);
    const member = inv ? String(inv.userId) : isMember(user) ? String(user.id) : null;
    if (!inv && s.audience === 'members' && !member) fail('SURVEY_LOGIN_REQUIRED', '請先登入會員再填寫', 401);
    const visible = await questionsOf(c, s.id, { visible: true });
    const answers = answersFor(visible, body);
    const low = lowItems(visible, answers);
    if (!Object.keys(answers).length) fail('SURVEY_ANSWER_REQUIRED', '請至少回答 1 題');
    const once = !inv && member && s.onePerMember ? member : null;
    let r;
    const values = [s.id, inv ? inv.id : null, inv ? 'invitation' : 'link', member, once, inv?.productId || null, inv?.resourceId || null, JSON.stringify(answers), P.sqlDate(now)];
    const insert = (withLow) => c.query(`INSERT INTO survey_responses(survey_id,invitation_id,via,user_id,member_once,product_id,resource_id,answers,submitted_at${withLow ? ',low_score' : ''}) VALUES(?,?,?,?,?,?,?,?,?${withLow ? ',?' : ''})`,
      withLow ? [...values, low.length ? 1 : 0] : values);
    try {
      // Before 089 there is no low_score column: the answer is saved without the mark.
      try { [r] = await insert(true); } catch (e) { if (!lowMissing(e)) throw e; [r] = await insert(false); }
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') fail('SURVEY_ALREADY_SUBMITTED', '您已經填寫過這份問卷了，謝謝您', 409);
      throw e;
    }
    const responseId = String(r.insertId);
    if (inv) await c.query('UPDATE survey_invitations SET response_id=? WHERE id=? AND response_id IS NULL', [responseId, inv.id]);
    let reward = null;
    if (member && s.rewardCouponId) {
      const Coupons = require('./coupons');
      const coupon = await Coupons.rewardCoupon(c, s.rewardCouponId);
      const [[u]] = await c.query(`SELECT u.id FROM users u WHERE u.id=? AND ${MEMBER}`, [member]);
      if (coupon && u && await Coupons.give(c, { coupon, userId: member, key: `survey:${responseId}`, source: 'survey', now })) {
        const [[mc]] = await c.query('SELECT id FROM member_coupons WHERE issue_key=?', [`survey:${responseId}`]);
        if (mc) await c.query('UPDATE survey_responses SET reward_member_coupon_id=? WHERE id=?', [mc.id, responseId]);
        reward = { name: coupon.name, points: null };
      }
    }
    // 點數活動 (094): the 活動獎勵 while it runs; usable at once; once per answer.
    const campaign = member && s.rewardPointCampaignId ? await require('./point-campaigns').eventCampaign(c, s.rewardPointCampaignId, now) : null;
    if (campaign) {
      const [[u]] = await c.query(`SELECT u.id FROM users u WHERE u.id=? AND ${MEMBER}`, [member]);
      if (u && await require('./point-campaigns').give(c, { campaign, userId: member, source: 'survey', key: `survey:${responseId}`, now })) {
        await c.query('UPDATE survey_responses SET reward_points=? WHERE id=?', [Number(campaign.points), responseId]);
        reward = { name: reward ? reward.name : null, points: Number(campaign.points) };
      }
    }
    let alert = null;
    if (low.length) {
      const [[m]] = member ? await c.query('SELECT member_no AS memberNo FROM users WHERE id=?', [member]) : [[null]];
      alert = { responseId, surveyId: s.id, surveyTitle: s.title, who: member ? m?.memberNo || '#' + member : '未登入', items: low };
    }
    // lowAlert is for the route (it mails 後台); the route does not send it to the visitor.
    return { submitted: true, thanks: s.thanks, reward, lowAlert: alert };
  }));
}

/** The 低分提醒 e-mail to 後台 (COMMERCE_ALERT_EMAIL): which survey, who, and the low answers. */
function lowAlertMail(alert) {
  return { subject: '【網站通知】問卷收到低分回覆',
    text: `問卷：${alert.surveyTitle}\n填寫人：${alert.who}\n\n${lowText(alert.items).map((t) => '・' + t).join('\n')}\n\n請登入後台「問卷」查看完整回覆並主動聯繫，處理後按「標示已處理」。` };
}

/** 後台: 低分回覆 not followed up yet (newest first), across all surveys. */
async function lowScores(pool, { limit = 100 } = {}) {
  let rows, total;
  try {
    [rows] = await pool.query(`SELECT CAST(r.id AS CHAR) AS id,CAST(r.survey_id AS CHAR) AS surveyId,s.title AS surveyTitle,CAST(r.user_id AS CHAR) AS userId,u.member_no AS memberNo,
  p.name AS productName,sr.name AS resourceName,r.answers,${D('r.submitted_at', 'submittedAt')}
FROM survey_responses r JOIN surveys s ON s.id=r.survey_id LEFT JOIN users u ON u.id=r.user_id LEFT JOIN products p ON p.id=r.product_id
LEFT JOIN service_schedule_resources sr ON sr.id=r.resource_id
WHERE r.low_score=1 AND r.followed_up_at IS NULL ORDER BY r.submitted_at DESC,r.id DESC LIMIT ?`, [limit]);
    [[total]] = await pool.query('SELECT COUNT(*) AS n FROM survey_responses WHERE low_score=1 AND followed_up_at IS NULL');
  } catch (e) { if (missing(e)) return { available: false, count: 0, items: [] }; throw e; }
  const questions = new Map();
  for (const id of new Set(rows.map((r) => r.surveyId))) questions.set(id, await questionsOf(pool, id));
  return { available: true, count: Number(total.n), items: rows.map((r) => ({ id: r.id, surveyId: r.surveyId, surveyTitle: r.surveyTitle, member: who(r),
    productName: r.productName || null, resourceName: r.resourceName || null, submittedAt: iso(r.submittedAt),
    low: lowText(lowItems(questions.get(r.surveyId), json(r.answers) || {})) })) };
}

/** 後台: 標示已處理 (done) or back to 待處理 for one 低分回覆. */
// 處理備註 (schema 092): optional, up to 200 characters, kept with 已處理 and cleared by 改回待處理.
const noteMissing = (e) => lowMissing(e) && /follow_up_note/.test(String(e.sqlMessage || e.message || ''));
async function followUp(pool, adminId, responseId, body = {}, { now = new Date() } = {}) {
  if (!ID.test(String(responseId))) fail('SURVEY_RESPONSE_NOT_FOUND', '找不到這筆回覆', 404);
  const done = body.done !== false;
  if (body.note != null && typeof body.note !== 'string') fail('SURVEY_FOLLOW_UP_NOTE_INVALID', '處理備註格式不正確');
  const note = done ? String(body.note ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  if ([...note].length > 200) fail('SURVEY_FOLLOW_UP_NOTE_INVALID', '處理備註最多 200 字');
  const at = done ? P.sqlDate(now) : null, by = done ? adminId : null;
  try {
    let r;
    try { [r] = await pool.query('UPDATE survey_responses SET followed_up_at=?,followed_up_by=?,follow_up_note=? WHERE id=? AND low_score=1', [at, by, note || null, String(responseId)]); }
    catch (e) {
      if (!noteMissing(e)) throw e;
      if (note) fail('SURVEY_NOTE_SCHEMA_MISSING', '資料庫尚未套用 092（處理備註），請先不填備註', 503);
      [r] = await pool.query('UPDATE survey_responses SET followed_up_at=?,followed_up_by=? WHERE id=? AND low_score=1', [at, by, String(responseId)]);
    }
    if (!r.affectedRows) fail('SURVEY_RESPONSE_NOT_FOUND', '找不到這筆低分回覆', 404);
  } catch (e) { if (lowMissing(e)) lowNotReady(); throw e; }
  return { id: String(responseId), followedUpAt: done ? now.toISOString() : null, followUpNote: note || null };
}

/**
 * 後台 › 問卷 › 服務人員評分: every answer tied to a 服務人員 (療程完成後的邀請) in the last `days` days, across surveys:
 * 平均星級 (every 星級評分 answer), 推薦分數 NPS, and how many answers were 低分 (any 1–2 星 or 0–6 分) / still 待處理.
 */
async function staffScores(pool, { days = 90, now = new Date() } = {}) {
  const since = P.sqlDate(new Date(now.getTime() - days * 86400000));
  const select = (withLow) => pool.query(`SELECT CAST(r.resource_id AS CHAR) AS id,sr.name,CAST(r.survey_id AS CHAR) AS surveyId,r.answers${withLow ? ',r.low_score AS low,r.followed_up_at IS NULL AS open' : ''}
FROM survey_responses r JOIN service_schedule_resources sr ON sr.id=r.resource_id WHERE r.submitted_at>=? ORDER BY r.id DESC LIMIT 20000`, [since]);
  let rows, withLow = true;
  try {
    try { [rows] = await select(true); } catch (e) { if (!lowMissing(e)) throw e; withLow = false; [rows] = await select(false); }
  } catch (e) { if (missing(e)) return { available: false, days, items: [] }; throw e; }
  const questions = new Map();
  for (const id of new Set(rows.map((r) => r.surveyId))) questions.set(id, await questionsOf(pool, id));
  const by = new Map();
  for (const r of rows) {
    const qs = questions.get(r.surveyId) || [], a = json(r.answers) || {};
    if (!by.has(r.id)) by.set(r.id, { id: r.id, name: r.name || '已移除', responses: 0, ratings: [], nps: [], low: 0, open: 0 });
    const g = by.get(r.id);
    g.responses++;
    for (const q of qs) if (Number.isInteger(a[q.id])) { if (q.type === 'rating') g.ratings.push(a[q.id]); else if (q.type === 'nps') g.nps.push(a[q.id]); }
    const isLow = withLow ? !!Number(r.low) : lowItems(qs, a).length > 0;
    if (isLow) { g.low++; if (withLow && Number(r.open)) g.open++; }
  }
  return { available: true, days, items: [...by.values()].map((g) => ({ id: g.id, name: g.name, responses: g.responses, rating: average(g.ratings), ratings: g.ratings.length,
    nps: nps(g.nps), npsAnswers: g.nps.length, low: g.low, open: withLow ? g.open : null })).sort((a, b) => b.responses - a.responses || a.name.localeCompare(b.name, 'zh-Hant')) };
}

/** 會員中心 › 問卷: the invitations still open (newest first) and how many were answered. */
async function memberList(pool, userId, { now = new Date() } = {}) {
  let rows, answered;
  try {
    [rows] = await pool.query(`SELECT i.token,s.title,p.name AS productName,i.session_no AS sessionNo,e.sessions_total AS sessionsTotal,${D('i.invited_at', 'invitedAt')},${D('i.expires_at', 'expiresAt')},
  s.reward_coupon_id IS NOT NULL AS reward${(await pointsReady(pool)) ? `,${POINTS_NOW} AS rewardPoints` : ''}
FROM survey_invitations i JOIN surveys s ON s.id=i.survey_id LEFT JOIN products p ON p.id=i.product_id LEFT JOIN service_entitlements e ON e.order_id=i.order_id AND i.session_no IS NOT NULL
WHERE i.user_id=? AND i.response_id IS NULL AND i.expires_at>? AND s.status='open' ORDER BY i.id DESC LIMIT 50`, [userId, P.sqlDate(now)]);
    [[answered]] = await pool.query('SELECT COUNT(*) AS n FROM survey_responses WHERE user_id=?', [userId]);
  } catch (e) { if (missing(e)) return { available: false, pending: [], answered: 0 }; throw e; }
  return {
    available: true,
    pending: rows.map((r) => ({ token: r.token, title: r.title, productName: r.productName || null, sessionNo: r.sessionNo == null ? null : Number(r.sessionNo),
      sessionsTotal: r.sessionsTotal == null ? null : Number(r.sessionsTotal), invitedAt: iso(r.invitedAt), expiresAt: iso(r.expiresAt), reward: !!Number(r.reward), rewardPoints: r.rewardPoints == null ? null : Number(r.rewardPoints) })),
    answered: Number(answered.n),
  };
}

// ---------- 後台: 問卷結果 ----------

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const nps = (scores) => (scores.length ? Math.round(((scores.filter((x) => x >= 9).length - scores.filter((x) => x <= 6).length) / scores.length) * 100) : null);
const average = (xs) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const who = (r) => (r.userId ? r.memberNo || '#' + r.userId : '未登入');

function filtered(id, q) {
  const range = require('./order-export').range(q);
  const where = ['r.survey_id=?', 'r.submitted_at>=?', 'r.submitted_at<?'], args = [String(id), P.sqlDate(range.start), P.sqlDate(range.end)];
  if (q.productId) { if (!ID.test(String(q.productId))) fail('SURVEY_FILTER_INVALID', '商品篩選不正確'); where.push('r.product_id=?'); args.push(String(q.productId)); }
  if (q.low === '1') { where.push('r.low_score=1'); }
  if (q.resourceId) { if (!ID.test(String(q.resourceId))) fail('SURVEY_FILTER_INVALID', '服務人員篩選不正確'); where.push('r.resource_id=?'); args.push(String(q.resourceId)); }
  if (q.via === 'invitation' || q.via === 'link') { where.push('r.via=?'); args.push(q.via); }
  return { range, where: where.join(' AND '), args, low: q.low === '1' };
}
async function responseRows(pool, id, q, { limit = 20000, offset = 0 } = {}) {
  const f = filtered(id, q);
  // 已送獎勵: a coupon, or points (094).
  const rewardedCol = (await pointsReady(pool)) ? '(r.reward_member_coupon_id IS NOT NULL OR r.reward_points IS NOT NULL)' : 'r.reward_member_coupon_id IS NOT NULL';
  // level 2: 低分 + 處理備註 (092); 1: 低分 only (089); 0: neither.
  const select = (level) => pool.query(`SELECT CAST(r.id AS CHAR) AS id,r.via,CAST(r.user_id AS CHAR) AS userId,u.member_no AS memberNo,CAST(r.product_id AS CHAR) AS productId,p.name AS productName,
  CAST(r.resource_id AS CHAR) AS resourceId,sr.name AS resourceName,r.answers,${D('r.submitted_at', 'submittedAt')},${rewardedCol} AS rewarded
  ${level ? `,r.low_score AS lowScore,${D('r.followed_up_at', 'followedUpAt')}` : ''}${level > 1 ? ',r.follow_up_note AS followUpNote' : ''}
FROM survey_responses r LEFT JOIN users u ON u.id=r.user_id LEFT JOIN products p ON p.id=r.product_id LEFT JOIN service_schedule_resources sr ON sr.id=r.resource_id
WHERE ${f.where} ORDER BY r.submitted_at DESC,r.id DESC LIMIT ? OFFSET ?`, [...f.args, limit, offset]);
  let rows, lowReady = true, noteReady = true;
  // Before 089: no 低分 columns (the 只看低分 filter then says 089 is missing). Before 092: no 處理備註.
  try { [rows] = await select(2); } catch (e) {
    if (!lowMissing(e)) throw e;
    noteReady = false;
    try { [rows] = await select(1); } catch (e2) { if (!lowMissing(e2)) throw e2; if (f.low) lowNotReady(); lowReady = false; [rows] = await select(0); }
  }
  return { f, lowReady, noteReady, rows: rows.map((r) => ({ ...r, answers: json(r.answers) || {} })) };
}

/** 問卷結果 for a Taipei date range (answers submitted in it), optionally one product / 服務人員 / way in. */
async function report(pool, id, q = {}) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  return guard(async () => {
    const [[raw]] = await pool.query(`SELECT ${await cols(pool)} FROM surveys s WHERE s.id=?`, [String(id)]);
    if (!raw) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    const s = surveyOut(raw);
    const questions = await questionsOf(pool, s.id);
    const { f, rows } = await responseRows(pool, s.id, q);
    const [[inv]] = await pool.query(`SELECT COUNT(*) AS invited,COUNT(response_id) AS answered FROM survey_invitations WHERE survey_id=? AND invited_at>=? AND invited_at<?`,
      [s.id, P.sqlDate(f.range.start), P.sqlDate(f.range.end)]);
    const scored = questions.filter((x) => x.type === 'rating' || x.type === 'nps');
    const summary = (list) => ({ responses: list.length,
      scores: scored.map((x) => { const v = list.map((r) => r.answers[x.id]).filter((n) => Number.isInteger(n)); return { questionId: x.id, average: average(v), nps: x.type === 'nps' ? nps(v) : null, answered: v.length }; }) });
    const groupBy = (key, name, empty) => {
      const m = new Map();
      for (const r of rows) { const k = r[key] || ''; if (!m.has(k)) m.set(k, { id: k || null, name: k ? r[name] || '已移除' : empty, list: [] }); m.get(k).list.push(r); }
      return [...m.values()].map((g) => ({ id: g.id, name: g.name, ...summary(g.list) })).sort((a, b) => b.responses - a.responses).slice(0, 50);
    };
    const perQuestion = questions.filter((x) => x.type !== 'section').map((x) => {
      const values = rows.map((r) => ({ r, v: r.answers[x.id] })).filter((e) => e.v != null && e.v !== '');
      const base = { id: x.id, type: x.type, title: x.title, hidden: x.hidden, answered: values.length };
      if (CHOICE.includes(x.type)) {
        const counts = new Map((x.config?.options || []).map((o) => [o.id, 0]));
        let otherCount = 0; const others = [];
        for (const { r, v } of values) {
          const picked = x.type === 'multi' ? v.choices || [] : v.choice && v.choice !== 'other' ? [v.choice] : [];
          for (const o of picked) counts.set(o, (counts.get(o) || 0) + 1);
          if (v.other) { otherCount++; if (others.length < 50) others.push({ text: v.other, submittedAt: iso(r.submittedAt), member: who(r) }); }
        }
        return { ...base, options: (x.config?.options || []).map((o) => ({ id: o.id, label: o.label, hidden: !!o.hidden, count: counts.get(o.id) || 0 }))
          .concat(x.config?.allowOther || otherCount ? [{ id: 'other', label: '其他', hidden: false, count: otherCount }] : []), others };
      }
      if (x.type === 'rating' || x.type === 'nps') {
        const v = values.map((e) => e.v), min = x.type === 'rating' ? 1 : 0, max = x.type === 'rating' ? 5 : 10;
        return { ...base, average: average(v), nps: x.type === 'nps' ? nps(v) : null, promoters: x.type === 'nps' ? v.filter((n) => n >= 9).length : null,
          detractors: x.type === 'nps' ? v.filter((n) => n <= 6).length : null,
          spread: Array.from({ length: max - min + 1 }, (_, k) => ({ score: min + k, count: v.filter((n) => n === min + k).length })) };
      }
      if (x.type === 'number') { const v = values.map((e) => e.v); return { ...base, average: average(v), min: v.length ? Math.min(...v) : null, max: v.length ? Math.max(...v) : null }; }
      // text / textarea / date: the newest answers.
      return { ...base, texts: values.slice(0, 100).map(({ r, v }) => ({ text: String(v), submittedAt: iso(r.submittedAt), member: who(r), productName: r.productName || null })) };
    });
    const [resources] = await pool.query('SELECT DISTINCT CAST(r.resource_id AS CHAR) AS id,sr.name FROM survey_responses r JOIN service_schedule_resources sr ON sr.id=r.resource_id WHERE r.survey_id=? ORDER BY sr.name LIMIT 100', [s.id]);
    const [products] = await pool.query('SELECT DISTINCT CAST(r.product_id AS CHAR) AS id,p.name FROM survey_responses r JOIN products p ON p.id=r.product_id WHERE r.survey_id=? ORDER BY p.name LIMIT 200', [s.id]);
    return {
      survey: { id: s.id, title: s.title, status: s.status, triggerKind: s.triggerKind, audience: s.audience },
      from: q.from, to: q.to,
      totals: { responses: rows.length, viaInvitation: rows.filter((r) => r.via === 'invitation').length, viaLink: rows.filter((r) => r.via === 'link').length,
        members: rows.filter((r) => r.userId).length, invited: Number(inv.invited), invitedAnswered: Number(inv.answered),
        responseRate: Number(inv.invited) ? Math.round((Number(inv.answered) / Number(inv.invited)) * 1000) / 10 : null, rewarded: rows.filter((r) => Number(r.rewarded)).length },
      scoredQuestions: scored.map((x) => ({ id: x.id, title: x.title, type: x.type })),
      byProduct: s.triggerKind === 'none' ? [] : groupBy('productId', 'productName', '未指定'),
      byResource: s.triggerKind === 'service_session' ? groupBy('resourceId', 'resourceName', '未指定時段') : [],
      questions: perQuestion,
      filters: { products, resources },
    };
  });
}

/** 問卷結果 › 回覆明細: one page of answers (newest first). */
async function responses(pool, id, q = {}) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  const page = Math.max(1, Math.min(1000, Number.parseInt(q.page, 10) || 1));
  return guard(async () => {
    const { rows, lowReady, noteReady } = await responseRows(pool, String(id), q, { limit: PAGE + 1, offset: (page - 1) * PAGE });
    return { page, more: rows.length > PAGE, lowReady, noteReady, items: rows.slice(0, PAGE).map((r) => ({ id: r.id, via: r.via, member: who(r), productName: r.productName || null,
      resourceName: r.resourceName || null, submittedAt: iso(r.submittedAt), rewarded: !!Number(r.rewarded), answers: r.answers,
      lowScore: !!Number(r.lowScore), followedUpAt: iso(r.followedUpAt), followUpNote: r.followUpNote || null })) };
  });
}

/** The answer as text (for the CSV and 回覆明細). */
function answerText(question, v) {
  if (v == null || v === '') return '';
  const label = (id) => (question.config?.options || []).find((o) => o.id === id)?.label || id;
  if (question.type === 'multi') return [...(v.choices || []).map(label), ...(v.other ? ['其他：' + v.other] : [])].join('、');
  if (CHOICE.includes(question.type)) return v.choice === 'other' ? '其他：' + (v.other || '') : label(v.choice);
  return String(v);
}

/** 匯出 CSV (UTF-8 with BOM, opens in Excel): one row per answer in the range. */
async function exportCsv(pool, id, q = {}) {
  if (!ID.test(String(id))) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
  return guard(async () => {
    const [[s]] = await pool.query('SELECT title FROM surveys WHERE id=?', [String(id)]);
    if (!s) fail('SURVEY_NOT_FOUND', '找不到這份問卷', 404);
    const questions = (await questionsOf(pool, String(id))).filter((x) => x.type !== 'section');
    const { rows } = await responseRows(pool, String(id), q);
    const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const taipei = (v) => { const d = new Date(new Date(P.fromSql(v)).getTime() + 8 * HOUR); return d.toISOString().slice(0, 16).replace('T', ' '); };
    const lines = [['填寫時間', '填寫方式', '會員', '商品 / 療程', '服務人員', ...questions.map((x) => x.title + (x.hidden ? '（已停用）' : ''))].map(cell).join(',')];
    for (const r of rows) lines.push([taipei(r.submittedAt), r.via === 'link' ? '公開連結' : '邀請', who(r), r.productName || '', r.resourceName || '',
      ...questions.map((x) => answerText(x, r.answers[x.id]))].map(cell).join(','));
    return { title: s.title, csv: '\uFEFF' + lines.join('\r\n') + '\r\n' };
  });
}

module.exports = { TYPES, TYPE_LABELS, LIMITS, surveyInput, answersFor, answerText, adminList, adminGet, create, update, setStatus, duplicate, remove,
  run, sendPreview, send, form, submit, memberList, report, responses, exportCsv, lowItems, lowAlertMail, lowScores, followUp, staffScores };
