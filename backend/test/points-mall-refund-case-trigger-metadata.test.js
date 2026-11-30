'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Reader = require('../services/points-mall-refund-case-trigger-metadata');
const Schema = require('../services/points-mall-refund-case-schema');

function connection({ warnings = [], failure = null } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, args = []) {
      calls.push({ sql, args });
      if (failure) throw failure;
      if (sql === 'SHOW WARNINGS') return [warnings];
      return [[{ TRIGGER_NAME: 'synthetic' }]];
    },
  };
}

test('trigger metadata reader queries only the approved view with the exact schema table scope', async () => {
  const c = connection();
  const rows = await Reader.read(c);
  assert.deepEqual(rows, [{ TRIGGER_NAME: 'synthetic' }]);
  assert.match(c.calls[0].sql, /^SELECT[\s\S]*\bFROM points_mall_refund_case_trigger_metadata/);
  assert.doesNotMatch(c.calls[0].sql, /information_schema\.TRIGGERS/i);
  assert.deepEqual(c.calls[0].args, Schema.TABLES);
  assert.equal(c.calls[1].sql, 'SHOW WARNINGS');
});

test('reader rejects unexpected scope, metadata warnings, and unavailable view explicitly', async () => {
  const wrongScope = connection();
  await assert.rejects(Reader.read(wrongScope, ['users']), {
    code: 'POINTS_REFUND_CASE_SCHEMA_NOT_READY',
    schemaStage: 'trigger_reader_composition',
  });
  assert.equal(wrongScope.calls.length, 0);

  await assert.rejects(Reader.read(connection({ warnings: [{ Code: 1050 }] })), {
    code: 'POINTS_REFUND_CASE_SCHEMA_NOT_READY',
    schemaStage: 'trigger_metadata_warning',
  });
  const unavailable = connection({
    failure: Object.assign(Error('Missing approved view'), { code: 'ER_NO_SUCH_TABLE' }),
  });
  await assert.rejects(Reader.read(unavailable), { code: 'ER_NO_SUCH_TABLE' });
});
