'use strict';
// Extend D2-C SQL double. Mutex is a Mock scheduler, never InnoDB evidence.
const { cartFixture, policy, recipient } = require('./sku-cart-memory.cjs');
function fixture() {
  const base = cartFixture(),
    s = base.state;
  Object.assign(s, { orders: [], items: [], movements: [], notifications: [] });
  let nextOrder = 8101,
    nextItem = 8201,
    tail = Promise.resolve(),
    fail = '',
    unknown = false;
  const calls = [];
  async function query(sql, a = []) {
    calls.push({ sql, args: structuredClone(a) });
    if (sql.includes("FROM points_rules WHERE status='active'")) return [s.earnRules || []];
    // 068 付款方式 switches: rows the test puts in s.paymentSettings ({ method, enabled }); none = the defaults.
    if (sql.includes('FROM payment_method_settings')) return [(s.paymentSettings || []).map((x) => ({ version: '1', ...x }))];
    if (sql.startsWith('SELECT logistics_id FROM order_logistics')) return [[s.logistics?.[a[0]]].filter(Boolean)];
    if (sql.startsWith("SELECT COUNT(*) AS n FROM orders WHERE payment_method='cash_on_delivery'"))
      return [[{ n: s.orders.filter((o) => o.payment_method === 'cash_on_delivery' && o.order_status === '已取消' && o.cancel_reason === a[0]
        && (String(o.user_id) === String(a[1]) || o.receiver_phone === a[2] || (a[3] && o.receiver_email === a[3]))).length }]];
    if (sql.startsWith('UPDATE orders SET points_earn_policy=')) { const o=s.orders.find(x=>String(x.id)===String(a[1])); if(!o || o.points_earn_policy != null) return [{affectedRows:0}]; o.points_earn_policy=JSON.parse(a[0]); return [{affectedRows:1}]; }
    if (fail && sql.includes(fail))
      throw Object.assign(Error('Injected failure ' + fail), { code: 'MOCK_FAULT' });
    if (sql.includes("TABLE_NAME='sku_inventory_movements'"))
      return [
        Object.entries({
          order_item_id: 'int',
          actor_user_id: 'int',
          movement_type: 'varchar(32)',
          request_hash: 'char(64)',
        }).map(([COLUMN_NAME, COLUMN_TYPE]) => ({ COLUMN_NAME, COLUMN_TYPE })),
      ];
    if (
      sql.startsWith('INSERT INTO order_requests') &&
      s.requests.some((x) => x.scope === a[0] && x.request_key === a[1])
    )
      throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
    if (sql.includes("TABLE_NAME='order_items'"))
      return [
        Object.entries({
          snapshot_version: 'smallint unsigned',
          family_id_snapshot: 'bigint unsigned',
          product_name_snapshot: 'varchar(100)',
          sku_code_snapshot: 'varchar(64)',
          sku_label_snapshot: 'varchar(80)',
          family_version_snapshot: 'bigint unsigned',
          sku_version_snapshot: 'bigint unsigned',
          regular_price_snapshot: 'decimal(12,2)',
          member_price_snapshot: 'decimal(12,2)',
          price_basis: 'varchar(20)',
          product_snapshot: 'json',
        }).map(([COLUMN_NAME, COLUMN_TYPE]) => ({ COLUMN_NAME, COLUMN_TYPE })),
      ];
    if (sql.includes('INFORMATION_SCHEMA.TABLE_CONSTRAINTS')) {
      const [r] = await base.query(sql, a);
      return [
        [
          ...r,
          ...[
            'chk_sku_order_snapshot',
            'fk_sku_inventory_product',
            'fk_sku_inventory_item',
            'fk_sku_inventory_actor',
            'chk_sku_inventory_kind',
          ].map((CONSTRAINT_NAME) => ({
            CONSTRAINT_NAME,
            CONSTRAINT_TYPE: CONSTRAINT_NAME.startsWith('chk') ? 'CHECK' : 'FOREIGN KEY',
            ENFORCED: 'YES',
          })),
        ],
      ];
    }
    if (sql.startsWith('SELECT p.id AS sku_id')) {
      const p = s.products.find((x) => String(x.id) === a[0]),
        f = s.families.find((x) => x.id === p?.family_id),
        cat = s.categories.find((x) => x.id === f?.category_id);
      return [
        f && cat
          ? [
              {
                sku_id: p.id,
                family_id: f.id,
                division_id: f.division_id,
                category_id: f.category_id,
                group_id: cat.group_id,
              },
            ]
          : [],
      ];
    }
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS lock_id')) {
      const table = sql.match(/FROM (\w+)/)[1],
        list = {
          business_divisions: s.divisions,
          product_category_groups: s.groups,
          product_categories: s.categories,
          product_families: s.families,
        }[table];
      return [list.filter((x) => x.id === a[0]).map((x) => ({ lock_id: x.id }))];
    }
    if (sql.startsWith('SELECT p.*,CAST(p.family_id'))
      return [structuredClone(s.products.filter((x) => String(x.id) === a[0]))];
    if (sql.startsWith('SELECT id FROM cart_item'))
      return [s.cart.filter((x) => x.user_id === a[0])];
    if (sql.startsWith('INSERT INTO orders')) {
      const id = nextOrder++;
      s.orders.push({
        id,
        user_id: Number(a[0]),
        receiver_name: a[1],
        receiver_phone: a[2],
        receiver_email: a[3],
        receiver_address: a[4],
        total_amount: a[5],
        payment_method: a[6],
        order_status: a[7],
        payment_status: '未付款',
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE products SET stock=stock-')) {
      const p = s.products.find((x) => String(x.id) === a[1]);
      if (!p || p.stock < a[2] || String(p.stock_version) !== a[3]) return [{ affectedRows: 0 }];
      p.stock -= a[0];
      p.stock_version = String(BigInt(p.stock_version) + 1n);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE products SET stock=stock+')) {
      const p = s.products.find((x) => String(x.id) === a[1]);
      if (!p || String(p.stock_version) !== a[2]) return [{ affectedRows: 0 }];
      p.stock += a[0];
      p.stock_version = String(BigInt(p.stock_version) + 1n);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO order_items')) {
      const id = nextItem++;
      s.items.push({
        id,
        order_id: Number(a[0]),
        product_id: Number(a[1]),
        quantity: a[2],
        price: a[3],
        goods_paid_snapshot: a[4],
        snapshot_version: 1,
        family_id_snapshot: a[5],
        product_name_snapshot: a[6],
        sku_code_snapshot: a[7],
        sku_label_snapshot: a[8],
        family_version_snapshot: a[9],
        sku_version_snapshot: a[10],
        regular_price_snapshot: a[11],
        member_price_snapshot: a[12],
        price_basis: a[13],
        product_snapshot: a[14],
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO sku_inventory_movements')) {
      if (!s.items.some((x) => String(x.id) === a[6] && String(x.product_id) === a[0]))
        throw Error('Mock item FK mismatch');
      if (s.movements.some((x) => x.event_key === a[7]))
        throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
      s.movements.push({
        product_id: a[0],
        movement_type: a[1],
        delta: a[2],
        stock_before: a[3],
        stock_after: a[4],
        stock_version_after: a[5],
        order_item_id: a[6],
        event_key: a[7],
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO member_notifications')) {
      s.notifications.push({ owner: a[0], kind: a[2], reference: a[4] });
      return [{ affectedRows: 1 }];
    }
    if (sql === 'DELETE FROM cart_item WHERE user_id=?') {
      s.cart = s.cart.filter((x) => x.user_id !== a[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT * FROM orders WHERE id=? AND user_id=?'))
      return [s.orders.filter((x) => String(x.id) === a[0] && String(x.user_id) === a[1])];
    if (sql.startsWith('SELECT * FROM order_items WHERE order_id=?'))
      return [
        structuredClone(
          s.items
            .filter((x) => String(x.order_id) === a[0])
            .sort((a, b) => a.product_id - b.product_id),
        ),
      ];
    if (sql.startsWith("UPDATE orders SET order_status='已取消'")) {
      const o = s.orders.find((x) => String(x.id) === a[1]);
      o.order_status = '已取消';
      o.cancel_reason = a[0];
      return [{ affectedRows: 1 }];
    }
    return base.query(sql, a);
  }
  const pool = {
    async getConnection() {
      let release, snapshot;
      return {
        query,
        async beginTransaction() {
          const previous = tail;
          tail = new Promise((r) => (release = r));
          await previous;
          snapshot = structuredClone(s);
        },
        async commit() {
          if (unknown) {
            unknown = false;
            snapshot = null;
            throw Error('ACK lost');
          }
          snapshot = null;
        },
        async rollback() {
          if (snapshot) Object.assign(s, snapshot);
          snapshot = null;
        },
        release() {
          release?.();
        },
      };
    },
  };
  return { state: s, query, pool, calls, fail: (x) => (fail = x), unknown: () => (unknown = true) };
}
module.exports = { fixture, policy: { ...policy, paymentMethods: ['bank_transfer'] }, recipient };
