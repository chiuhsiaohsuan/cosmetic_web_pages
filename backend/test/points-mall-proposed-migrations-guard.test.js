'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MIGRATIONS = [
  ['035_points_mall_holds.proposed.sql',
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall holds REVIEW ONLY - no execution approval';"],
  ['036_points_mall_refund_evidence.proposed.sql',
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall refund evidence REVIEW ONLY - no execution approval';"],
  ['037_points_mall_refund_case_trigger_metadata.proposed.sql',
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall refund trigger metadata REVIEW ONLY - no execution approval';"],
  ['038_points_mall_reservation_payment.proposed.sql',
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall reservation/payment REVIEW ONLY - no execution approval';"],
];

function migrationBody(file) {
  return fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8')
    .split(/\r?\n/).filter(line => !line.trimStart().startsWith('--')).join('\n');
}

function tableDefinition(file, table) {
  const source = migrationBody(file);
  const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`CREATE TABLE\\s+${escaped}\\s*\\(([\\s\\S]*?)\\)\\s*ENGINE=`, 'i'));
  assert.ok(match, `${table} must be present in ${file}`);
  return match[1];
}

function assertBalancedParentheses(source, label) {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "'") {
      if (quoted && source[i + 1] === "'") { i++; continue; }
      quoted = !quoted;
    } else if (!quoted && source[i] === '(') depth++;
    else if (!quoted && source[i] === ')') {
      depth--;
      assert.ok(depth >= 0, `${label} closes an unopened parenthesis`);
    }
  }
  assert.equal(quoted, false, `${label} leaves a SQL string open`);
  assert.equal(depth, 0, `${label} leaves parentheses unclosed`);
}

function proposedTables() {
  const tables = new Map();
  for (const [file] of MIGRATIONS) {
    const source = migrationBody(file);
    for (const match of source.matchAll(/CREATE TABLE\s+(\w+)\s*\(([\s\S]*?)\)\s*ENGINE=/gi)) {
      const columns = new Set(match[2].split(/\r?\n/).flatMap(line => {
        const definition = line.trim().match(/^([a-z_]\w*)\s+/i);
        return definition && !/^(?:PRIMARY|UNIQUE|KEY|CONSTRAINT)$/i.test(definition[1])
          ? [definition[1]] : [];
      }));
      tables.set(match[1], columns);
    }
  }
  return tables;
}

test('proposed points mall migrations stop before any DDL', () => {
  for (const [file, guard] of MIGRATIONS) {
    const source = fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8');
    const executable = source.replace(/^\s*--.*$/gm, '').trimStart();
    assert.ok(executable.startsWith(guard), `${file} must retain its first-statement stop guard`);
  }
});

test('case store SQL references only columns defined by the proposed case schema', () => {
  const tables = proposedTables();
  const source = fs.readFileSync(path.join(__dirname, '../services/points-mall-refund-case-store.js'), 'utf8');
  const required = new Map();
  for (const [, sql] of source.matchAll(/`([\s\S]*?)`/g)) {
    const aliases = new Map();
    for (const [, table, alias] of sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]\w*)\s+(?:AS\s+)?([a-z_]\w*)/gi)) {
      if (tables.has(table)) aliases.set(alias, table);
    }
    for (const [, alias, column] of sql.matchAll(/\b([a-z_]\w*)\.([a-z_]\w*)\b/gi)) {
      const table = aliases.get(alias);
      if (table) {
        if (!required.has(table)) required.set(table, new Set());
        required.get(table).add(column);
      }
    }
    const insert = sql.match(/\bINSERT\s+INTO\s+([a-z_]\w*)\s*\(([^)]+)\)/i);
    if (insert && tables.has(insert[1])) {
      if (!required.has(insert[1])) required.set(insert[1], new Set());
      for (const column of insert[2].split(',').map(value => value.trim()))
        required.get(insert[1]).add(column);
    }
  }

  assert.ok(required.size > 0, 'case store SQL must reference proposed tables');
  for (const [table, columns] of required) {
    assert.ok(tables.has(table), `${table} must be present in the proposals`);
    for (const column of columns)
      assert.ok(tables.get(table).has(column), `${table}.${column} must be present in its proposal`);
  }
});

