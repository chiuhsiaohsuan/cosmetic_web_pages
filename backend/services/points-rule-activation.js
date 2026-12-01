'use strict';
const repo = require('./points-repository');
const earn = require('./points-earn-policy');
const commerce = require('./commerce-store');

const columns = `CAST(id AS CHAR) AS id,name,status,earn_points AS earnPoints,per_amount AS perAmount,
min_order_amount AS minOrderAmount,grant_event AS grantEvent,maturity_days AS maturityDays`;

async function replace(c, actorId, ruleId, expectedActiveId, audit) {
  ruleId = repo.parseId(ruleId);
  expectedActiveId = repo.parseId(expectedActiveId);
  if (ruleId === expectedActiveId) repo.fail(409, 'POINTS_RULE_CONFLICT', '新舊規則不可相同');

  const [active] = await c.query(`SELECT ${columns} FROM points_rules WHERE active_slot=1 FOR UPDATE`);
  if (active.length !== 1 || active[0].id !== expectedActiveId)
    repo.fail(409, 'POINTS_RULE_CONFLICT', '目前啟用規則已變更，請重新讀取');
  if (!earn.isApprovedRule(active[0]))
    repo.fail(409, 'POINTS_RULE_CURRENT_NOT_APPROVED', '目前規則與已核准政策不符，須先人工覆核');
  const [[draft]] = await c.query(`SELECT ${columns} FROM points_rules WHERE id=? FOR UPDATE`, [ruleId]);
  if (!draft || draft.status !== 'draft') repo.fail(409, 'POINTS_RULE_CONFLICT', '規則不存在或不再是草稿');
  if (!earn.isApprovedRule(draft)) repo.fail(409, 'POINTS_RULE_NOT_APPROVED', '只能啟用已核准的發點規則');

  const [retired] = await c.query("UPDATE points_rules SET status='retired',retired_at=UTC_TIMESTAMP(3) WHERE id=? AND status='active'", [expectedActiveId]);
  if (retired.affectedRows !== 1) repo.fail(409, 'POINTS_RULE_CONFLICT', '目前啟用規則已變更');
  const [activated] = await c.query("UPDATE points_rules SET status='active',activated_at=UTC_TIMESTAMP(3) WHERE id=? AND status='draft'", [ruleId]);
  if (activated.affectedRows !== 1) repo.fail(409, 'POINTS_RULE_CONFLICT', '草稿規則已變更');
  const result = { activeRuleId: ruleId, retiredRuleId: expectedActiveId };
  await audit(c, actorId, 'rule_replace', 'rule', ruleId, active[0], { ...draft, status: 'active', retiredRuleId: expectedActiveId });
  await commerce.audit(c, { id: actorId }, null, 'points_rule_replace', result);
  return result;
}

module.exports = { replace };
