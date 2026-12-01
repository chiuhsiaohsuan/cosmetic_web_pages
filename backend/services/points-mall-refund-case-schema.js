'use strict';

const TABLES = Object.freeze([
  'points_mall_point_holds',
  'points_mall_point_hold_lots',
  'points_mall_refund_evaluations',
  'points_mall_refund_reconciliation_cases',
  'points_mall_refund_case_resolutions',
  'points_mall_refund_hold_impacts',
  'points_mall_refund_substitutes',
  'points_mall_refund_debt_parts',
]);
const PARENTS = Object.freeze([
  'orders', 'users', 'commerce_refunds', 'points_lots', 'points_transactions', 'points_allocations', 'points_redemption_orders',
]);
const ALL_TABLES = Object.freeze([...TABLES, ...PARENTS]);
const COLLATION = 'utf8mb4_0900_ai_ci';

const COLUMNS = Object.freeze({
  points_mall_point_holds: {
    order_id: { parent: ['orders', 'id'] },
    user_id: { parent: ['users', 'id'] },
    points: { type: 'int unsigned' },
    state: { type: "enum('active','consumed','released')" },
    created_at: { type: 'datetime(3)' },
    finalized_at: { type: 'datetime(3)', nullable: true },
    debit_txn_id: { parent: ['points_transactions', 'id'], nullable: true },
  },
  points_mall_point_hold_lots: {
    order_id: { parent: ['orders', 'id'] },
    user_id: { parent: ['users', 'id'] },
    lot_id: { parent: ['points_lots', 'id'] },
    points: { type: 'int unsigned' },
  },
  points_mall_refund_evaluations: {
    refund_id: { parent: ['commerce_refunds', 'id'] },
    source_order_id: { parent: ['orders', 'id'] },
    user_id: { parent: ['users', 'id'] },
    source_lot_id: { parent: ['points_lots', 'id'], nullable: true },
    revoke_txn_id: { parent: ['points_transactions', 'id'], nullable: true },
    outcome: { type: "enum('no_earned_lot','no_recovery','posted')" },
    recovered_points: { type: 'int unsigned' },
    debt_points: { type: 'int unsigned' },
    evaluated_at: { type: 'datetime(3)' },
  },
  points_mall_refund_reconciliation_cases: {
    refund_id: { parent: ['commerce_refunds', 'id'] },
    source_lot_id: { parent: ['points_lots', 'id'] },
    revoke_txn_id: { parent: ['points_transactions', 'id'] },
    unresolved_points: { type: 'int unsigned' },
    reason: { type: "enum('source_allocation_unclassified')" },
    created_at: { type: 'datetime(3)' },
  },
  points_mall_refund_case_resolutions: {
    id: { type: 'bigint unsigned', extra: 'auto_increment' },
    refund_id: { parent: ['commerce_refunds', 'id'] },
    source_lot_id: { parent: ['points_lots', 'id'] },
    classification: { type: "enum('redeemed','reserved')" },
    hold_order_id: { parent: ['orders', 'id'], nullable: true },
    points: { type: 'int unsigned' },
    actor_user_id: { parent: ['users', 'id'] },
    reason: { type: 'varchar(500)' },
    created_at: { type: 'datetime(3)' },
  },
  points_mall_refund_hold_impacts: {
    refund_id: { parent: ['commerce_refunds', 'id'] },
    hold_order_id: { parent: ['orders', 'id'] },
    source_lot_id: { parent: ['points_lots', 'id'] },
    debt_points: { type: 'int unsigned' },
    substitute_points: { type: 'int unsigned' },
  },
  points_mall_refund_substitutes: {
    id: { type: 'bigint unsigned', extra: 'auto_increment' },
    refund_id: { parent: ['commerce_refunds', 'id'] },
    hold_order_id: { parent: ['orders', 'id'] },
    source_lot_id: { parent: ['points_lots', 'id'] },
    revoke_txn_id: { parent: ['points_transactions', 'id'] },
    substitute_lot_id: { parent: ['points_lots', 'id'] },
    points: { type: 'int unsigned' },
  },
  points_mall_refund_debt_parts: {
    id: { type: 'bigint unsigned', extra: 'auto_increment' },
    refund_id: { parent: ['commerce_refunds', 'id'] },
    kind: { type: "enum('redeemed','reserved')" },
    hold_order_id: { parent: ['orders', 'id'], nullable: true },
    source_lot_id: { parent: ['points_lots', 'id'], nullable: true },
    redeemed_guard: {
      type: 'tinyint',
      nullable: true,
      extra: 'STORED GENERATED',
      generationExpression: "casewhenkind='redeemed'then1elsenullend",
    },
    original_points: { type: 'int unsigned' },
    created_at: { type: 'datetime(3)' },
  },
});

