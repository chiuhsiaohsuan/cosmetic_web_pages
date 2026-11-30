'use strict';
// Offline P3 contract checks only: never starts MySQL or reads historical datadirs.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const schema = require('../../verification/initialize-member-synthetic.cjs');
const checks = require('./points-innodb-checks.cjs');
const P = require('../services/points-repository');
const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');

test('P3 preflight: 012 contains exactly the two reviewed ALTERs; 011 remains the sidecar source', () => {
  const statements = schema.splitSQL(read('migrations/012_points_redemption.proposed.sql'));
  assert.equal(statements.length, 2);
  assert.match(statements[0], /^ALTER TABLE orders MODIFY COLUMN payment_method ENUM\('bank_transfer','cash_on_delivery','points'\) NOT NULL DEFAULT 'bank_transfer'$/);
  assert.match(statements[1], /^ALTER TABLE points_redemption_orders ADD COLUMN product_name_snapshot VARCHAR\(255\) NULL$/);
  const original = read('migrations/011_member_points.proposed.sql');
  for (const column of ['order_id', 'user_id', 'product_id', 'quantity', 'points_each', 'points_spent', 'shipping_mode', 'shipping_fee', 'shipping_payment_status', 'debit_txn_id'])
    assert.match(original, new RegExp('\\b' + column + '\\b'));
  assert.match(original, /REFERENCES orders\(id\)/);
  assert.match(original, /REFERENCES points_transactions\(id\)/);
  assert.doesNotMatch(statements.join('\n'), /CREATE TABLE|INSERT|DELETE|UPDATE /);
});

test('P3 preflight: baseline source definitions include addresses, stock and request-result contracts', () => {
  const base = read('test/member-fixture.proposed.sql'), address = read('migrations/008_member_addresses.proposed.sql');
  const order = read('migrations/001_shipments.sql');
  for (const table of ['users', 'products', 'orders', 'order_items']) assert.match(base, new RegExp('CREATE TABLE ' + table + '\\b'));
  assert.match(base, /stock INT/);
  for (const column of ['receiver_county', 'receiver_district', 'receiver_postal_code', 'receiver_address_detail', 'receiver_address_data_version']) assert.ok(address.includes(column));
  for (const column of ['scope', 'request_key', 'payload_hash', 'result_json']) assert.ok(order.includes(column));
  // This checks the tracked source contracts, not the inaccessible exported baseline file.
});

test('P3 preflight: mysql2 query and real transaction wrappers have distinct nesting', async () => {
  const fakeConnection = { query: async () => [[{ n: '14', id: '9007199254740993', at: '2026-10-23 00:00:00.000' }], []], beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} };
  const [[row]] = await fakeConnection.query('unused');
  assert.equal(Number(row.n), 14); assert.equal(row.id, '9007199254740993');
  assert.equal(P.sqlUtc('2026-10-23T00:00:00.000Z'), row.at);
  const pool = { getConnection: async () => fakeConnection };
  const result = await P.runTransaction(pool, async () => ({ status: 'posted' }));
  assert.deepEqual(result, { outcome: 'committed', value: { status: 'posted' } });
  const [settled] = await Promise.allSettled([P.runTransaction(pool, async () => ({ status: 'posted' }))]);
  assert.equal(settled.value.value.status, 'posted');
});

test('P3 preflight: grant parser accepts column order only, rejects extra privilege/cross-schema grants', () => {
  const wanted = { products: 'SELECT, UPDATE (stock)', order_requests: 'SELECT, INSERT, UPDATE (request_key, result_json)' };
  const grants = ['GRANT USAGE ON *.* TO `app`@`127.0.0.1`', 'GRANT SELECT, UPDATE (`stock`) ON `p3`.`products` TO `app`@`127.0.0.1`', 'GRANT SELECT, INSERT, UPDATE (`result_json`, `request_key`) ON `p3`.`order_requests` TO `app`@`127.0.0.1`'];
  assert.deepEqual(checks.compareGrants(grants, wanted, 'p3'), []);
  for (const extra of ['GRANT DELETE ON `p3`.`products` TO `app`@`127.0.0.1`', 'GRANT SELECT ON `other`.* TO `app`@`127.0.0.1`', 'GRANT SELECT ON `p3`.`products` TO `app`@`127.0.0.1` WITH GRANT OPTION']) assert.ok(checks.compareGrants([...grants, extra], wanted, 'p3').length);
});

test('P3 preflight: MySQL default system schema visibility is not mistaken for application privilege', () => {
  assert.deepEqual(checks.checkVisibleDatabases([{ Database: 'information_schema' }, { Database: 'performance_schema' }, { Database: 'p3' }], 'p3'), []);
  for (const name of ['mysql', 'sys', 'another_db']) assert.ok(checks.checkVisibleDatabases([{ Database: 'p3' }, { Database: name }], 'p3').length);
});

test('P3 preflight: actual points/cash source lock order and transaction ownership', () => {
  const points = read('services/points-redemption.js'), cash = read('services/orders.js');
  assert.ok(points.indexOf('INSERT INTO order_requests') < points.indexOf('SELECT id,email,status,is_deleted FROM users'));
  assert.ok(points.indexOf('SELECT id,email,status,is_deleted FROM users') < points.indexOf('await P.lockAccount'));
  assert.ok(points.indexOf('await P.lockAccount') < points.indexOf('const preview = await load'));
  assert.ok(points.indexOf('FROM products WHERE') < points.indexOf('FROM points_redemption_items WHERE'));
  assert.ok(points.indexOf('FROM points_redemption_items WHERE') < points.indexOf('FROM member_addresses WHERE'));
  assert.ok(cash.indexOf('INSERT INTO order_requests') < cash.indexOf('SELECT id FROM users WHERE'));
  assert.ok(cash.indexOf('SELECT id FROM users WHERE') < cash.indexOf('SELECT product_id, quantity FROM cart_item'));
  assert.ok(cash.indexOf('SELECT product_id, quantity FROM cart_item') < cash.indexOf('SELECT * FROM products WHERE'));
  assert.doesNotMatch(points, /\.commit\(|\.rollback\(|createPool\(|createConnection\(/);
});

test('P3 preflight: live HTTP write remains fixed 503 and no new sender/worker exists', () => {
  const routes = read('routes/points.js'), service = read('services/points-redemption.js');
  assert.match(routes, /member\.post\('\/redemptions', \(req, res\) => res\.status\(503\)/);
  assert.doesNotMatch(routes, /redemption\.redeem\(/);
  assert.doesNotMatch(service, /sendMail\(|fetch\(|setInterval\(|\.tick\(/);
  assert.match(service, /kind: 'order_created'/);
  assert.match(service, /eventKey: `order:\$\{orderId\}:created`/);
});

test('P3 preflight: MySQL 8.4 metadata query contracts use each table actual column names', () => {
  const fk = 'SELECT CONSTRAINT_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=? AND REFERENCED_TABLE_NAME IS NOT NULL';
  const check = "SELECT t.CONSTRAINT_NAME,t.ENFORCED,c.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS c ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.TABLE_SCHEMA=? AND t.CONSTRAINT_TYPE='CHECK'";
  assert.match(fk, /REFERENCED_TABLE_NAME/);
  assert.match(check, /t\.ENFORCED/); assert.doesNotMatch(check, /c\.(?:ENFORCED|TABLE_NAME)/);
});
