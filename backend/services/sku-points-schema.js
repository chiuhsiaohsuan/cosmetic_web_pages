'use strict';
const V = require('./sku-validation');
const { validMemberLimitCheck } = require('./sku-points-contract');
async function schema(c) {
  await require('./sku-orders').schema(c);
  const [[session]] = await c.query('SELECT @@SESSION.foreign_key_checks AS fk_checks');
  if (Number(session?.fk_checks) !== 1) V.fail('SKU_POINTS_SCHEMA_NOT_READY', 'Foreign key enforcement disabled', 503);
  for (const [table, required] of Object.entries({
    points_redemption_items: {
      offer_version: 'bigint unsigned',
      member_limit_unit: 'varchar(16)',
      per_member_limit: 'int unsigned',
      member_limit_scope: 'varchar(24)',
    },
    points_redemption_orders: { order_item_id: 'int' },
  })) {
    const [cols] = await c.query(
      'SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,CHARACTER_SET_NAME,COLLATION_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',
      [table],
    );
    if (
      !Object.entries(required).every(([k, v]) =>
        cols.some((x) => x.COLUMN_NAME === k && x.COLUMN_TYPE === v &&
          (!['member_limit_unit','per_member_limit','member_limit_scope','order_item_id'].includes(k) ||
            x.IS_NULLABLE === 'YES' && x.COLUMN_DEFAULT === null) &&
          (!['member_limit_unit','member_limit_scope'].includes(k) || x.CHARACTER_SET_NAME === 'ascii' && x.COLLATION_NAME === 'ascii_bin')),
      )
    )
      V.fail('SKU_POINTS_SCHEMA_NOT_READY', '022/024 欄位型別尚未核對', 503);
  }
  const [clauses] = await c.query(
    "SELECT tc.TABLE_NAME,tc.CONSTRAINT_NAME,cc.CHECK_CLAUSE FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc JOIN INFORMATION_SCHEMA.CHECK_CONSTRAINTS cc ON cc.CONSTRAINT_SCHEMA=tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME=tc.CONSTRAINT_NAME WHERE tc.CONSTRAINT_SCHEMA=DATABASE() AND tc.TABLE_NAME='points_redemption_items' AND tc.CONSTRAINT_NAME='chk_sku_offer_member_limit'",
  );
  if (clauses.length !== 1 || !validMemberLimitCheck(clauses[0].CHECK_CLAUSE))
    V.fail('SKU_POINTS_SCHEMA_NOT_READY', 'Member limit CHECK definition mismatch', 503);
  const [checks] = await c.query(
    'SELECT CONSTRAINT_NAME,CONSTRAINT_TYPE,ENFORCED FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()',
  );
  if (
    !checks.some(
      (x) =>
        x.CONSTRAINT_NAME === 'chk_sku_offer_member_limit' &&
        x.CONSTRAINT_TYPE === 'CHECK' &&
        x.ENFORCED === 'YES',
    )
  )
    V.fail('SKU_POINTS_SCHEMA_NOT_READY', '024 限額約束尚未核對', 503);
  const [fk] = await c.query(
    "SELECT k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,k.ORDINAL_POSITION,r.DELETE_RULE,r.UPDATE_RULE FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.CONSTRAINT_SCHEMA=DATABASE() AND k.TABLE_NAME='points_redemption_orders' AND k.REFERENCED_TABLE_SCHEMA=DATABASE() AND k.CONSTRAINT_NAME IN ('fk_sku_redemption_item_identity','fk_points_redemption_item_identity') ORDER BY k.CONSTRAINT_NAME,k.ORDINAL_POSITION",
  );
  const pairs = [
    ['order_item_id', 'id'],
    ['order_id', 'order_id'],
    ['product_id', 'product_id'],
  ];
  if (
    fk.length !== 3 ||
    !['fk_sku_redemption_item_identity','fk_points_redemption_item_identity'].includes(fk[0].CONSTRAINT_NAME) ||
    !pairs.every(
      ([a, b], i) =>
        fk[i].COLUMN_NAME === a &&
        fk[i].REFERENCED_TABLE_NAME === 'order_items' &&
        fk[i].REFERENCED_COLUMN_NAME === b &&
        Number(fk[i].ORDINAL_POSITION) === i + 1 &&
        fk[i].CONSTRAINT_NAME === fk[0].CONSTRAINT_NAME &&
        ['RESTRICT','NO ACTION'].includes(fk[i].DELETE_RULE) &&
        ['RESTRICT','NO ACTION'].includes(fk[i].UPDATE_RULE),
    )
  )
    V.fail('SKU_POINTS_SCHEMA_NOT_READY', '022 sidecar 複合 FK 尚未核對', 503);
  const [parentKeys] = await c.query("SELECT INDEX_NAME,COLUMN_NAME,SEQ_IN_INDEX,NON_UNIQUE,SUB_PART FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='order_items'");
  const parentNames = [...new Set(parentKeys.map(x => x.INDEX_NAME))];
  if (!parentNames.some(name => {
    const fields = parentKeys.filter(x => x.INDEX_NAME === name).sort((a,b) => Number(a.SEQ_IN_INDEX)-Number(b.SEQ_IN_INDEX));
    return fields.length === 3 && fields.every((x,i) => Number(x.NON_UNIQUE) === 0 && x.SUB_PART === null && x.COLUMN_NAME === ['id','order_id','product_id'][i]);
  })) V.fail('SKU_POINTS_SCHEMA_NOT_READY', 'Composite referenced unique key missing', 503);
  const [indexes] = await c.query(
    "SELECT INDEX_NAME,COLUMN_NAME,SEQ_IN_INDEX,NON_UNIQUE,SUB_PART,IS_VISIBLE FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='points_redemption_orders' ORDER BY INDEX_NAME,SEQ_IN_INDEX",
  );
  const names = [...new Set(indexes.map((x) => x.INDEX_NAME))];
  if (
    !names.some((name) =>
      ['user_id', 'product_id', 'quantity'].every((column, i) =>
        indexes.some(
          (x) =>
            x.INDEX_NAME === name && Number(x.SEQ_IN_INDEX) === i + 1 && x.COLUMN_NAME === column &&
            Number(x.NON_UNIQUE) === 1 && x.SUB_PART === null && x.IS_VISIBLE === 'YES',
        ),
      ),
    )
  )
    V.fail('SKU_POINTS_SCHEMA_NOT_READY', '每會員限額查詢索引尚未核對', 503);
}
module.exports = { schema };