const INDEXES = Object.freeze([
  ['points_mall_point_holds', 'PRIMARY', 0, ['order_id']],
  ['points_mall_point_holds', 'uq_mall_point_hold_owner', 0, ['order_id', 'user_id']],
  ['points_mall_point_holds', 'uq_mall_point_hold_debit', 0, ['debit_txn_id']],
  ['points_mall_point_holds', 'idx_mall_point_hold_user', 1, ['user_id', 'state', 'order_id']],
  ['points_mall_point_hold_lots', 'PRIMARY', 0, ['order_id', 'lot_id']],
  ['points_mall_point_hold_lots', 'idx_mall_point_hold_lot', 1, ['lot_id', 'order_id']],
  ['points_mall_refund_evaluations', 'PRIMARY', 0, ['refund_id']],
  ['points_mall_refund_evaluations', 'uq_mall_refund_source', 0, ['refund_id', 'source_lot_id']],
  ['points_mall_refund_evaluations', 'uq_mall_refund_revoke', 0, ['refund_id', 'revoke_txn_id']],
  ['points_mall_refund_evaluations', 'uq_mall_refund_revoke_txn', 0, ['revoke_txn_id']],
  ['points_mall_refund_evaluations', 'idx_mall_refund_user', 1, ['user_id', 'refund_id']],
  ['points_mall_refund_reconciliation_cases', 'PRIMARY', 0, ['refund_id']],
  ['points_mall_refund_reconciliation_cases', 'uq_mall_refund_case_source', 0, ['refund_id', 'source_lot_id']],
  ['points_mall_refund_reconciliation_cases', 'idx_mall_refund_case_pending', 1, ['created_at', 'refund_id']],
  ['points_mall_refund_reconciliation_cases', 'idx_mall_refund_case_source', 1, ['source_lot_id', 'created_at']],
  ['points_mall_refund_case_resolutions', 'PRIMARY', 0, ['id']],
  ['points_mall_refund_case_resolutions', 'idx_mall_refund_case_resolution_refund', 1, ['refund_id', 'id']],
  ['points_mall_refund_case_resolutions', 'idx_mall_refund_case_resolution_source', 1, ['source_lot_id', 'classification', 'created_at']],
  ['points_mall_refund_case_resolutions', 'idx_mall_refund_case_resolution_hold', 1, ['hold_order_id', 'source_lot_id', 'classification']],
  ['points_mall_refund_hold_impacts', 'PRIMARY', 0, ['refund_id', 'hold_order_id', 'source_lot_id']],
  ['points_mall_refund_hold_impacts', 'idx_mall_refund_impact_hold', 1, ['hold_order_id', 'source_lot_id', 'refund_id']],
  ['points_mall_refund_substitutes', 'PRIMARY', 0, ['id']],
  ['points_mall_refund_substitutes', 'uq_mall_substitute_impact', 0, ['refund_id', 'hold_order_id', 'source_lot_id', 'substitute_lot_id']],
  ['points_mall_refund_substitutes', 'uq_mall_substitute_release_source', 0, ['id', 'refund_id', 'hold_order_id', 'source_lot_id', 'revoke_txn_id', 'substitute_lot_id']],
  ['points_mall_refund_substitutes', 'idx_mall_substitute_original', 1, ['revoke_txn_id', 'substitute_lot_id']],
  ['points_mall_refund_debt_parts', 'PRIMARY', 0, ['id']],
  ['points_mall_refund_debt_parts', 'uq_mall_debt_part_refund_id', 0, ['refund_id', 'id']],
  ['points_mall_refund_debt_parts', 'uq_mall_debt_part_impact', 0, ['refund_id', 'kind', 'hold_order_id', 'source_lot_id']],
  ['points_mall_refund_debt_parts', 'uq_mall_debt_part_redeemed_guard', 0, ['refund_id', 'redeemed_guard']],
  ['points_mall_refund_debt_parts', 'idx_mall_debt_part_order', 1, ['refund_id', 'kind', 'created_at', 'id']],
]);

