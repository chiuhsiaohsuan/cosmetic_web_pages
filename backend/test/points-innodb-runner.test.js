'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('./points-innodb-checks.cjs');

const DB = 'cosmetic_test_points_x';
const WANTED = {
  points_lots: 'SELECT, INSERT, UPDATE (effective_at, expires_at, voided_at)',
  points_transactions: 'SELECT, INSERT',
  products: 'SELECT',
};
const U = "TO `app`@`127.0.0.1`";
const good = () => [
  `GRANT USAGE ON *.* ${U}`,
  `GRANT SELECT, INSERT, UPDATE (\`voided_at\`, \`effective_at\`, \`expires_at\`) ON \`${DB}\`.\`points_lots\` ${U}`,
  `GRANT SELECT, INSERT ON \`${DB}\`.\`points_transactions\` ${U}`,
  `GRANT SELECT ON \`${DB}\`.\`products\` ${U}`,
];

test('grants: column order and mysql2 row-object format do not matter', () => {
  assert.deepEqual(C.compareGrants(good(), WANTED, DB), []);
  const asObjects = good().map(g => ({ 'Grants for app@127.0.0.1': g }));
  assert.deepEqual(C.compareGrants(asObjects, WANTED, DB), []);
  assert.deepEqual(C.compareGrants(good().reverse(), WANTED, DB), []);
});

test('grants: a missing privilege or column fails', () => {
  const rows = good(); rows[2] = `GRANT SELECT ON \`${DB}\`.\`points_transactions\` ${U}`;
  assert.ok(C.compareGrants(rows, WANTED, DB).some(p => p === 'missing points_transactions: INSERT'));
  const cols = good(); cols[1] = cols[1].replace(', `expires_at`', '');
  assert.ok(C.compareGrants(cols, WANTED, DB).some(p => p.startsWith('missing points_lots')));
  assert.ok(C.compareGrants(good().slice(0, 3), WANTED, DB).some(p => p.startsWith('missing products')));
});

test('grants: any extra privilege, column, table, or option fails', () => {
  const extraPriv = good(); extraPriv[2] = `GRANT SELECT, INSERT, DELETE ON \`${DB}\`.\`points_transactions\` ${U}`;
  assert.ok(C.compareGrants(extraPriv, WANTED, DB).includes('extra points_transactions: DELETE'));
  const extraCol = good(); extraCol[1] = extraCol[1].replace('`voided_at`', '`voided_at`, `points`');
  assert.ok(C.compareGrants(extraCol, WANTED, DB).some(p => p.startsWith('extra points_lots')));
  assert.ok(C.compareGrants([...good(), `GRANT SELECT ON \`${DB}\`.\`users\` ${U}`], WANTED, DB).includes('unexpected table grant: users'));
  const opt = good(); opt[3] += ' WITH GRANT OPTION';
  assert.ok(C.compareGrants(opt, WANTED, DB).some(p => p.startsWith('GRANT OPTION')));
  assert.ok(C.compareGrants([...good(), `GRANT DROP ON \`${DB}\`.\`points_lots\` ${U}`], WANTED, DB).includes('extra points_lots: DROP'));
});

test('grants: global, database-wide and cross-schema grants fail', () => {
  assert.ok(C.compareGrants([...good(), `GRANT SELECT ON *.* ${U}`], WANTED, DB).some(p => p.startsWith('global privilege')));
  assert.ok(C.compareGrants([...good(), `GRANT SELECT ON \`${DB}\`.* ${U}`], WANTED, DB).some(p => p.startsWith('database-wide')));
  assert.ok(C.compareGrants([...good(), `GRANT SELECT ON \`other_db\`.* ${U}`], WANTED, DB).some(p => p.startsWith('grant on another schema')));
  assert.ok(C.compareGrants([...good(), `GRANT SELECT ON \`mysql\`.\`user\` ${U}`], WANTED, DB).some(p => p.startsWith('grant on another schema')));
  assert.ok(C.compareGrants([...good(), `GRANT INSERT ON \`performance_schema\`.\`setup_actors\` ${U}`], WANTED, DB).some(p => p.startsWith('grant on another schema')));
});

