'use strict';
// 推薦好友 (schema 075). Every member has a referral code (made the first time it is asked for). A new member who registers
// with a code is linked to the member who shared it, once, and gets the 推薦好友（新會員）券 if one is running. When that
// new member's first order is completed (已完成, not a points order), the commerce worker gives the referrer the
// 推薦好友（推薦人）券, once per new member. Both coupons are ordinary 會員優惠券 set up in 後台 › 優惠券 (auto_issue
// referral_welcome / referral_reward); with none running, nothing is given (a pending referral is rewarded once one is).
// Before 075 there are no codes: the page says the feature is not open, registration is unaffected.
// 點數活動 (094): besides the coupons, a running 推薦好友・推薦人 / 新會員 點數活動 (後台 › 行銷 › 點數活動) gives points to the
// referrer and to the new member, both when the new member's first order is completed (never at registration).
const crypto = require('node:crypto');
const Coupons = require('./coupons');
const Campaigns = require('./point-campaigns');

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
const CODE = /^[2-9A-HJKMNP-Z]{8}$/;
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const notOpen = () => Object.assign(Error('推薦好友尚未開放'), { code: 'REFERRAL_NOT_READY', status: 503 });

function newCode() {
  const bytes = crypto.randomBytes(8);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}
/** A typed code, normalised; null when it cannot be one. */
function normalise(code) {
  if (typeof code !== 'string') return null;
  const c = code.trim().toUpperCase();
  return CODE.test(c) ? c : null;
}

async function codeFor(c, userId) {
  const [[have]] = await c.query('SELECT code FROM member_referral_codes WHERE user_id=?', [userId]);
  if (have) return have.code;
  for (let i = 0; i < 5; i++) {
    try {
      await c.query('INSERT INTO member_referral_codes(user_id,code,created_at) VALUES(?,?,UTC_TIMESTAMP(3))', [userId, newCode()]);
      break;
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY') throw e; // a code taken by someone else: try another (or the row was made meanwhile)
    }
  }
  const [[made]] = await c.query('SELECT code FROM member_referral_codes WHERE user_id=?', [userId]);
  if (!made) throw Object.assign(Error('推薦碼暫時無法建立，請稍後再試'), { code: 'REFERRAL_CODE_FAILED', status: 503 });
  return made.code;
}

/** Points a running referral 點數活動 gives, for the 推薦好友 page: {referrer, referee} (0 = none; also before 094). */
async function pointOffer(c, now) {
  const [ref, wel] = [await Campaigns.autoCampaign(c, 'referral_reward', now), await Campaigns.autoCampaign(c, 'referral_welcome', now)];
  return { referrer: ref ? Number(ref.points) : 0, referee: wel ? Number(wel.points) : 0 };
}

/** What a coupon gives, for the 推薦好友 page: name and terms, or null when none of that kind is running. */
async function offer(c, kind, now) {
  const r = await Coupons.autoCoupon(c, kind, now);
  return r ? { name: r.name, validDays: Number(r.valid_days), ...Coupons.terms(r) } : null;
}

/** 推薦好友 page: my code, how many registered with it and how many of them completed an order, and what both get. */
async function mine(pool, userId, now = new Date()) {
  try {
    const code = await codeFor(pool, userId);
    const [[n]] = await pool.query('SELECT COUNT(*) AS invited,SUM(rewarded_at IS NOT NULL) AS rewarded FROM member_referrals WHERE referrer_id=?', [userId]);
    return { code, invited: Number(n.invited || 0), rewarded: Number(n.rewarded || 0), welcome: await offer(pool, 'referral_welcome', now), reward: await offer(pool, 'referral_reward', now),
      points: await pointOffer(pool, now) };
  } catch (e) {
    if (missing(e)) throw notOpen();
    throw e;
  }
}

/**
 * Links a member who just registered to the member whose code they used, once, and gives the 新會員 coupon. Never
 * fails the registration: a wrong or own code, or a database before 075, is ignored (returns false).
 */
async function attach(pool, refereeId, code, now = new Date()) {
  const value = normalise(code);
  if (!value) return false;
  try {
    const [[owner]] = await pool.query('SELECT user_id FROM member_referral_codes WHERE code=?', [value]);
    if (!owner || Number(owner.user_id) === Number(refereeId)) return false;
    try {
      await pool.query('INSERT INTO member_referrals(referee_id,referrer_id,created_at) VALUES(?,?,UTC_TIMESTAMP(3))', [refereeId, owner.user_id]);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return false;
      throw e;
    }
    const welcome = await Coupons.autoCoupon(pool, 'referral_welcome', now);
    if (welcome) await Coupons.give(pool, { coupon: welcome, userId: refereeId, key: `referral_welcome:${refereeId}`, source: 'referral_welcome', now });
    return true;
  } catch (e) {
    if (!missing(e)) console.error({ event: 'referral_attach_failed', code: e.code || 'UNKNOWN' });
    return false;
  }
}

/**
 * Worker: for new members whose first order is now completed, gives the 推薦人 coupon and the 獎勵點數 (推薦人 and 新會員,
 * 094). Returns how many referrals were rewarded.
 */
async function rewardDue(c, { now = new Date(), limit = 50 } = {}) {
  try {
    const reward = await Coupons.autoCoupon(c, 'referral_reward', now);
    const referrerCampaign = await Campaigns.autoCampaign(c, 'referral_reward', now), refereeCampaign = await Campaigns.autoCampaign(c, 'referral_welcome', now);
    if (!reward && !referrerCampaign && !refereeCampaign) return 0;
    const [rows] = await c.query(`SELECT r.referee_id,r.referrer_id,MIN(o.id) AS order_id FROM member_referrals r
JOIN orders o ON o.user_id=r.referee_id AND o.order_status='已完成' AND o.payment_method<>'points'
JOIN users u ON u.id=r.referrer_id AND u.status='active' AND u.is_deleted=0
WHERE r.rewarded_at IS NULL GROUP BY r.referee_id,r.referrer_id ORDER BY r.referee_id LIMIT ?`, [limit]);
    let given = 0;
    for (const r of rows) {
      const [mark] = await c.query('UPDATE member_referrals SET rewarded_at=UTC_TIMESTAMP(3),rewarded_order_id=? WHERE referee_id=? AND rewarded_at IS NULL', [r.order_id, r.referee_id]);
      if (mark.affectedRows !== 1) continue;
      let any = false;
      if (reward && await Coupons.give(c, { coupon: reward, userId: r.referrer_id, key: `referral_reward:${r.referee_id}`, source: 'referral_reward', now })) any = true;
      if (referrerCampaign && await Campaigns.give(c, { campaign: referrerCampaign, userId: r.referrer_id, source: 'referral_reward', key: `referral:${r.referee_id}`, now })) any = true;
      if (refereeCampaign) {
        const [[u]] = await c.query("SELECT id FROM users WHERE id=? AND status='active' AND is_deleted=0", [r.referee_id]);
        if (u && await Campaigns.give(c, { campaign: refereeCampaign, userId: r.referee_id, source: 'referral_welcome', key: `referral_welcome:${r.referee_id}`, now })) any = true;
      }
      if (any) given++;
    }
    return given;
  } catch (e) {
    if (missing(e)) return 0;
    throw e;
  }
}

module.exports = { mine, attach, rewardDue, normalise, codeFor, CODE };