const FOREIGN_KEYS = Object.freeze([
  ['points_mall_point_holds', 'fk_mall_point_hold_order', ['order_id'], 'orders', ['id']],
  ['points_mall_point_holds', 'fk_mall_point_hold_user', ['user_id'], 'users', ['id']],
  ['points_mall_point_holds', 'fk_mall_point_hold_debit', ['debit_txn_id'], 'points_transactions', ['id']],
  ['points_mall_point_hold_lots', 'fk_mall_point_hold_lot_parent', ['order_id', 'user_id'], 'points_mall_point_holds', ['order_id', 'user_id']],
  ['points_mall_point_hold_lots', 'fk_mall_point_hold_lot', ['lot_id'], 'points_lots', ['id']],
  ['points_mall_refund_evaluations', 'fk_mall_refund_order', ['refund_id', 'source_order_id'], 'commerce_refunds', ['id', 'order_id']],
  ['points_mall_refund_evaluations', 'fk_mall_refund_user', ['user_id'], 'users', ['id']],
  ['points_mall_refund_evaluations', 'fk_mall_refund_lot', ['source_lot_id'], 'points_lots', ['id']],
  ['points_mall_refund_evaluations', 'fk_mall_refund_txn', ['revoke_txn_id'], 'points_transactions', ['id']],
  ['points_mall_refund_reconciliation_cases', 'fk_mall_refund_case_source', ['refund_id', 'source_lot_id'], 'points_mall_refund_evaluations', ['refund_id', 'source_lot_id']],
  ['points_mall_refund_reconciliation_cases', 'fk_mall_refund_case_recovery', ['refund_id', 'revoke_txn_id'], 'points_mall_refund_evaluations', ['refund_id', 'revoke_txn_id']],
  ['points_mall_refund_case_resolutions', 'fk_mall_case_resolution_case', ['refund_id', 'source_lot_id'], 'points_mall_refund_reconciliation_cases', ['refund_id', 'source_lot_id']],
  ['points_mall_refund_case_resolutions', 'fk_mall_case_resolution_hold', ['hold_order_id', 'source_lot_id'], 'points_mall_point_hold_lots', ['order_id', 'lot_id']],
  ['points_mall_refund_case_resolutions', 'fk_mall_case_resolution_actor', ['actor_user_id'], 'users', ['id']],
  ['points_mall_refund_hold_impacts', 'fk_mall_impact_refund', ['refund_id'], 'points_mall_refund_evaluations', ['refund_id']],
  ['points_mall_refund_hold_impacts', 'fk_mall_impact_hold', ['hold_order_id', 'source_lot_id'], 'points_mall_point_hold_lots', ['order_id', 'lot_id']],
  ['points_mall_refund_substitutes', 'fk_mall_substitute_impact', ['refund_id', 'hold_order_id', 'source_lot_id'], 'points_mall_refund_hold_impacts', ['refund_id', 'hold_order_id', 'source_lot_id']],
  ['points_mall_refund_substitutes', 'fk_mall_substitute_refund_txn', ['refund_id', 'revoke_txn_id'], 'points_mall_refund_evaluations', ['refund_id', 'revoke_txn_id']],
  ['points_mall_refund_substitutes', 'fk_mall_substitute_allocation', ['revoke_txn_id', 'substitute_lot_id'], 'points_allocations', ['txn_id', 'lot_id']],
  ['points_mall_refund_debt_parts', 'fk_mall_debt_refund', ['refund_id'], 'points_mall_refund_evaluations', ['refund_id']],
  ['points_mall_refund_debt_parts', 'fk_mall_debt_impact', ['refund_id', 'hold_order_id', 'source_lot_id'], 'points_mall_refund_hold_impacts', ['refund_id', 'hold_order_id', 'source_lot_id']],
]);

