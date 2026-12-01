'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  G = require('../services/sku-legacy-guard');
test('mapped SKU guards never mistake hidden metadata or denied column privilege for a legacy schema', async () => {
  await assert.rejects(
    G.mappedId(
      {
        query: async () => {
          throw Object.assign(Error('denied'), { code: 'ER_COLUMNACCESS_DENIED_ERROR' });
        },
      },
      '1',
    ),
    { code: 'ER_COLUMNACCESS_DENIED_ERROR' },
  );
  await assert.rejects(
    G.mappedId({ query: async () => [[{ family_id: '9007199254743001', sku_version: '1' }]] }, '1'),
    { code: 'SKU_LEGACY_WRITER_BLOCKED' },
  );
});
test('only proven complete pre-021 absence allows old points data; partial migrations fail closed', async () => {
  const missing = () => Object.assign(Error('missing'), { code: 'ER_BAD_FIELD_ERROR' });
  await G.mappedId(
    {
      query: async () => {
        throw missing();
      },
    },
    '1',
  );
  await assert.rejects(
    G.mappedId(
      {
        query: async (sql) => {
          if (sql.startsWith('SELECT family_id FROM')) return [[{ family_id: '10' }]];
          throw missing();
        },
      },
      '1',
    ),
    { code: 'SKU_SCHEMA_NOT_READY' },
  );
});
