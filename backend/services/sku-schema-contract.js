'use strict';
const { fail } = require('./sku-validation');
const columns = {
  users: { id: 'int' },
  order_items: { id: 'int', price: 'decimal(12,2)' },
  products: {
    id: 'int',
    price: 'decimal(12,2)',
    stock: 'int',
    member_price: 'decimal(12,2)',
    family_id: 'bigint unsigned',
    product_code: 'varchar(64)',
    variant_group: 'varchar(64)',
    variant_label: 'varchar(80)',
    options_json: 'json',
    spec_key: 'char(64)',
    variant_asset_id: 'bigint unsigned',
    sort_order: 'int',
    sku_version: 'bigint unsigned',
    stock_version: 'bigint unsigned',
    sku_updated_at: 'datetime(3)',
  },
  product_families: {
    id: 'bigint unsigned',
    division_id: 'bigint unsigned',
    category_id: 'bigint unsigned',
    name: 'varchar(100)',
    description: 'text',
    slug: 'varchar(120)',
    main_asset_id: 'bigint unsigned',
    content_layout: 'json',
    product_kind: 'varchar(32)',
    fulfillment_profile: 'json',
    status: "enum('draft','active','inactive')",
    version: 'bigint unsigned',
    created_by: 'int',
    updated_by: 'int',
    created_at: 'datetime(3)',
    updated_at: 'datetime(3)',
  },
  business_divisions: { id: 'bigint unsigned', is_active: 'tinyint(1)' },
  product_categories: {
    id: 'bigint unsigned',
    division_id: 'bigint unsigned',
    group_id: 'bigint unsigned',
    is_active: 'tinyint(1)',
    version: 'bigint unsigned',
  },
  product_category_groups: {
    id: 'bigint unsigned',
    division_id: 'bigint unsigned',
    is_active: 'tinyint(1)',
    version: 'bigint unsigned',
  },
  product_media_assets: {
    id: 'bigint unsigned',
    stored_path: 'varchar(255)',
    created_by: 'int',
    upload_request_key: 'varchar(100)',
    status: "enum('staged','attached','retired')",
    version: 'bigint unsigned',
  },
  catalog_admin_audit: {
    id: 'bigint unsigned',
    actor_user_id: 'int',
    family_id: 'bigint unsigned',
    product_id: 'int',
    request_key: 'varchar(100)',
  },
  sku_inventory_movements: {
    id: 'bigint unsigned',
    product_id: 'int',
    stock_before: 'int',
    stock_after: 'int',
    delta: 'int',
    stock_version_after: 'bigint unsigned',
    event_key: 'varchar(191)',
  },
  order_requests: {
    scope: 'varchar(100)',
    request_key: 'varchar(100)',
    payload_hash: 'char(64)',
    result_json: 'json',
  },
};
const constraints = [
  'fk_sku_product_family',
  'fk_sku_family_category_division',
  'fk_sku_product_asset',
  'fk_sku_family_main_asset',
  'chk_sku_product_mapped',
  'chk_sku_inventory_values',
];
const indexes = {
  uq_sku_family_spec: ['products', 'family_id,spec_key'],
  uq_products_product_code: ['products', 'product_code'],
  PRIMARY: ['order_requests', 'scope,request_key'],
  uq_sku_inventory_event: ['sku_inventory_movements', 'event_key'],
};
function normalized(type) {
  return String(type)
    .toLowerCase()
    .replace(/^int\(\d+\)/, 'int')
    .replace(/^bigint\(\d+\)/, 'bigint');
}
async function assertSchema(c) {
  const [rows] = await c.query(
    'SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE()',
  );
  const actual = new Map(
    rows.map((r) => [r.TABLE_NAME + '.' + r.COLUMN_NAME, normalized(r.COLUMN_TYPE)]),
  );
  for (const [table, fields] of Object.entries(columns))
    for (const [field, type] of Object.entries(fields))
      if (actual.get(table + '.' + field) !== type)
        fail('SKU_SCHEMA_NOT_READY', 'SKU Schema 或價格精度尚未核對', 503);
  const [checks] = await c.query(
    'SELECT CONSTRAINT_NAME,CONSTRAINT_TYPE,ENFORCED FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()',
  );
  if (
    constraints.some(
      (name) =>
        !checks.some(
          (r) =>
            r.CONSTRAINT_NAME === name && (r.CONSTRAINT_TYPE !== 'CHECK' || r.ENFORCED === 'YES'),
        ),
    )
  )
    fail('SKU_SCHEMA_NOT_READY', 'SKU 約束尚未核對', 503);
  const [keys] = await c.query(
    'SELECT TABLE_NAME,INDEX_NAME,COLUMN_NAME,SEQ_IN_INDEX,NON_UNIQUE FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE()',
  );
  for (const [name, [table, cols]] of Object.entries(indexes)) {
    const found = keys
      .filter((r) => r.TABLE_NAME === table && r.INDEX_NAME === name && Number(r.NON_UNIQUE) === 0)
      .sort((a, b) => Number(a.SEQ_IN_INDEX) - Number(b.SEQ_IN_INDEX))
      .map((r) => r.COLUMN_NAME)
      .join(',');
    if (found !== cols) fail('SKU_SCHEMA_NOT_READY', 'SKU 唯一索引尚未核對', 503);
  }
}
module.exports = { assertSchema, columns, constraints, indexes };