test('grants: garbage rows are reported, not ignored', () => {
  assert.ok(C.compareGrants([...good(), 'something odd'], WANTED, DB).some(p => p.startsWith('unparseable')));
});

test('readonly: only SELECT on the listed tables', () => {
  const ok = [`GRANT USAGE ON *.* TO \`ro\`@\`h\``, `GRANT SELECT ON \`${DB}\`.\`a\` TO \`ro\`@\`h\``, `GRANT SELECT ON \`${DB}\`.\`b\` TO \`ro\`@\`h\``];
  assert.deepEqual(C.compareReadonlyGrants(ok, ['a', 'b'], DB), []);
  assert.ok(C.compareReadonlyGrants([...ok, `GRANT INSERT ON \`${DB}\`.\`a\` TO \`ro\`@\`h\``], ['a', 'b'], DB).includes('extra a: INSERT'));
  assert.ok(C.compareReadonlyGrants(ok.slice(0, 2), ['a', 'b'], DB).includes('missing b: SELECT'));
});

test('visible databases: default system schemas are fine, others are not', () => {
  assert.deepEqual(C.checkVisibleDatabases([{ Database: DB }, { Database: 'information_schema' }, { Database: 'performance_schema' }], DB), []);
  assert.deepEqual(C.checkVisibleDatabases([DB, 'information_schema'], DB), []);
  assert.ok(C.checkVisibleDatabases([DB, 'information_schema', 'mysql'], DB).includes('unexpected visible schema: mysql'));
  assert.ok(C.checkVisibleDatabases([DB, 'sys'], DB).length === 1);
  assert.ok(C.checkVisibleDatabases(['information_schema'], DB).includes('own database not visible'));
});

test('parseOnly: selects known scenarios and rejects the rest', () => {
  const known = ['a', 'b', 'c'];
  assert.equal(C.parseOnly(['--run'], known), null);
  assert.deepEqual(C.parseOnly(['--only=c,a'], known), ['a', 'c']);
  assert.throws(() => C.parseOnly(['--only=z'], known));
  assert.throws(() => C.parseOnly(['--only='], known));
  assert.throws(() => C.parseOnly(['--only=a,a'], known));
});

test('runner grant mirror equals the grant plan documented in 011', () => {
  const fs = require('node:fs'), path = require('node:path');
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/011_member_points.proposed.sql'), 'utf8');
  const doc = {}; let cur = null;
  for (const line of sql.split(/\r?\n/)) {
    const m = line.match(/^--\s{3}(points_\w+):\s+(.*)$/);
    if (m) { cur = m[1]; doc[cur] = m[2].trim(); continue; }
    const cont = line.match(/^--\s{20,}(\S.*)$/);
    if (cont && cur) doc[cur] += ' ' + cont[1].trim(); else if (!line.startsWith('--')) cur = null; else if (!cont) cur = null;
  }
  const src = fs.readFileSync(path.join(__dirname, 'points-innodb.cjs'), 'utf8');
  const block = src.match(/const APP_GRANTS = \{([^]+?)\n\};/)[1], mirror = {};
  for (const m of block.matchAll(/^\s+(\w+): '([^']+)',?$/gm)) mirror[m[1]] = m[2];
  const { products, ...pointsOnly } = mirror;
  assert.equal(products, 'SELECT');
  assert.deepEqual(Object.keys(doc).sort(), Object.keys(pointsOnly).sort());
  const rows = Object.entries(pointsOnly).map(([t, s]) => 'GRANT ' + s + ' ON `' + DB + '`.`' + t + '` TO `a`@`h`');
  assert.deepEqual(C.compareGrants(rows, doc, DB), []);
});