test('proposed case schema preserves hold identity and append-only classification constraints', () => {
  const holds = migrationBody(MIGRATIONS[0][0]);
  const evidence = migrationBody(MIGRATIONS[1][0]);
  const holdHeader = tableDefinition(MIGRATIONS[0][0], 'points_mall_point_holds');
  const holdLots = tableDefinition(MIGRATIONS[0][0], 'points_mall_point_hold_lots');
  const evaluations = tableDefinition(MIGRATIONS[1][0], 'points_mall_refund_evaluations');
  const cases = tableDefinition(MIGRATIONS[1][0], 'points_mall_refund_reconciliation_cases');
  const resolutions = tableDefinition(MIGRATIONS[1][0], 'points_mall_refund_case_resolutions');

  assert.match(holdHeader, /UNIQUE KEY uq_mall_point_hold_owner\(order_id,user_id\)/);
  assert.match(holdHeader, /CONSTRAINT chk_mall_point_hold_state CHECK\([\s\S]*state='active'[\s\S]*state='consumed'[\s\S]*state='released'/);
  assert.match(holdLots, /FOREIGN KEY\(order_id,user_id\)\s+REFERENCES points_mall_point_holds\(order_id,user_id\)/);
  assert.match(holdLots, /FOREIGN KEY\(lot_id\)\s+REFERENCES points_lots\(id\)/);
  assert.match(holds, /CREATE TRIGGER trg_mall_point_hold_lot_no_update BEFORE UPDATE ON points_mall_point_hold_lots/);
  assert.match(holds, /CREATE TRIGGER trg_mall_point_hold_lot_no_delete BEFORE DELETE ON points_mall_point_hold_lots/);

  assert.match(evaluations, /PRIMARY KEY\(refund_id\)/);
  assert.match(cases, /FOREIGN KEY\(refund_id,source_lot_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id,source_lot_id\)/);
  assert.match(cases, /FOREIGN KEY\(refund_id,revoke_txn_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id,revoke_txn_id\)/);
  assert.match(resolutions, /PRIMARY KEY\(id\)/);
  assert.match(resolutions, /KEY idx_mall_refund_case_resolution_refund\(refund_id,id\)/);
  assert.match(resolutions, /FOREIGN KEY\(refund_id,source_lot_id\)\s+REFERENCES points_mall_refund_reconciliation_cases\(refund_id,source_lot_id\)/);
  assert.match(resolutions, /FOREIGN KEY\(hold_order_id,source_lot_id\)\s+REFERENCES points_mall_point_hold_lots\(order_id,lot_id\)/);
  assert.match(resolutions, /CONSTRAINT chk_mall_case_resolution_points CHECK\([\s\S]*classification='redeemed'[\s\S]*classification='reserved'[\s\S]*CHAR_LENGTH\(TRIM\(reason\)\)>0/);
  assert.match(evidence, /CREATE TRIGGER trg_mall_refund_case_resolution_no_update BEFORE UPDATE ON points_mall_refund_case_resolutions/);
  assert.match(evidence, /CREATE TRIGGER trg_mall_refund_case_resolution_no_delete BEFORE DELETE ON points_mall_refund_case_resolutions/);
});

test('proposed trigger metadata view remains guarded, nonupdatable, and target-bound by template', () => {
  const file = '037_points_mall_refund_case_trigger_metadata.proposed.sql';
  const source = fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8');
  const executable = source.replace(/^\s*--.*$/gm, '').trimStart();
  assert.ok(executable.startsWith(MIGRATIONS[2][1]));
  const body = migrationBody(file);
  assert.match(body, /CREATE ALGORITHM=TEMPTABLE SQL SECURITY DEFINER\s+VIEW \{\{TARGET_SCHEMA\}\}\.points_mall_refund_case_trigger_metadata AS/);
  assert.match(body, /FROM information_schema\.TRIGGERS\s+WHERE TRIGGER_SCHEMA='\{\{TARGET_SCHEMA\}\}'/);
  assert.equal((body.match(/\{\{TARGET_SCHEMA\}\}/g) || []).length, 2);
  assert.match(source, /replace both \{\{TARGET_SCHEMA\}\} tokens with the exact, validated DB_NAME/);
  assert.match(source, /do not substitute DATABASE\(\), which follows the/);
  assert.doesNotMatch(body, /TRIGGER_SCHEMA=DATABASE\(\)/);
  for (const table of [
    'points_mall_point_holds', 'points_mall_point_hold_lots',
    'points_mall_refund_evaluations', 'points_mall_refund_reconciliation_cases',
    'points_mall_refund_case_resolutions', 'points_mall_refund_hold_impacts',
    'points_mall_refund_substitutes', 'points_mall_refund_debt_parts',
  ]) assert.match(body, new RegExp(`'${table}'`));
  assert.doesNotMatch(body, /\b(?:OR REPLACE|DROP|ALTER|GRANT|REVOKE|INSERT|UPDATE|DELETE|UNION)\b/i);
});

test('reservation/payment proposal preserves legacy debits and records hold-first payment state', () => {
  const file = '038_points_mall_reservation_payment.proposed.sql';
  const source = migrationBody(file);
  assertBalancedParentheses(source, file);
  const triggerNames = [...source.matchAll(/CREATE TRIGGER\s+(\w+)/gi)].map(match => match[1]);
  assert.equal(new Set(triggerNames).size, triggerNames.length, 'trigger names must be unique');
  const orderAlter = source.slice(source.indexOf('ALTER TABLE points_redemption_orders'),
    source.indexOf('ALTER TABLE points_mall_point_holds'));
  const reportCheck = source.slice(source.indexOf('ALTER TABLE payments'),
    source.indexOf('ALTER TABLE points_redemption_orders'));

  assert.match(orderAlter, /MODIFY COLUMN debit_txn_id BIGINT UNSIGNED NULL/);
  assert.match(orderAlter, /payment_state='legacy'[\s\S]*debit_txn_id IS NOT NULL/);
  assert.match(orderAlter, /payment_state='awaiting_payment'[\s\S]*debit_txn_id IS NULL/);
  assert.match(orderAlter, /payment_due_at=DATE_ADD\(created_at,INTERVAL 24 HOUR\)/);
  assert.match(orderAlter, /FOREIGN KEY\(active_payment_id,order_id,active_payment_kind\)\s+REFERENCES payments\(id,order_id,payment_kind\)/);
  assert.match(orderAlter, /idx_points_redemption_active_payment_fk\(active_payment_id,order_id,active_payment_kind\)/);
  assert.match(reportCheck, /mall_submitted_at DATETIME\(3\)/);
  assert.match(reportCheck, /account_last5 IS NOT NULL AND account_last5 REGEXP/);
  assert.match(reportCheck, /mall_review_due_at>mall_submitted_at/);

  const calendar = tableDefinition(file, 'points_mall_payment_calendar_snapshots');
  assert.match(calendar, /FOREIGN KEY\(calendar_year,revision,version_id\)\s+REFERENCES points_mall_calendar_selection_events\(calendar_year,revision,version_id\)/);
  assert.match(calendar, /idx_points_mall_payment_calendar_payment\(payment_id,order_id,payment_kind\)/);
  assert.match(calendar, /CHECK\(payment_kind='points_mall_shipping'/);

  const events = tableDefinition(file, 'points_mall_payment_events');
  assert.match(events, /UNIQUE KEY uq_points_mall_payment_event_key\(event_key\)/);
  assert.match(events, /review_overdue_alerted/);
  assert.match(events, /idx_points_mall_payment_event_payment\(payment_id,order_id,payment_kind\)/);
  assert.match(source, /trg_points_mall_payment_report_pin BEFORE UPDATE ON payments/);
  assert.match(source, /trg_mall_stock_hold_transition BEFORE UPDATE ON points_mall_stock_holds/);
  assert.match(source, /trg_mall_stock_hold_no_delete BEFORE DELETE ON points_mall_stock_holds/);
  assert.match(source, /FOREIGN KEY\(release_order_id,user_id\)\s+REFERENCES points_mall_hold_release_events\(order_id,user_id\)/);
  assert.doesNotMatch(source, /stock_movement_id/);
  assert.equal((source.match(/CREATE TRIGGER trg_points_mall_calendar_snapshot_no_update/g) || []).length, 1);
});

test('approved payment policy: multi-SKU sidecar, free shipping, optional payer, in-window resubmission', () => {
  const source = migrationBody('038_points_mall_reservation_payment.proposed.sql');
  const orderAlter = source.slice(source.indexOf('ALTER TABLE points_redemption_orders'),
    source.indexOf('ALTER TABLE points_mall_point_holds'));
  const paymentAlter = source.slice(source.indexOf('ALTER TABLE payments'),
    source.indexOf('ALTER TABLE points_redemption_orders'));
  const pointHolds = source.slice(source.indexOf('ALTER TABLE points_mall_point_holds'),
    source.indexOf('ALTER TABLE points_mall_stock_holds'));
  // multi-SKU: legacy keeps strict single-product contract; non-legacy rows must null all of it
  assert.match(orderAlter, /DROP CHECK chk_points_redemption_values,/);
  assert.match(orderAlter, /MODIFY COLUMN product_id INT NULL[\s\S]*MODIFY COLUMN quantity INT NULL[\s\S]*MODIFY COLUMN points_each INT UNSIGNED NULL/);
  assert.match(orderAlter, /payment_state='legacy' AND product_id IS NOT NULL AND quantity IS NOT NULL AND quantity>0 AND\s+points_each IS NOT NULL AND points_spent=points_each\*quantity/);
  assert.match(orderAlter, /payment_state<>'legacy' AND product_id IS NULL AND quantity IS NULL AND points_each IS NULL AND\s+order_item_id IS NULL AND points_spent>0/);
  assert.match(pointHolds, /FOREIGN KEY\(order_id,user_id,points\)\s+REFERENCES points_redemption_orders\(order_id,user_id,points_spent\)/);
  // free shipping: explicit state, no due time or payment, debit required
  assert.match(orderAlter, /'no_payment_required','reserving_no_payment'\)\s+NOT NULL DEFAULT 'legacy'/);
  assert.match(orderAlter, /payment_state='reserving_no_payment' AND shipping_fee=0[\s\S]*?payment_due_at IS NULL AND active_payment_id IS NULL AND\s+active_payment_kind IS NULL AND debit_txn_id IS NULL/);
  // debit is created by hold consume; the sidecar binds it afterwards through a consumed-hold check
  assert.doesNotMatch(pointHolds, /fk_mall_point_hold_redemption_debit/);
  assert.match(source, /CREATE TRIGGER trg_points_redemption_bind_debit BEFORE UPDATE ON points_redemption_orders/);
  assert.match(source, /h\.state='consumed' AND h\.debit_txn_id=NEW\.debit_txn_id/);
  assert.match(source, /OLD\.payment_state='reserving_no_payment' AND NEW\.payment_state NOT IN \('reserving_no_payment','no_payment_required'\)/);
  assert.match(orderAlter, /payment_state='no_payment_required' AND shipping_fee=0 AND shipping_payment_status='not_required'[\s\S]*?payment_due_at IS NULL AND active_payment_id IS NULL AND\s+active_payment_kind IS NULL AND debit_txn_id IS NOT NULL/);
  assert.doesNotMatch(orderAlter, /payment_state IN \([^)]*no_payment_required/);
  // optional payer name only for mall reports; legacy payments keep it required
  assert.match(paymentAlter, /MODIFY COLUMN payer_name VARCHAR\(200\) NULL/);
  assert.match(paymentAlter, /payment_kind='order_payment' AND payer_name IS NOT NULL/);
  assert.match(paymentAlter, /payer_name IS NULL OR CHAR_LENGTH\(TRIM\(payer_name\)\)>0/);
  // reports are new rows only inside the original deadline, never for free/other states
  assert.match(source, /trg_points_mall_payment_report_insert_guard BEFORE INSERT ON payments/);
  assert.match(source, /v_state<>'awaiting_payment'[\s\S]*NEW\.mall_submitted_at>=v_due/);
  // single overdue alert per payment, delivered through the existing in-site notification table
  assert.match(source, /UNIQUE KEY uq_points_mall_payment_event_payment_type\(payment_id,event_type\)/);
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'migrations',
    '038_points_mall_reservation_payment.proposed.sql'), 'utf8'), /member_notifications/);
  assert.doesNotMatch(source, /commerce_notifications|CREATE TABLE \w*notification/i);
});

