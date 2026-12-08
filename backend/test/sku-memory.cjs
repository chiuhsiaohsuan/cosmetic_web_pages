'use strict';
// SQL contract double, not InnoDB evidence. Serializes Mock transactions only.
const S = require('../services/sku-schema-contract');
function fixture() {
  let state = {
    families: [],
    products: [],
    assets: [{ id: '101', stored_path: 'products/fixture.png', status: 'staged', created_by: '7' }],
    requests: [],
    audits: [],
    movements: [],
    media: [],
    nextFamily: '9007199254740993',
    nextSku: 701,
    nextAsset: '102',
    // 1 美妝 / 2 食品 / 3 療程 / 4 停用的美妝分類
    divisions: { 1: { code: 'beauty', is_active: 1 }, 2: { code: 'food', is_active: 1 }, 3: { code: 'treatment', is_active: 1 } },
    groups: { 1: { division_id: '1', is_active: 1 }, 2: { division_id: '2', is_active: 1 }, 3: { division_id: '3', is_active: 1 } },
    categories: {
      1: { group_id: '1', division_id: '1', is_active: 1, name: '合成分類' },
      2: { group_id: '2', division_id: '2', is_active: 1, name: '食品分類' },
      3: { group_id: '3', division_id: '3', is_active: 1, name: '療程分類' },
      4: { group_id: '1', division_id: '1', is_active: 0, name: '停用分類' },
    },
  };
  let tail = Promise.resolve();
  const f = {
    calls: [],
    failSql: null,
    unknown: false,
    schemaMissing: false,
    wrongPriceType: false,
    commitCalls: 0,
    connections: 0,
    get state() {
      return state;
    },
  };
  f.pool = {
    async getConnection() {
      f.connections++;
      let before,
        unlock,
        lastId,
        ended = false;
      return {
        async beginTransaction() {
          const prior = tail;
          tail = new Promise((r) => (unlock = r));
          await prior;
          before = structuredClone(state);
        },
        async commit() {
          f.commitCalls++;
          ended = true;
          unlock?.();
          if (f.unknown) {
            f.unknown = false;
            throw Error('synthetic lost commit ACK');
          }
        },
        async rollback() {
          if (!ended && before) {
            state = before;
            ended = true;
            unlock?.();
          }
        },
        release() {},
        async query(sql, a = []) {
          f.calls.push({ sql, a: structuredClone(a) });
          if (sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ') return [{}];
          if (f.failSql?.test(sql)) {
            f.failSql = null;
            throw Object.assign(Error('synthetic fault'), { code: 'ER_SYNTHETIC_FAILURE' });
          }
          if (sql.includes('INFORMATION_SCHEMA.COLUMNS'))
            return [
              f.schemaMissing
                ? []
                : Object.entries(S.columns).flatMap(([table, columns]) =>
                    Object.entries(columns).map(([col, type]) => ({
                      TABLE_NAME: table,
                      COLUMN_NAME: col,
                      COLUMN_TYPE: f.wrongPriceType && col === 'price' ? 'int' : type,
                    })),
                  ),
            ];
          if (sql.includes('INFORMATION_SCHEMA.TABLE_CONSTRAINTS'))
            return [
              S.constraints.map((name) => ({
                CONSTRAINT_NAME: name,
                CONSTRAINT_TYPE: name.startsWith('chk') ? 'CHECK' : 'FOREIGN KEY',
                ENFORCED: 'YES',
              })),
            ];
          if (sql.includes('INFORMATION_SCHEMA.STATISTICS'))
            return [
              Object.entries(S.indexes).flatMap(([name, [table, columns]]) =>
                columns.split(',').map((col, i) => ({
                  TABLE_NAME: table,
                  INDEX_NAME: name,
                  COLUMN_NAME: col,
                  SEQ_IN_INDEX: i + 1,
                  NON_UNIQUE: 0,
                })),
              ),
            ];
          if (sql.startsWith('INSERT INTO order_requests')) {
            if (state.requests.some((r) => r.scope === a[0] && r.key === a[1]))
              throw Object.assign(Error('duplicate request'), { code: 'ER_DUP_ENTRY' });
            state.requests.push({ scope: a[0], key: a[1], payload_hash: a[2], result_json: null });
            return [{ affectedRows: 1 }];
          }
          if (
            sql.startsWith('SELECT payload_hash,result_json FROM order_requests') ||
            sql.startsWith('SELECT result_json FROM order_requests')
          )
            return [state.requests.filter((r) => r.scope === a[0] && r.key === a[1])];
          if (sql.startsWith('UPDATE order_requests')) {
            const r = state.requests.find((r) => r.scope === a[1] && r.key === a[2]);
            if (r) r.result_json = a[0];
            return [{ affectedRows: r ? 1 : 0 }];
          }
          if (sql.startsWith('SELECT CAST(group_id AS CHAR)')) { const cat = state.categories[a[0]]; return [cat ? [{ group_id: cat.group_id }] : []]; }
          if (sql.startsWith('SELECT code FROM business_divisions')) { const d = state.divisions[a[0]]; return [d ? [{ code: d.code }] : []]; }
          if (sql.startsWith('SELECT CAST(asset_id AS CHAR) AS assetId')) return [state.media.filter((row) => row.family_id === a[0]).sort((x, y) => x.sort_order - y.sort_order).map((row) => ({ assetId: row.asset_id, sortOrder: row.sort_order }))];
          if (sql.startsWith('SELECT CAST(asset_id AS CHAR) FROM product_family_media')) return [state.media.filter((row) => row.family_id === a[0]).map((row) => ({ assetId: row.asset_id }))];
          if (sql.startsWith('DELETE FROM product_family_media')) { state.media = state.media.filter((row) => row.family_id !== a[0]); return [{ affectedRows: 1 }]; }
          if (sql.startsWith('INSERT INTO product_family_media')) { state.media.push({ family_id: a[0], asset_id: a[1], sort_order: a[2] }); return [{ affectedRows: 1 }]; }
          if (sql.includes('FROM business_divisions WHERE')) {
            const d = state.divisions[a[0]];
            return [d ? [{ id: String(a[0]), is_active: d.is_active }] : []];
          }
          if (sql.includes('FROM product_category_groups WHERE')) {
            const g = state.groups[a[0]];
            return [g ? [{ id: String(a[0]), division_id: g.division_id, is_active: g.is_active }] : []];
          }
          if (sql.includes('FROM product_categories WHERE')) {
            const cat = state.categories[a[0]];
            return [cat ? [{ id: String(a[0]), group_id: cat.group_id, division_id: cat.division_id, is_active: cat.is_active, name: cat.name }] : []];
          }
          if (sql.startsWith('UPDATE product_families SET division_id=')) {
            const f = state.families.find((x) => x.id === a[4] && x.version === a[5]);
            if (!f) return [{ affectedRows: 0 }];
            Object.assign(f, { division_id: a[0], category_id: a[1], version: (BigInt(f.version) + 1n).toString() });
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE products SET category=')) {
            for (const s of state.products.filter((s) => s.family_id === a[3]))
              Object.assign(s, { category: a[0], category_id: a[1], sku_version: (BigInt(s.sku_version) + 1n).toString() });
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,stored_path'))
            return [structuredClone(state.assets.filter((x) => x.id === a[0]))];
          if (sql.startsWith('UPDATE product_media_assets')) {
            const pic = state.assets.find((x) => x.id === a[0]);
            pic.status = 'attached';
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('INSERT INTO product_media_assets')) {
            lastId = state.nextAsset;
            state.nextAsset = (BigInt(lastId) + 1n).toString();
            state.assets.push({
              id: lastId,
              stored_path: a[0],
              mime: a[1],
              byte_size: a[2],
              sha256: a[3],
              status: 'staged',
              created_by: a[4],
            });
            return [{ insertId: Number(lastId) }];
          }
          if (sql.startsWith('INSERT INTO product_families')) {
            lastId = state.nextFamily;
            state.nextFamily = (BigInt(lastId) + 1n).toString();
            state.families.push({
              id: lastId,
              division_id: a[0],
              category_id: a[1],
              name: a[2],
              description: a[3],
              slug: a[4],
              main_asset_id: a[5],
              product_kind: a[6],
              status: 'draft',
              version: '1',
            });
            return [{ insertId: Number(lastId) }];
          }
          if (sql.startsWith('SELECT CAST(LAST_INSERT_ID()')) return [[{ id: lastId }]];
          if (sql.startsWith('SELECT CAST(COUNT(*) AS CHAR) AS total FROM product_families f'))
            return [[{ total: String(state.families.length) }]];
          if (sql.startsWith('SELECT CAST(f.id AS CHAR) AS id FROM product_families f'))
            return [
              [...state.families]
                .sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? -1 : 1))
                .slice(a.at(-1), a.at(-1) + a.at(-2))
                .map((f) => ({ id: f.id })),
            ];
          if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,CAST(division_id'))
            return [structuredClone(state.families.filter((x) => x.id === a[0]))];
          if (sql.startsWith('SELECT id,CAST(family_id AS CHAR)'))
            return [
              structuredClone(
                state.products
                  .filter((x) =>
                    sql.includes('WHERE family_id=') ? x.family_id === a[0] : String(x.id) === a[0],
                  )
                  .sort((x, y) => x.id - y.id),
              ),
            ];
          if (sql.startsWith('INSERT INTO products')) {
            if (
              state.products.some(
                (x) => x.product_code === a[6] || (x.family_id === a[9] && x.spec_key === a[11]),
              )
            )
              throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
            const id = state.nextSku++;
            state.products.push({
              id,
              name: a[0],
              price: a[1],
              member_price: a[2],
              category: a[3],
              category_id: a[4],
              stock: 0,
              status: 'inactive',
              image: a[5],
              product_code: a[6],
              variant_group: a[7],
              variant_label: a[8],
              family_id: a[9],
              options_json: a[10],
              spec_key: a[11],
              variant_asset_id: a[12],
              sort_order: 0,
              sku_version: '1',
              stock_version: '0',
            });
            return [{ insertId: id }];
          }
          if (sql.startsWith('UPDATE product_families SET name=')) {
            const f = state.families.find((x) => x.id === a[5] && x.version === a[6]);
            if (!f) return [{ affectedRows: 0 }];
            Object.assign(f, {
              name: a[0],
              description: a[1],
              main_asset_id: a[2],
              version: (BigInt(f.version) + 1n).toString(),
            });
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE product_families SET version=')) {
            const f = state.families.find((x) => x.id === a[2]);
            f.version = (BigInt(f.version) + 1n).toString();
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE products SET name=')) {
            for (const s of state.products.filter((s) => s.family_id === a[3])) {
              s.name = a[0];
              if (!s.variant_asset_id) s.image = a[1];
              s.sku_version = (BigInt(s.sku_version) + 1n).toString();
            }
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE products SET product_code=')) {
            const s = state.products.find(
              (s) => String(s.id) === a[10] && s.family_id === a[11] && s.sku_version === a[12],
            );
            if (!s) return [{ affectedRows: 0 }];
            if (
              state.products.some(
                (x) =>
                  x.id !== s.id &&
                  (x.product_code === a[0] || (x.family_id === a[11] && x.spec_key === a[3])),
              )
            )
              throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
            Object.assign(s, {
              product_code: a[0],
              variant_label: a[1],
              options_json: a[2],
              spec_key: a[3],
              price: a[4],
              member_price: a[5],
              status: a[6],
              variant_asset_id: a[7],
              image: a[8],
              sku_version: (BigInt(s.sku_version) + 1n).toString(),
            });
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE products SET stock=')) {
            const s = state.products.find((s) => String(s.id) === a[1] && s.stock_version === a[2]);
            if (!s) return [{ affectedRows: 0 }];
            s.stock = a[0];
            s.stock_version = (BigInt(s.stock_version) + 1n).toString();
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE products SET sort_order=')) {
            const s = state.products.find(
              (s) => String(s.id) === a[2] && s.family_id === a[3] && s.sku_version === a[4],
            );
            if (!s) return [{ affectedRows: 0 }];
            s.sort_order = a[0];
            s.sku_version = (BigInt(s.sku_version) + 1n).toString();
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('INSERT INTO catalog_admin_audit')) {
            state.audits.push(structuredClone(a));
            return [{ insertId: state.audits.length }];
          }
          if (sql.startsWith('INSERT INTO sku_inventory_movements')) {
            if (state.movements.some((x) => x[5] === a[5]))
              throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
            state.movements.push(structuredClone(a));
            lastId = String(state.movements.length);
            return [{ insertId: state.movements.length }];
          }
          throw Error('Unexpected Mock SQL: ' + sql);
        },
      };
    },
  };
  return f;
}
const sku = (code = 'SYN-30', label = '30ml', value = '30') => ({
  code,
  label,
  options: { schemaVersion: 1, capacity: { value, unit: 'ml' } },
  regularPrice: '1200.00',
  memberPrice: '1080.00',
  initialStock: 0,
  status: 'inactive',
  imageAssetId: null,
});
const body = () => ({
  name: '合成SKU主檔',
  description: '合成資料',
  divisionId: '1',
  categoryId: '1',
  mainAssetId: '101',
  status: 'draft',
  productKind: 'fixed_physical',
  skus: [sku(), sku('SYN-200', '200ml', '200')],
});
module.exports = { fixture, body, sku };
