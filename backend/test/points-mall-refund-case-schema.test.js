'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Schema = require('../services/points-mall-refund-case-schema');

const DATABASE = 'synthetic';
const PARENT_TYPES = {
  'orders.id': 'int',
  'users.id': 'int',
  'commerce_refunds.id': 'bigint unsigned',
  'commerce_refunds.order_id': 'int',
  'points_lots.id': 'bigint unsigned',
  'points_transactions.id': 'bigint unsigned',
  'points_allocations.txn_id': 'bigint unsigned',
  'points_allocations.lot_id': 'bigint unsigned',
};

function metadata() {
  const tables = Schema.TABLES.map(TABLE_NAME => ({
    TABLE_NAME, TABLE_TYPE: 'BASE TABLE', ENGINE: 'InnoDB', TABLE_COLLATION: 'utf8mb4_0900_ai_ci',
  }));
  const columns = [];
  for (const [key, COLUMN_TYPE] of Object.entries(PARENT_TYPES)) {
    const [TABLE_NAME, COLUMN_NAME] = key.split('.');
    columns.push({
      TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE: 'NO', COLUMN_DEFAULT: null,
      EXTRA: '', GENERATION_EXPRESSION: '', CHARACTER_SET_NAME: null, COLLATION_NAME: null,
    });
  }
  for (const [TABLE_NAME, rules] of Object.entries(Schema.COLUMNS)) {
    for (const [COLUMN_NAME, rule] of Object.entries(rules)) {
      const COLUMN_TYPE = rule.parent ? PARENT_TYPES[rule.parent.join('.')] : rule.type;
      const textual = COLUMN_TYPE.startsWith('enum(') || COLUMN_TYPE.startsWith('varchar(');
      columns.push({
        TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE: rule.nullable ? 'YES' : 'NO',
        COLUMN_DEFAULT: null, EXTRA: rule.extra || '',
        GENERATION_EXPRESSION: rule.generationExpression || '',
        CHARACTER_SET_NAME: textual ? 'utf8mb4' : null,
        COLLATION_NAME: textual ? 'utf8mb4_0900_ai_ci' : null,
      });
    }
  }
  const indexes = Schema.INDEXES.flatMap(([TABLE_NAME, INDEX_NAME, NON_UNIQUE, names]) =>
    names.map((COLUMN_NAME, index) => ({
      TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX: index + 1, COLUMN_NAME,
      INDEX_TYPE: 'BTREE', IS_VISIBLE: 'YES', SUB_PART: null,
    })));
  const foreignKeys = Schema.FOREIGN_KEYS.flatMap(
    ([TABLE_NAME, CONSTRAINT_NAME, columns, parent, parentColumns]) =>
      columns.map((COLUMN_NAME, index) => ({
        TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION: index + 1, COLUMN_NAME,
        REFERENCED_TABLE_SCHEMA: DATABASE, REFERENCED_TABLE_NAME: parent,
        REFERENCED_COLUMN_NAME: parentColumns[index], UPDATE_RULE: 'RESTRICT', DELETE_RULE: 'RESTRICT',
      })),
  );
  const checks = Schema.CHECKS.map(([TABLE_NAME, CONSTRAINT_NAME, CHECK_CLAUSE]) => ({
    TABLE_NAME, CONSTRAINT_NAME, CHECK_CLAUSE, ENFORCED: 'YES',
  }));
  const triggers = Schema.IMMUTABLE.map(([EVENT_OBJECT_TABLE, TRIGGER_NAME, EVENT_MANIPULATION, message]) => ({
    TRIGGER_SCHEMA: DATABASE, TRIGGER_NAME, ACTION_TIMING: 'BEFORE', EVENT_MANIPULATION,
    EVENT_OBJECT_TABLE, ACTION_ORIENTATION: 'ROW',
    ACTION_STATEMENT: `SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='${message}';`,
  }));
  return { tables, columns, indexes, foreignKeys, checks, triggers };
}

test('complete case schema metadata validates regardless of row ordering', () => {
  const data = metadata();
  assert.equal(Schema.validate(data, DATABASE), true);
  for (const key of ['tables', 'columns', 'indexes', 'foreignKeys', 'checks', 'triggers'])
    data[key].reverse();
  assert.equal(Schema.validate(data, DATABASE), true);
});

test('case schema rejects ID type drift, hidden indexes, changed foreign keys, and weakened checks', () => {
  const wrongType = metadata();
  wrongType.columns.find(row => row.TABLE_NAME === 'points_mall_point_holds' &&
    row.COLUMN_NAME === 'order_id').COLUMN_TYPE = 'bigint unsigned';
  assert.throws(() => Schema.validate(wrongType, DATABASE), { schemaStage: 'column_reference_type' });

  const hiddenIndex = metadata();
  hiddenIndex.indexes.find(row => row.INDEX_NAME === 'uq_mall_point_hold_owner').IS_VISIBLE = 'NO';
  assert.throws(() => Schema.validate(hiddenIndex, DATABASE), { schemaStage: 'index_definition' });

  const wrongForeignKey = metadata();
  wrongForeignKey.foreignKeys.find(row => row.CONSTRAINT_NAME === 'fk_mall_case_resolution_case')
    .DELETE_RULE = 'CASCADE';
  assert.throws(() => Schema.validate(wrongForeignKey, DATABASE), {
    schemaStage: 'foreign_key_definition',
  });

  const weakenedCheck = metadata();
  weakenedCheck.checks.find(row => row.CONSTRAINT_NAME === 'chk_mall_case_resolution_points')
    .CHECK_CLAUSE += ' OR 1=1';
  assert.throws(() => Schema.validate(weakenedCheck, DATABASE), { schemaStage: 'check_definition' });
});