test('reservation proposal pins redeemed refund evidence and closes nullable CHECK branches', () => {
  const file = '038_points_mall_reservation_payment.proposed.sql';
  const source = migrationBody(file);
  const sources = tableDefinition(file, 'points_mall_refund_debt_sources');
  const strictReversal = source.slice(source.indexOf('ADD CONSTRAINT chk_mall_release_reversal_kind_strict'),
    source.indexOf('-- A redeemed debt part is aggregate'));

  assert.match(strictReversal, /refund_recovery_txn_id IS NOT NULL AND refund_recovery_txn_id=source_txn_id/);
  assert.match(source, /effective_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at>effective_at/);
  assert.match(sources, /FOREIGN KEY\(refund_id,debt_kind,debt_part_id\)\s+REFERENCES points_mall_refund_debt_parts\(refund_id,kind,id\)/);
  assert.match(sources, /FOREIGN KEY\(refund_id,user_id,source_lot_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id,user_id,source_lot_id\)/);
  assert.match(sources, /FOREIGN KEY\(source_txn_id,user_id,source_type\)\s+REFERENCES points_transactions\(id,user_id,type\)/);
  assert.match(sources, /FOREIGN KEY\(source_txn_id,source_lot_id\)\s+REFERENCES points_allocations\(txn_id,lot_id\)/);
  assert.match(sources, /debt_kind ENUM\('redeemed','reserved'\)/);
  assert.match(sources, /source_type ENUM\('earn','activate','redeem','expire','revoke','adjust','reversal'\)/);
  assert.match(source, /trg_mall_refund_debt_source_no_update BEFORE UPDATE ON points_mall_refund_debt_sources/);
  assert.match(source, /trg_mall_refund_debt_source_no_delete BEFORE DELETE ON points_mall_refund_debt_sources/);
});

