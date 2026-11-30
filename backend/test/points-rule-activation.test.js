'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const activation = require('../services/points-rule-activation');
const earn = require('../services/points-earn-policy');

function fixture() {
  const rules = [
    { id: '1', name: 'Current', status: 'active', earnPoints: 1, perAmount: 1, minOrderAmount: 0, grantEvent: 'order_completed', maturityDays: 8 },
    { id: '2', name: 'Draft', status: 'draft', earnPoints: 1, perAmount: 1, minOrderAmount: 0, grantEvent: 'order_completed', maturityDays: 8 },
  ];
  const queries = [], audits = [];
  const c = { async query(sql, params = []) {
    queries.push(sql);
    if (sql.includes('WHERE active_slot=1')) return [rules.filter(rule => rule.status === 'active').map(rule => ({ ...rule }))];
    if (sql.includes('WHERE id=? FOR UPDATE')) return [rules.filter(rule => rule.id === params[0]).map(rule => ({ ...rule }))];
    if (sql.startsWith('UPDATE points_rules')) {
      const rule = rules.find(r => r.id === params[0]);
      const retire = sql.includes("status='retired'");
      if (!rule || rule.status !== (retire ? 'active' : 'draft')) return [{ affectedRows: 0 }];
      rule.status = retire ? 'retired' : 'active';
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO commerce_admin_audit')) { audits.push(params); return [{}]; }
    throw Error('Unexpected SQL: ' + sql);
  }};
  const audit = async (...args) => { audits.push(args); };
  return { rules, queries, audits, c, audit };
}

test('approved draft replaces the expected active rule and records both audits', async () => {
  const f = fixture();
  const result = await activation.replace(f.c, 12, '2', '1', f.audit);
  assert.deepEqual(result, { activeRuleId: '2', retiredRuleId: '1' });
  assert.deepEqual(f.rules.map(r => r.status), ['retired', 'active']);
  assert.match(f.queries[0], /active_slot=1 FOR UPDATE/);
  assert.match(f.queries[1], /id=\? FOR UPDATE/);
  assert.equal(f.audits.length, 2);
  assert.equal(f.audits[0][2], 'rule_replace');
  assert.equal(f.audits[1][2], 'points_rule_replace');
});

test('rejects stale, missing, retired or unapproved rules before any writes', async () => {
  for (const change of [
    f => { f.rules[0].id = '3'; },
    f => { f.rules[0].perAmount = 100; },
    f => { f.rules[1].status = 'retired'; },
    f => { f.rules[1].perAmount = 100; },
    f => { f.rules[1].maturityDays = 7; },
    f => { f.rules[1].minOrderAmount = null; },
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(activation.replace(f.c, 12, '2', '1', f.audit));
    assert.ok(f.queries.every(q => !q.startsWith('UPDATE')));
    assert.equal(f.audits.length, 0);
  }
  const f = fixture();
  await assert.rejects(activation.replace(f.c, 12, '1', '1', f.audit), { code: 'POINTS_RULE_CONFLICT' });
  assert.equal(f.queries.length, 0);
  assert.equal(earn.isApprovedRule({ ...f.rules[1], minOrderAmount: '' }), false);
});
