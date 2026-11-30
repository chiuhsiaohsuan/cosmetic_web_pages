'use strict';
const Schema = require('./points-mall-refund-case-schema');

function fail(stage) {
  throw Object.assign(Error('Points mall refund trigger metadata is not verified'), {
    code: 'POINTS_REFUND_CASE_SCHEMA_NOT_READY',
    status: 503,
    schemaStage: stage,
  });
}

async function read(c, tables = Schema.TABLES) {
  if (!c || typeof c.query !== 'function' || !Array.isArray(tables) ||
      tables.length !== Schema.TABLES.length ||
      !Schema.TABLES.every((table, index) => tables[index] === table))
    fail('trigger_reader_composition');
  const [rows] = await c.query(
    `SELECT TRIGGER_SCHEMA,TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,
EVENT_OBJECT_TABLE,ACTION_ORIENTATION,ACTION_STATEMENT
FROM points_mall_refund_case_trigger_metadata
WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE IN (${Schema.TABLES.map(() => '?').join(',')})`,
    Schema.TABLES,
  );
  const [warnings] = await c.query('SHOW WARNINGS');
  if (!Array.isArray(rows) || !Array.isArray(warnings)) fail('trigger_metadata_shape');
  if (warnings.length) fail('trigger_metadata_warning');
  return rows;
}

module.exports = { read };