// Constraint model bound to the SQL text above; it is NOT a MySQL result.
function stockHoldModel() {
  const schema = tableDefinition('035_points_mall_holds.proposed.sql', 'points_mall_stock_holds');
  assert.match(schema, /PRIMARY KEY\(order_item_id\)/);
  assert.doesNotMatch(schema, /UNIQUE KEY uq_mall_stock_hold_debit\(/);
  const items = new Map([[11, { order: 1, product: 7 }], [12, { order: 1, product: 8 }], [21, { order: 2, product: 7 }]]);
  const state = { holds: new Map(), points: new Map([[1, 'active'], [2, 'active']]), releases: new Set() };
  const insert = (h, failAfter) => {
    const item = items.get(h.item);
    if (state.holds.has(h.item)) throw new Error('duplicate order_item PK');
    if (!item || item.order !== h.order || item.product !== h.product) throw new Error('fk_mall_stock_hold_item_identity');
    if (!state.points.has(h.order)) throw new Error('fk_mall_stock_hold_points');
    state.holds.set(h.item, { ...h, state: 'active' });
    if (failAfter) throw new Error('simulated write failure');
  };
  const tx = fn => {
    const snapshot = new Map([...state.holds].map(([k, v]) => [k, { ...v }]));
    try { fn(); } catch (error) { state.holds = snapshot; throw error; }
  };
  return { state, insert, tx };
}

test('one order may hold several SKUs, each with its own movement and shared debit', () => {
  const { state, insert, tx } = stockHoldModel();
  tx(() => { insert({ order: 1, item: 11, product: 7 }); insert({ order: 1, item: 12, product: 8 }); });
  assert.equal(state.holds.size, 2);
  const release = migrationBody('038_points_mall_reservation_payment.proposed.sql');
  assert.match(release, /FOREIGN KEY\(order_id,user_id,debit_txn_id\)\s+REFERENCES points_mall_point_holds\(order_id,user_id,debit_txn_id\)/);
  assert.throws(() => tx(() => insert({ order: 1, item: 11, product: 7 })), /duplicate/);
});

test('a partial multi-item reservation rolls back every row', () => {
  const { state, insert, tx } = stockHoldModel();
  assert.throws(() => tx(() => { insert({ order: 1, item: 11, product: 7 }); insert({ order: 1, item: 12, product: 8 }, true); }), /simulated/);
  assert.equal(state.holds.size, 0);
});

test('stock holds reject items that belong to another order or product', () => {
  const { insert, tx } = stockHoldModel();
  assert.throws(() => tx(() => insert({ order: 1, item: 21, product: 7 })), /item_identity/);
  assert.throws(() => tx(() => insert({ order: 2, item: 21, product: 8 })), /item_identity/);
  assert.match(migrationBody('038_points_mall_reservation_payment.proposed.sql'),
    /FOREIGN KEY\(order_item_id,order_id,product_id\)\s+REFERENCES order_items\(id,order_id,product_id\)/);
});
