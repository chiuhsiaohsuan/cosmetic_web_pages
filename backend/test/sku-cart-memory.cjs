'use strict';
// Extends existing D2-B SELECT double, not a new MySQL framework.
const { fixture } = require('./sku-public-memory.cjs');
function cartFixture() {
  const f = fixture();
  Object.assign(f.state, {
    users: [
      { id: 1000, role: 'member', status: 'active', is_deleted: 0 },
      { id: 1001, role: 'member', status: 'active', is_deleted: 0 },
      { id: 1, role: 'admin', status: 'active', is_deleted: 0 },
    ],
    cart: [],
    requests: [],
    // Admin-managed shipping methods (schema 050), used only by 'methods' policies.
    shippingMethods: [
      { code: 'seven_eleven', label: '7-11', destination: 'store', fee: 60, for_general: 1, for_points_mall: 1, is_active: 1, sort_order: 1, version: '1' },
      { code: 'post', label: '郵局', destination: 'address', fee: 80, for_general: 1, for_points_mall: 1, is_active: 1, sort_order: 2, version: '1' },
      { code: 'home', label: '宅配', destination: 'address', fee: 130, for_general: 1, for_points_mall: 1, is_active: 1, sort_order: 3, version: '1' },
      { code: 'closed_store', label: '停用通路', destination: 'store', fee: 50, for_general: 1, for_points_mall: 0, is_active: 0, sort_order: 4, version: '1' },
    ],
  });
  f.state.families[0].fulfillment_profile = {
    kind: 'shipping',
    temperature: 'ambient',
    policyVersion: 'mock-only-v1',
  };
  let next = 7001,
    failSql = '',
    unknown = false,
    snapshot;
  const query = async (sql, args = []) => {
    if (failSql && sql.includes(failSql)) throw Error('Injected SQL failure');
    if (sql.startsWith('SELECT id,role,status'))
      return [f.state.users.filter((x) => String(x.id) === args[0])];
    if (sql.includes("TABLE_NAME='cart_item'"))
      return [
        ['id', 'user_id', 'product_id', 'quantity'].map((x) => ({
          COLUMN_NAME: x,
          COLUMN_TYPE: 'int',
        })),
      ];
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS cart_item_id'))
      return [
        structuredClone(
          f.state.cart
            .filter((x) => x.user_id === args[0])
            .map((x) => ({ ...x, cart_item_id: String(x.id) }))
            .sort((a, b) => a.product_id - b.product_id),
        ),
      ];
    if (sql.startsWith('SELECT CAST(family_id AS CHAR) AS family_id FROM products WHERE id='))
      return [
        f.state.products
          .filter((x) => String(x.id) === args[0])
          .map((x) => ({ family_id: x.family_id })),
      ];
    if (sql.startsWith('SELECT fulfillment_profile'))
      return [f.state.families.filter((x) => x.id === args[0])];
    if (sql.startsWith('SELECT payload_hash,result_json'))
      return [f.state.requests.filter((x) => x.scope === args[0] && x.request_key === args[1])];
    if (sql.startsWith('INSERT INTO order_requests')) {
      f.state.requests.push({
        scope: args[0],
        request_key: args[1],
        payload_hash: args[2],
        result_json: null,
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE order_requests')) {
      const r = f.state.requests.find((x) => x.scope === args[1] && x.request_key === args[2]);
      if (r) r.result_json = args[0];
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('INSERT INTO cart_item')) {
      f.state.cart.push({
        id: next++,
        user_id: args[0],
        product_id: Number(args[1]),
        quantity: args[2],
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE cart_item')) {
      const r = f.state.cart.find((x) => String(x.id) === args[1] && x.user_id === args[2]);
      if (r) r.quantity = args[0];
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.includes('FROM shipping_methods WHERE code=?'))
      return [f.state.shippingMethods.filter((m) => m.code === args[0] && m.is_active === 1 &&
        (sql.includes('for_general=1') ? m.for_general === 1 : m.for_points_mall === 1))];
    if (sql.startsWith('DELETE FROM cart_item')) {
      f.state.cart = f.state.cart.filter(
        (x) => !(String(x.id) === args[0] && x.user_id === args[1]),
      );
      return [{ affectedRows: 1 }];
    }
    return f.query(sql, args);
  };
  const calls = [];
  const tracked = async (...a) => {
    calls.push(a);
    return query(...a);
  };
  const pool = {
    async getConnection() {
      return {
        query: tracked,
        async beginTransaction() {
          snapshot = structuredClone(f.state);
        },
        async commit() {
          if (unknown) {
            snapshot = null;
            throw Error('ACK lost');
          }
          snapshot = null;
        },
        async rollback() {
          if (snapshot) Object.assign(f.state, snapshot);
          snapshot = null;
        },
        release() {},
      };
    },
  };
  return {
    ...f,
    query: tracked,
    pool,
    calls,
    fail(sql) {
      failSql = sql;
    },
    unknown() {
      unknown = true;
    },
  };
}
const policy = {
  version: 'mock-only-v1',
  ttlSeconds: 120,
  maxQuantity: 9,
  shippingMode: 'fixed',
  shippingFee: '0.00',
  shippingRegions: ['臺北市|中正區'],
};
const recipient = {
  name: '合成會員',
  phone: '0900000000',
  city: '臺北市',
  district: '中正區',
  postalCode: '100',
  address: '合成地址 1 號',
};
// Approved policy whose fees come from shipping_methods (production mode).
const methodsPolicy = { ...policy, shippingMode: 'methods', shippingFee: undefined };
delete methodsPolicy.shippingFee;
const storeRecipient = { name: '合成會員', phone: '0900000000', storeId: '123456', storeName: '合成門市', storeAddress: '臺北市中正區合成路 1 號' };
module.exports = { cartFixture, policy, recipient, methodsPolicy, storeRecipient };
