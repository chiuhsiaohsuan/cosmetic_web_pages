'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const sql = (name) => fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8');
test('member migration proposals derive FK type, reject collisions, and require email uniqueness preflight', () => {
  const identity = sql('007_member_identity.proposed.sql'),
    addresses = sql('008_member_addresses.proposed.sql');
  for (const s of [identity, addresses]) {
    assert.match(s, /column_type INTO user_type/);
    assert.match(s, /cosmetic_test_member_/);
    assert.doesNotMatch(s, /CREATE TABLE IF NOT EXISTS|DROP TABLE|TRUNCATE/);
  }
  assert.ok(identity.indexOf('HAVING COUNT(*)>1') < identity.indexOf('ALTER TABLE users'));
  assert.match(identity, /GENERATED ALWAYS AS \(LOWER\(TRIM\(email\)\)\)/);
  assert.match(identity, /email_verified_at DATETIME\(3\) NULL/);
  // UNIQUE alone permits multiple NULL values. The preflight only protects
  // existing rows; subsequent legacy registration must also obey the invariant.
  assert.match(identity, /CHECK \(email IS NOT NULL AND CHAR_LENGTH\(TRIM\(email\)\)>0\)/);
  assert.match(addresses, /PRIMARY KEY\(user_id,request_key\)/);
  assert.match(addresses, /FOREIGN KEY\(user_id,address_id\)/);
});

test('member-only fixture supplies email capacity and reset fields without changing shared fixtures or loading data', () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'member-fixture.proposed.sql'), 'utf8');
  const statements = fixture.split('\n').filter(line => !line.trim().startsWith('--')).join('\n');
  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 6);
  assert.match(statements, /email VARCHAR\(254\) CHARACTER SET utf8mb4 NOT NULL/);
  assert.match(statements, /receiver_email VARCHAR\(254\)/);
  assert.match(statements, /reset_token VARCHAR\(64\)/);
  assert.match(statements, /reset_token_expiry DATETIME\(3\) NULL/);
  assert.doesNotMatch(statements, /IF NOT EXISTS|INSERT|ALTER|DROP|GRANT|CREATE USER|CREATE DATABASE/i);
  assert.match(fs.readFileSync(path.join(__dirname, 'fixture.sql'), 'utf8'), /email VARCHAR\(200\)/);
});
test('new proposals do not modify LINE 004/005/006 audit/reservation structures', () => {
  for (const name of ['007_member_identity.proposed.sql', '008_member_addresses.proposed.sql'])
    assert.doesNotMatch(
      sql(name),
      /(?:ALTER|UPDATE|DELETE FROM|INSERT INTO)\s+(?:line_bindings|notification_outbox|notification_attempts|notification_send_reservations)/i,
    );
  assert.match(sql('001_shipments.sql'), /order_id_type/);
  assert.match(sql('003_payment_method.sql'), /payment_method/);
  assert.match(sql('004_line_outbox.sql'), /line_bindings/);
  assert.match(sql('005_line_claim_send_finalize.sql'), /notification_send_reservations/);
  assert.match(sql('006_line_friendship.sql'), /friendship_confirmed_at DATETIME\(3\) NULL/);
});
