'use strict';
/**
 * 獎勵點數 (schema 094, given by 點數活動 — point-campaigns): points given for answering a survey, by 後台 or for a referral (推薦人 and 新會員, once the new member's
 * first order is completed). Each grant is one points lot (source_type admin_grant, source_ref = the event) that is
 * usable at once and valid for 12 months, with one 'adjust' ledger row (reason reward:<kind>) and the account balance
 * raised, all in the caller's transaction. The same event never gives points twice (the ledger key is the event).
 * The member is told in 通知中心 (kind points_reward).
 */
const R = require('./points-repository');
const Calendar = require('./points-calendar');
const P = require('./commerce-policy');

const KINDS = Object.freeze({ survey: '問卷獎勵', referral: '推薦好友獎勵', referral_welcome: '推薦好友獎勵', manual: '點數贈送', review: '評論獎勵' });
const REF = /^[a-z_]{1,20}:[0-9A-Za-z:_-]{1,40}$/; // with reward: it fits points_lots.source_ref (64)
const MAX = 100000;

/**
 * Gives `points` to the member for the event `ref` (e.g. survey:<responseId>). `label` names it in the notice (a
 * 手動發放 campaign's name); the kind's label otherwise. Returns {status:'posted'|'replayed'}.
 */
async function grant(c, { userId, points, kind, ref, now = new Date(), label }) {
  if (!Object.hasOwn(KINDS, kind)) P.fail('POINTS_REWARD_INVALID', '獎勵種類不正確', 500);
  if (!Number.isSafeInteger(points) || points < 1 || points > MAX) P.fail('POINTS_REWARD_INVALID', '獎勵點數不正確', 500);
  if (typeof ref !== 'string' || ref.length > 56 || !REF.test(ref)) P.fail('POINTS_REWARD_INVALID', '獎勵事件不正確', 500);
  const user = Number(userId);
  if (!Number.isSafeInteger(user) || user < 1) P.fail('POINTS_REWARD_INVALID', '會員不正確', 500);
  const key = R.ledgerKey('adjust', user, 'reward:' + ref);
  const hash = R.sha256(JSON.stringify(['reward', user, kind, ref, points]));
  await R.lockAccount(c, user);
  const existing = await R.findLedger(c, key);
  if (existing) { R.replayOrConflict(existing, hash); return { status: 'replayed', txnId: existing.id }; }
  const at = P.sqlDate(now), expires = P.sqlDate(Calendar.expiresAt(now, 12));
  await c.query("INSERT INTO points_lots(user_id,source_type,source_ref,points,matures_at,effective_at,expires_at,created_at) VALUES(?,'admin_grant',?,?,?,?,?,?)",
    [user, 'reward:' + ref, points, at, at, expires, at]);
  const [[lot]] = await c.query("SELECT CAST(id AS CHAR) AS lotId FROM points_lots WHERE source_type='admin_grant' AND source_ref=?", ['reward:' + ref]);
  const txnId = await R.insertLedger(c, { userId: user, type: 'adjust', pendingDelta: 0, availableDelta: points, lotId: lot.lotId, key, hash, reason: 'reward:' + kind });
  await c.query('UPDATE points_accounts SET available_points=available_points+?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?', [points, user]);
  await require('./commerce-notifications').enqueue(c, { userId: user, kind: 'points_reward', eventKey: ('reward:' + ref).replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 150),
    details: { points, reason: typeof label === 'string' && label ? '「' + label + '」' : KINDS[kind] } });
  return { status: 'posted', txnId, lotId: lot.lotId };
}

module.exports = { grant, KINDS, MAX };