const CHECKS = Object.freeze([
  ['points_mall_point_holds', 'chk_mall_point_hold_points', 'points between 1 and 2147483647'],
  ['points_mall_point_holds', 'chk_mall_point_hold_state', "(state='active' and finalized_at is null and debit_txn_id is null) or (state='consumed' and finalized_at is not null and finalized_at>=created_at and debit_txn_id is not null) or (state='released' and finalized_at is not null and finalized_at>=created_at and debit_txn_id is null)"],
  ['points_mall_point_hold_lots', 'chk_mall_point_hold_lot_points', 'points between 1 and 2147483647'],
  ['points_mall_refund_evaluations', 'chk_mall_refund_evaluation', "(outcome='no_earned_lot' and source_lot_id is null and revoke_txn_id is null and recovered_points=0 and debt_points=0) or (outcome='no_recovery' and source_lot_id is not null and revoke_txn_id is null and recovered_points=0 and debt_points=0) or (outcome='posted' and source_lot_id is not null and revoke_txn_id is not null and recovered_points between 1 and 2147483647 and debt_points<=recovered_points)"],
  ['points_mall_refund_reconciliation_cases', 'chk_mall_refund_case_points', 'unresolved_points between 1 and 2147483647'],
  ['points_mall_refund_case_resolutions', 'chk_mall_case_resolution_points', "points between 1 and 2147483647 and ((classification='redeemed' and hold_order_id is null) or (classification='reserved' and hold_order_id is not null)) and char_length(trim(reason))>0"],
  ['points_mall_refund_hold_impacts', 'chk_mall_impact_points', 'debt_points<=2147483647 and substitute_points<=2147483647 and debt_points+substitute_points between 1 and 2147483647'],
  ['points_mall_refund_substitutes', 'chk_mall_substitute_points', 'points between 1 and 2147483647'],
  ['points_mall_refund_debt_parts', 'chk_mall_debt_part', "original_points between 1 and 2147483647 and ((kind='redeemed' and hold_order_id is null and source_lot_id is null) or (kind='reserved' and hold_order_id is not null and source_lot_id is not null))"],
]);