test('case schema requires exact append-only trigger behavior and target schema', () => {
  const data = metadata();
  data.triggers.find(row => row.TRIGGER_NAME === 'trg_mall_refund_case_resolution_no_delete')
    .ACTION_STATEMENT = "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='different';";
  assert.throws(() => Schema.validate(data, DATABASE), { schemaStage: 'trigger_definition' });

  const wrongSchema = metadata();
  wrongSchema.triggers[0].TRIGGER_SCHEMA = 'unapproved_schema';
  assert.throws(() => Schema.validate(wrongSchema, DATABASE), {
    schemaStage: 'trigger_definition',
  });
});

test('metadata verification requires an explicit trigger metadata reader', async () => {
  await assert.rejects(Schema.verify({ query: async () => { throw Error('must not query'); } }), {
    code: 'POINTS_REFUND_CASE_SCHEMA_NOT_READY',
    schemaStage: 'composition',
  });
});

test('metadata verification uses the supplied read-only trigger reader and rejects warnings', async () => {
  const data = metadata();
  const calls = [];
  const connection = {
    async query(sql, args = []) {
      calls.push({ sql, args });
      if (sql === 'SHOW WARNINGS') return [[]];
      if (sql.startsWith('SELECT DATABASE()'))
        return [[{ db: DATABASE, fk: 1, mode: 'STRICT_TRANS_TABLES' }]];
      if (sql.includes('information_schema.TABLES')) return [data.tables];
      if (sql.includes('information_schema.COLUMNS')) return [data.columns];
      if (sql.includes('information_schema.STATISTICS')) return [data.indexes];
      if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [data.foreignKeys];
      if (sql.includes('information_schema.CHECK_CONSTRAINTS')) return [data.checks];
      throw Error(`Unexpected metadata query: ${sql}`);
    },
  };
  const result = await Schema.verify(connection, {
    async readTriggerMetadata(_connection, tables) {
      assert.deepEqual(tables, Schema.TABLES);
      return data.triggers;
    },
  });
  assert.equal(result.verified, true);
  assert.ok(calls.every(call => !call.sql.includes('information_schema.TRIGGERS')));
  assert.equal(calls.find(call => call.sql.includes('information_schema.COLUMNS')).args.length,
    Schema.TABLES.length + 7);

  connection.query = async sql => {
    if (sql === 'SHOW WARNINGS') return [[{ Code: 1050 }]];
    if (sql.startsWith('SELECT DATABASE()'))
      return [[{ db: DATABASE, fk: 1, mode: 'STRICT_TRANS_TABLES' }]];
    return [[]];
  };
  await assert.rejects(Schema.verify(connection, { readTriggerMetadata: async () => data.triggers }), {
    code: 'POINTS_REFUND_CASE_SCHEMA_NOT_READY',
    schemaStage: 'metadata_warning',
  });
});

function metadata038() {
  const data = metadata();
  data.indexes.push(...Schema.INDEXES_038.flatMap(([TABLE_NAME, INDEX_NAME, NON_UNIQUE, names]) =>
    names.map((COLUMN_NAME, index) => ({ TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX: index + 1,
      COLUMN_NAME, INDEX_TYPE: 'BTREE', IS_VISIBLE: 'YES', SUB_PART: null }))));
  data.foreignKeys.push(...Schema.FOREIGN_KEYS_038.flatMap(([TABLE_NAME, CONSTRAINT_NAME, names, parent, parentNames]) =>
    names.map((COLUMN_NAME, index) => ({ TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, ORDINAL_POSITION: index + 1,
      REFERENCED_TABLE_SCHEMA: DATABASE, REFERENCED_TABLE_NAME: parent, REFERENCED_COLUMN_NAME: parentNames[index],
      UPDATE_RULE: 'RESTRICT', DELETE_RULE: 'RESTRICT' }))));
  data.triggers.push(...Schema.TRIGGERS_038.map(([EVENT_OBJECT_TABLE, TRIGGER_NAME, EVENT_MANIPULATION, ACTION_STATEMENT]) => ({
    TRIGGER_SCHEMA: DATABASE, TRIGGER_NAME, ACTION_TIMING: 'BEFORE', EVENT_MANIPULATION,
    EVENT_OBJECT_TABLE, ACTION_ORIENTATION: 'ROW', ACTION_STATEMENT,
  })));
  return data;
}
test('038 additions validate without accepting missing FK or weakened hold guards', () => {
  assert.equal(Schema.validate(metadata038(), DATABASE), true);
  const missing = metadata038(); missing.foreignKeys.pop();
  assert.throws(() => Schema.validate(missing, DATABASE), { schemaStage: 'foreign_key_definition' });
  const changed = metadata038();
  changed.triggers.at(-1).ACTION_STATEMENT = changed.triggers.at(-1).ACTION_STATEMENT.replace("OLD.state<>'active'", 'FALSE');
  assert.throws(() => Schema.validate(changed, DATABASE), { schemaStage: 'trigger_definition' });
  const absent = metadata038(); absent.triggers.pop();
  assert.throws(() => Schema.validate(absent, DATABASE), { schemaStage: 'trigger_count' });
});
