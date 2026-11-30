'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../services/sku-schema-contract');

const schema = fs.readFileSync(path.join(__dirname, '../schema/fresh-install-001.sql'), 'utf8');
const definitions = [...schema.matchAll(/CREATE TABLE ([a-z_]+) \(([\s\S]*?)\) ENGINE=InnoDB/g)];
const tables = new Map(definitions.map((match) => [match[1], match[2]]));

function columnType(table, column) {
  const definition = tables.get(table)?.split(/\r?\n/).find((line) =>
    new RegExp('^\\s*' + column + '\\s+', 'i').test(line),
  );
  const match = definition?.match(/^\s*[a-z_]+\s+([a-z]+(?:\([^)]*\))?(?:\s+unsigned)?)/i);
  return match?.[1].toLowerCase().replace(/^int\(\d+\)/, 'int').replace(/^bigint\(\d+\)/, 'bigint');
}

test('fresh schema creates unique InnoDB tables in foreign-key order', () => {
  const names = definitions.map((match) => match[1]);
  assert.equal(names.length, 48);
  assert.equal(new Set(names).size, names.length);
  assert.equal([...schema.matchAll(/^CREATE TRIGGER /gm)].length, 7);
  assert.equal([...schema.matchAll(/^\s*CONSTRAINT\s+\w+\s+CHECK\s*\(/gm)].length, 48);
  const seen = new Set();
  for (const [table, definition] of tables) {
    for (const match of definition.matchAll(/REFERENCES ([a-z_]+)\s*\(/g))
      assert.ok(seen.has(match[1]), `${table} references ${match[1]} before it is created`);
    seen.add(table);
  }
  for (const required of ['users', 'products', 'cart_item', 'orders', 'order_items', 'payments', 'shipments', 'product_families', 'product_media_assets', 'order_requests'])
    assert.ok(tables.has(required), `missing ${required}`);
});

test('fresh schema matches the existing SKU column, constraint, and index contract', () => {
  for (const [table, columns] of Object.entries(contract.columns)) {
    assert.ok(tables.has(table), `missing ${table}`);
    for (const [column, expected] of Object.entries(columns))
      assert.equal(columnType(table, column), expected, `${table}.${column}`);
  }
  for (const name of contract.constraints)
    assert.match(schema, new RegExp('CONSTRAINT\\s+' + name + '\\s+(?:CHECK|FOREIGN KEY)'));
  for (const [name, [table, columns]] of Object.entries(contract.indexes)) {
    const definition = tables.get(table);
    assert.ok(definition, `missing ${table}`);
    const escaped = columns.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(',', '\\s*,\\s*');
    assert.match(definition, new RegExp('(?:UNIQUE\\s+KEY\\s+' + name + '|PRIMARY KEY)\\s*\\(\\s*' + escaped + '\\s*\\)'));
  }
});

test('fresh schema has no seeds, backfills, or upgrade DDL', () => {
  assert.doesNotMatch(schema, /^\s*(?:ALTER|INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/im);
  assert.match(tables.get('skin_analysis_records'), /\bage\b[\s\S]*\bfeel\b[\s\S]*\bproblem\b[\s\S]*\broutine\b[\s\S]*\bskin_type\b/);
  assert.equal(columnType('products', 'price'), 'decimal(12,2)');
  assert.equal(columnType('products', 'member_price'), 'decimal(12,2)');
  assert.equal(columnType('order_items', 'price'), 'decimal(12,2)');
  assert.equal(columnType('order_items', 'regular_price_snapshot'), 'decimal(12,2)');
  assert.equal(columnType('order_items', 'member_price_snapshot'), 'decimal(12,2)');
  assert.match(schema, /CREATE TRIGGER trg_points_txn_no_update/);
  assert.match(schema, /CREATE TRIGGER trg_points_txn_no_delete/);
});