const IMMUTABLE = Object.freeze([
  ['points_mall_point_hold_lots', 'trg_mall_point_hold_lot_no_update', 'UPDATE', 'hold allocation is immutable'],
  ['points_mall_point_hold_lots', 'trg_mall_point_hold_lot_no_delete', 'DELETE', 'hold allocation is immutable'],
  ['points_mall_refund_evaluations', 'trg_mall_refund_evaluation_no_update', 'UPDATE', 'refund evaluation is immutable'],
  ['points_mall_refund_evaluations', 'trg_mall_refund_evaluation_no_delete', 'DELETE', 'refund evaluation is immutable'],
  ['points_mall_refund_reconciliation_cases', 'trg_mall_refund_case_no_update', 'UPDATE', 'refund reconciliation case is immutable'],
  ['points_mall_refund_reconciliation_cases', 'trg_mall_refund_case_no_delete', 'DELETE', 'refund reconciliation case is immutable'],
  ['points_mall_refund_case_resolutions', 'trg_mall_refund_case_resolution_no_update', 'UPDATE', 'refund case resolution is immutable'],
  ['points_mall_refund_case_resolutions', 'trg_mall_refund_case_resolution_no_delete', 'DELETE', 'refund case resolution is immutable'],
  ['points_mall_refund_hold_impacts', 'trg_mall_refund_impact_no_update', 'UPDATE', 'refund hold impact is immutable'],
  ['points_mall_refund_hold_impacts', 'trg_mall_refund_impact_no_delete', 'DELETE', 'refund hold impact is immutable'],
  ['points_mall_refund_substitutes', 'trg_mall_refund_substitute_no_update', 'UPDATE', 'refund substitute is immutable'],
  ['points_mall_refund_substitutes', 'trg_mall_refund_substitute_no_delete', 'DELETE', 'refund substitute is immutable'],
  ['points_mall_refund_debt_parts', 'trg_mall_debt_part_no_update', 'UPDATE', 'refund debt part is immutable'],
  ['points_mall_refund_debt_parts', 'trg_mall_debt_part_no_delete', 'DELETE', 'refund debt part is immutable'],
]);

// 038 adds guards to an existing 035 table. Keep validating their full definitions;
// accepting arbitrary extra FKs/triggers would hide a weakened transition guard.
const INDEXES_038 = Object.freeze([
  ['points_mall_point_holds', 'uq_mall_point_hold_owner_debit', 0, ['order_id', 'user_id', 'debit_txn_id']],
  ['points_mall_refund_evaluations', 'uq_mall_refund_evaluation_owner_source', 0, ['refund_id', 'user_id', 'source_lot_id']],
  ['points_mall_refund_debt_parts', 'uq_mall_debt_part_refund_kind_id', 0, ['refund_id', 'kind', 'id']],
]);
const FOREIGN_KEYS_038 = Object.freeze([
  ['points_mall_point_holds', 'fk_mall_point_hold_redemption_owner', ['order_id', 'user_id'], 'points_redemption_orders', ['order_id', 'user_id']],
  ['points_mall_point_holds', 'fk_mall_point_hold_redemption_points', ['order_id', 'user_id', 'points'], 'points_redemption_orders', ['order_id', 'user_id', 'points_spent']],
]);
const TRIGGERS_038 = Object.freeze([
  ['points_mall_point_holds', 'trg_mall_point_hold_no_delete', 'DELETE',
    "BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall point holds cannot be deleted'; END"],
  ['points_mall_point_holds', 'trg_mall_point_hold_transition', 'UPDATE', `BEGIN
 IF OLD.state<>'active' OR NEW.state NOT IN ('consumed','released') OR
    NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.user_id <=> OLD.user_id) OR
    NOT (NEW.points <=> OLD.points) OR NOT (NEW.created_at <=> OLD.created_at) OR
    OLD.finalized_at IS NOT NULL OR OLD.debit_txn_id IS NOT NULL OR
    NEW.finalized_at IS NULL OR NEW.finalized_at<OLD.created_at OR
    (NEW.state='consumed' AND NEW.debit_txn_id IS NULL) OR
    (NEW.state='released' AND NEW.debit_txn_id IS NOT NULL) THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid mall point hold transition';
 END IF;
END`],
]);
function post038(data) {
  return data.foreignKeys.some(r => FOREIGN_KEYS_038.some(x => x[1] === r.CONSTRAINT_NAME)) ||
    data.indexes.some(r => INDEXES_038.some(x => x[1] === r.INDEX_NAME)) ||
    data.triggers.some(r => TRIGGERS_038.some(x => x[1] === r.TRIGGER_NAME));
}

function fail(stage, details = []) {
  throw Object.assign(Error('Points mall refund case schema is not verified'), {
    code: 'POINTS_REFUND_CASE_SCHEMA_NOT_READY',
    status: 503,
    schemaStage: stage,
    differences: details.slice(0, 5),
  });
}

