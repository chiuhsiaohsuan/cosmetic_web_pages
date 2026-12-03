'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../services/sku-repository');

// product_code is an ASCII column: a non-ASCII search must not be compared with it (MySQL collation error).
function fake() {
  const sql = [];
  return {
    sql,
    async query(text, args) {
      sql.push({ text, args });
      if (text.includes('COUNT(*)')) return [[{ total: '0' }]];
      return [[]];
    },
  };
}

test('a Chinese search matches family names only', async () => {
  const c = fake();
  await R.list(c, { q: '潔膚露' });
  assert.ok(c.sql.every((s) => !s.text.includes('product_code LIKE')));
  assert.deepEqual(c.sql[0].args, ['%潔膚露%']);
});

test('an ASCII search still matches names and product numbers', async () => {
  const c = fake();
  await R.list(c, { q: 'P1A2' });
  assert.ok(c.sql[0].text.includes('product_code LIKE'));
  assert.deepEqual(c.sql[0].args, ['%P1A2%', '%P1A2%']);
});