function normalizeSql(value) {
  if (typeof value !== 'string') fail('metadata_syntax');
  let sql = value.replace(/\\'/g, "'").replace(/_utf8mb4(?=')/gi, '')
    .replace(/`/g, '').replace(/\s+/g, '').toLowerCase();
  while (sql.startsWith('(') && sql.endsWith(')')) {
    let depth = 0, wrapsWholeExpression = true;
    for (let i = 0; i < sql.length - 1; i++) {
      if (sql[i] === '(') depth++;
      if (sql[i] === ')') depth--;
      if (depth === 0) { wrapsWholeExpression = false; break; }
    }
    if (!wrapsWholeExpression) break;
    sql = sql.slice(1, -1);
  }
  return sql;
}

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function validate(data, database) {
  if (!data || typeof data !== 'object' ||
      !['tables', 'columns', 'indexes', 'foreignKeys', 'checks', 'triggers']
        .every(name => Array.isArray(data[name])))
    fail('metadata_shape');
  if (typeof database !== 'string' || !database) fail('database');
  if (data.tables.length !== TABLES.length ||
      !TABLES.every(name => data.tables.some(row => row.TABLE_NAME === name &&
        row.TABLE_TYPE === 'BASE TABLE' && row.ENGINE === 'InnoDB' &&
        row.TABLE_COLLATION === COLLATION))) fail('tables');

  const columns = groupBy(data.columns, row => `${row.TABLE_NAME}.${row.COLUMN_NAME}`);
  const allColumns = data.columns;
  for (const [table, rules] of Object.entries(COLUMNS)) {
    const actual = allColumns.filter(row => row.TABLE_NAME === table);
    for (const [name, rule] of Object.entries(rules)) {
      const rows = columns.get(`${table}.${name}`) || [];
      if (rows.length !== 1) fail('column_identity', [{ table, column: name, actual: rows.length }]);
      const row = rows[0], nullable = rule.nullable ? 'YES' : 'NO';
      if (row.IS_NULLABLE !== nullable) fail('column_nullability', [{ table, column: name }]);
      if (rule.parent) {
        const [parentTable, parentColumn] = rule.parent;
        const parent = columns.get(`${parentTable}.${parentColumn}`) || [];
        if (parent.length !== 1 || typeof row.COLUMN_TYPE !== 'string' ||
            typeof parent[0]?.COLUMN_TYPE !== 'string' ||
            row.COLUMN_TYPE !== parent[0].COLUMN_TYPE)
          fail('column_reference_type', [{ table, column: name, parentTable, parentColumn }]);
      } else if (typeof row.COLUMN_TYPE !== 'string' || row.COLUMN_TYPE.toLowerCase() !== rule.type) {
        fail('column_type', [{ table, column: name, expected: rule.type, actual: row.COLUMN_TYPE }]);
      }
      if (row.COLUMN_DEFAULT !== null) fail('column_default', [{ table, column: name }]);
      const expectedExtra = rule.extra || '';
      if (typeof row.EXTRA !== 'string' || row.EXTRA.toLowerCase() !== expectedExtra.toLowerCase())
        fail('column_extra', [{ table, column: name, expected: expectedExtra, actual: row.EXTRA }]);
      if (rule.generationExpression &&
          normalizeSql(row.GENERATION_EXPRESSION) !== rule.generationExpression)
        fail('column_generation', [{ table, column: name }]);
      if (rule.type && /^(?:enum|varchar)\(/.test(rule.type) &&
          (row.CHARACTER_SET_NAME !== 'utf8mb4' || row.COLLATION_NAME !== COLLATION))
        fail('column_collation', [{ table, column: name }]);
    }
    const allowed = new Set(Object.keys(rules));
    if (actual.some(row => !allowed.has(row.COLUMN_NAME)))
      fail('unexpected_column', actual.filter(row => !allowed.has(row.COLUMN_NAME))
        .map(row => ({ table, column: row.COLUMN_NAME })));
  }

  const is038 = post038(data);
  const indexes = groupBy(data.indexes, row => `${row.TABLE_NAME}.${row.INDEX_NAME}`);
  for (const [table, name, nonUnique, expectedColumns] of [...INDEXES, ...(is038 ? INDEXES_038 : [])]) {
    const rows = indexes.get(`${table}.${name}`) || [];
    const ordered = rows.slice().sort((a, b) => Number(a.SEQ_IN_INDEX) - Number(b.SEQ_IN_INDEX));
    if (ordered.length !== expectedColumns.length || !expectedColumns.every((column, i) =>
      ordered[i].COLUMN_NAME === column && Number(ordered[i].SEQ_IN_INDEX) === i + 1 &&
      Number(ordered[i].NON_UNIQUE) === nonUnique && ordered[i].SUB_PART == null &&
      ordered[i].IS_VISIBLE === 'YES' && ordered[i].INDEX_TYPE === 'BTREE'))
      fail('index_definition', [{ table, index: name }]);
  }

  const foreignKeys = groupBy(data.foreignKeys,
    row => `${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`);
  const expectedForeignKeys = [...FOREIGN_KEYS, ...(is038 ? FOREIGN_KEYS_038 : [])];
  if (foreignKeys.size !== expectedForeignKeys.length) fail('foreign_key_count');
  for (const [table, name, sourceColumns, parent, parentColumns] of expectedForeignKeys) {
    const rows = (foreignKeys.get(`${table}.${name}`) || [])
      .slice().sort((a, b) => Number(a.ORDINAL_POSITION) - Number(b.ORDINAL_POSITION));
    if (rows.length !== sourceColumns.length || !sourceColumns.every((column, i) =>
      rows[i].COLUMN_NAME === column && rows[i].REFERENCED_TABLE_SCHEMA === database &&
      rows[i].REFERENCED_TABLE_NAME === parent && rows[i].REFERENCED_COLUMN_NAME === parentColumns[i] &&
      Number(rows[i].ORDINAL_POSITION) === i + 1 &&
      ['RESTRICT', 'NO ACTION'].includes(rows[i].DELETE_RULE) &&
      ['RESTRICT', 'NO ACTION'].includes(rows[i].UPDATE_RULE)))
      fail('foreign_key_definition', [{ table, constraint: name }]);
  }

  if (!Array.isArray(data.checks) || data.checks.length !== CHECKS.length) fail('check_count');
  for (const [table, name, clause] of CHECKS) {
    const rows = data.checks.filter(row => row.TABLE_NAME === table && row.CONSTRAINT_NAME === name);
    if (rows.length !== 1 || rows[0].ENFORCED !== 'YES' ||
        normalizeSql(rows[0].CHECK_CLAUSE) !== normalizeSql(clause))
      fail('check_definition', [{ table, constraint: name }]);
  }

  if (!Array.isArray(data.triggers) || data.triggers.length !== IMMUTABLE.length + (is038 ? TRIGGERS_038.length : 0))
    fail('trigger_count');
  for (const [table, name, event, message] of IMMUTABLE) {
    const rows = data.triggers.filter(row => row.TRIGGER_NAME === name);
    const expectedStatement = new RegExp(
      `^(?:BEGIN\\s+)?SIGNAL\\s+SQLSTATE\\s+'45000'\\s+SET\\s+MESSAGE_TEXT\\s*=\\s*'${message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'\\s*;?\\s*(?:END\\s*;?)?$`, 'i',
    );
    if (rows.length !== 1 || rows[0].TRIGGER_SCHEMA !== database ||
        rows[0].ACTION_TIMING !== 'BEFORE' || rows[0].EVENT_MANIPULATION !== event ||
        rows[0].EVENT_OBJECT_TABLE !== table || rows[0].ACTION_ORIENTATION !== 'ROW' ||
        !expectedStatement.test(String(rows[0].ACTION_STATEMENT).trim()))
      fail('trigger_definition', [{ table, trigger: name }]);
  }
  if (is038) for (const [table, name, event, statement] of TRIGGERS_038) {
    const rows = data.triggers.filter(row => row.TRIGGER_NAME === name);
    if (rows.length !== 1 || rows[0].TRIGGER_SCHEMA !== database || rows[0].ACTION_TIMING !== 'BEFORE' ||
        rows[0].EVENT_MANIPULATION !== event || rows[0].EVENT_OBJECT_TABLE !== table || rows[0].ACTION_ORIENTATION !== 'ROW' ||
        normalizeSql(String(rows[0].ACTION_STATEMENT).replace(/;\s*$/, '')) !== normalizeSql(statement))
      fail('trigger_definition', [{ table, trigger: name }]);
  }
  return true;
}

async function verify(c, options = {}) {
  const readTriggerMetadata = options && typeof options === 'object'
    ? options.readTriggerMetadata : null;
  if (!c || typeof c.query !== 'function' || typeof readTriggerMetadata !== 'function')
    fail('composition');
  const read = async (sql, args = []) => {
    const [rows] = await c.query(sql, args);
    const [warnings] = await c.query('SHOW WARNINGS');
    if (!Array.isArray(rows) || !Array.isArray(warnings)) fail('metadata_shape');
    if (warnings.length) fail('metadata_warning', warnings.map(row => ({ code: row.Code })));
    return rows;
  };
  const [session] = await read(
    'SELECT DATABASE() AS db,@@SESSION.foreign_key_checks AS fk,@@SESSION.sql_mode AS mode',
  );
  if (!session || Number(session.fk) !== 1 ||
      !String(session.mode).split(',').includes('STRICT_TRANS_TABLES'))
    fail('session');
  const allTablesFilter = ` TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${ALL_TABLES.map(() => '?').join(',')})`;
  const caseTablesFilter = ` TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${TABLES.map(() => '?').join(',')})`;
  const tables = await read(
    `SELECT TABLE_NAME,TABLE_TYPE,ENGINE,TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${TABLES.map(() => '?').join(',')})`,
    TABLES,
  );
  const columns = await read(
    `SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,GENERATION_EXPRESSION,CHARACTER_SET_NAME,COLLATION_NAME FROM information_schema.COLUMNS WHERE${allTablesFilter}`,
    ALL_TABLES,
  );
  const indexes = await read(
    `SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,INDEX_TYPE,IS_VISIBLE,SUB_PART FROM information_schema.STATISTICS WHERE${caseTablesFilter}`,
    TABLES,
  );
  const foreignKeys = await read(
    `SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION,k.COLUMN_NAME,k.REFERENCED_TABLE_SCHEMA,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,r.UPDATE_RULE,r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.CONSTRAINT_SCHEMA=DATABASE() AND k.TABLE_NAME IN (${TABLES.map(() => '?').join(',')})`,
    TABLES,
  );
  const checks = await read(
    `SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,k.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS k ON k.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.CONSTRAINT_SCHEMA=DATABASE() AND t.TABLE_NAME IN (${TABLES.map(() => '?').join(',')})`,
    TABLES,
  );
  // The reader must return every trigger on these tables, not only the expected names.
  const triggers = await readTriggerMetadata(c, TABLES);
  validate({ tables, columns, indexes, foreignKeys, checks, triggers }, session.db);
  return Object.freeze({ verified: true, schemaVersion: post038({ foreignKeys, indexes, triggers })
    ? '035/036/038-refund-cases-v2' : '035/036-refund-cases-v1' });
}

module.exports = {
  TABLES,
  COLUMNS,
  INDEXES,
  FOREIGN_KEYS,
  CHECKS,
  IMMUTABLE,
  INDEXES_038,
  FOREIGN_KEYS_038,
  TRIGGERS_038,
  normalizeSql,
  validate,
  verify,
};
