'use strict';
// SQL contract double with per-request/member/product mutexes and undo logs. Not a SQL engine.
// Uses the actual service + repository + notification INSERTs; unknown SQL fails closed.
const { version } = require('../services/data/taiwan-postal-areas.json');
function fixture() {
  const state = { users: [1, 2].map(id => ({ id, email: `member${id}@example.test`, status: 'active', is_deleted: 0 })),
    product: {catalog_visibility:'points_only', id: 7, name: '原始商品名稱', status: 'active', stock: 3 },
    item: { product_id: 7, points_cost: 60, status: 'active', per_order_limit: 3, shipping_mode: 'free', shipping_fee: null, free_shipping_min_points: null, starts_at: null, ends_at: null },
    addresses: [1, 2].map(user_id => ({ id: String(user_id), user_id, recipient_name: '合成收件人', phone: '0912345678', county: '臺北市', district: '中正區', postal_code: '100', address_detail: '測試路123號', address_data_version: version })),
    lots: [1, 2].flatMap(userId => [{ id: String(userId * 10), userId, points: 40, expiresAt: '2027-01-01T00:00:00Z' }, { id: String(userId * 10 + 1), userId, points: 80, expiresAt: '2027-06-01T00:00:00Z' }]),
    txns: [], allocations: [], orders: [], lines: [], redemptions: [], requests: [], notices: [], accounts: {}, commits: 0, rollbacks: 0, locks: [], queries: [], failOn: null, ackLoss: false };
  let seq = 100, tails = new Map();
  const pool = { getConnection: async () => {
    let undo = [], held = new Map(), committed = false;
    const lock = async key => {
      if (held.has(key)) return;
      let unlock; const tail = tails.get(key) || Promise.resolve();
      tails.set(key, new Promise(r => { unlock = r; })); await tail;
      held.set(key, unlock); state.locks.push(key);
    };
    const insert = (array, row) => { array.push(row); undo.push(() => array.splice(array.indexOf(row), 1)); };
    const change = (obj, fields) => { const before = { ...obj }; Object.assign(obj, fields); undo.push(() => { for (const k of Object.keys(obj)) delete obj[k]; Object.assign(obj, before); }); };
    const c = { beginTransaction: async () => {},
      commit: async () => { committed = true; undo = []; state.commits++; if (state.ackLoss) { state.ackLoss = false; throw Error('synthetic committed ACK lost'); } },
      rollback: async () => { if (!committed) { undo.reverse().forEach(fn => fn()); undo = []; state.rollbacks++; } },
      release: () => { for (const unlock of held.values()) unlock(); held.clear(); },
      query: async (sql, a = []) => {
        state.queries.push(sql);
        if (state.failOn && sql.startsWith(state.failOn)) throw Object.assign(Error('synthetic SQL failure'), { code: 'SYNTH_FAIL' });
        if (sql.startsWith('SET TRANSACTION')) return [[]];
        if (sql.startsWith('INSERT INTO order_requests')) {
          await lock('request:' + a[0] + ':' + a[1]);
          if (!state.requests.some(r => r.scope === a[0] && r.request_key === a[1])) insert(state.requests, { scope: a[0], request_key: a[1], payload_hash: a[2], result_json: null }); return [{}];
        }
        if (sql.startsWith('SELECT * FROM order_requests') || sql.startsWith('SELECT result_json FROM order_requests')) return [state.requests.filter(r => r.scope === a[0] && r.request_key === a[1])];
        if (sql.startsWith('UPDATE order_requests')) { const r = state.requests.find(r => r.scope === a[1] && r.request_key === a[2]); change(r, { result_json: a[0] }); return [{ affectedRows: 1 }]; }
        if (sql.startsWith('SELECT id,email,status,is_deleted FROM users')) { await lock('user:' + a[0]); return [state.users.filter(u => u.id === a[0])]; }
        if (sql.startsWith('INSERT INTO points_accounts')) { await lock('user:' + a[0]); if (!state.accounts[a[0]]) { state.accounts[a[0]] = { available: 120 }; undo.push(() => delete state.accounts[a[0]]); } return [{}]; }
        if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: a[0] }]];
        if(sql.startsWith('SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS'))return [Object.hasOwn(state.product,'family_id')?[{COLUMN_NAME:'family_id'},{COLUMN_NAME:'sku_version'}]:[]];
        if(/^SELECT (family_id,sku_version|family_id|sku_version) FROM products/.test(sql)){if(!Object.hasOwn(state.product,'family_id'))throw Object.assign(Error('pre-021 fixture'),{code:'ER_BAD_FIELD_ERROR'});return [[state.product]];}
        if (sql.startsWith('SELECT id,name,status,stock,fulfillment_type,catalog_visibility FROM products')) { if (sql.endsWith('FOR UPDATE')) await lock('product:' + a[0]); return [a[0] === 7 ? [state.product] : []]; }
        if (sql.startsWith('SELECT * FROM points_redemption_items')) return [a[0] === 7 ? [state.item] : []];
        if (sql.startsWith('SELECT * FROM member_addresses')) return [state.addresses.filter(r => r.user_id === a[0] && r.id === a[1])];
        if (sql.includes('FROM points_lots l') && sql.includes('AS lotPoints')) {
          const rows = state.lots.filter(l => l.userId === a[0]).map(l => ({ lotId: l.id, sourceType: 'admin_grant', lotPoints: l.points,
            allocated: state.allocations.filter(x => x.lotId === l.id).reduce((s, x) => s + x.points, 0), maturesAt: '2026-01-01T00:00:00Z', effectiveAt: '2026-01-01T00:00:00Z', expiresAt: l.expiresAt, voidedAt: null }))
            .filter(l => l.lotPoints > l.allocated && (!sql.includes('l.expires_at>?') || l.expiresAt > a[2].replace(' ', 'T')));
          return [rows];
        }
        if (sql.startsWith('SELECT CAST(COALESCE(SUM(pending_delta)')) return [[{ pending: 0, available: 120 + state.txns.filter(t => t.userId === a[0]).reduce((s, t) => s + t.ad, 0), debt: state.debt || 0 }]];
        if (sql.startsWith('SELECT type,CAST')) return [state.txns.filter(t => t.userId === a[0]).map(t => ({ type: 'redeem', total: -t.ad }))];
        if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,request_hash')) return [state.txns.filter(t => t.key === a[0]).map(t => ({ id: t.id, requestHash: t.hash }))];
        if (sql.startsWith('INSERT INTO orders')) { const id = ++seq; insert(state.orders, { id, user_id: a[0], receiver_name: a[1], receiver_phone: a[2], receiver_email: a[3], receiver_address: a[4], snapshot: a.slice(5), payment_method: 'points', total_amount: 0, order_status: '已成立', payment_status: '未付款' }); return [{ insertId: id }]; }
        if (sql.startsWith('INSERT INTO order_items')) { insert(state.lines, { orderId: a[0], productId: a[1], quantity: a[2], price: 0 }); return [{}]; }
        if (sql.startsWith('INSERT INTO points_transactions')) { insert(state.txns, { id: String(++seq), userId: a[0], ad: a[3], orderId: a[5], key: a[6], hash: a[7] }); return [{}]; }
        if (sql.startsWith('INSERT INTO points_allocations')) { insert(state.allocations, { txnId: a[0], lotId: a[1], points: a[2] }); return [{}]; }
        if (sql.startsWith('UPDATE points_accounts SET available_points')) { change(state.accounts[a[1]], { available: state.accounts[a[1]].available - a[0] }); return [{}]; }
        if (sql.startsWith('UPDATE products SET stock=stock-')) { if (state.product.stock < a[0]) return [{ affectedRows: 0 }]; change(state.product, { stock: state.product.stock - a[0] }); return [{ affectedRows: 1 }]; }
        if (sql.startsWith('INSERT INTO points_redemption_orders')) { insert(state.redemptions, { order_id: a[0], user_id: a[1], product_id: a[2], quantity: a[3], points_each: a[4], points_spent: a[5], debit_txn_id: a[6], product_name_snapshot: a[7], shipping_mode: 'free', shipping_fee: 0, shipping_payment_status: 'not_required' }); return [{}]; }
        if (sql.startsWith('INSERT INTO member_notifications')) { insert(state.notices, { userId: a[0], key: a[1], kind: a[2], reference: a[4] }); return [{}]; }
        if (sql.startsWith('SELECT r.*,CAST')) return [state.redemptions.filter(r => r.order_id === a[0] && (a[1] === undefined || r.user_id === a[1]))];
        if (sql === 'SELECT * FROM orders WHERE id=? FOR UPDATE') { await lock('order:'+a[0]); return [state.orders.filter(o => String(o.id) === String(a[0]))]; }
        if (sql.startsWith('SELECT id,user_id,order_status FROM orders')) return [state.orders.filter(o => o.id === a[0])];
        if (sql.startsWith('SELECT order_id FROM points_redemption_orders')) return [state.redemptions.filter(r => r.order_id === a[0])];
        if (sql.startsWith('SELECT r.order_id AS orderId')) return [state.redemptions.filter(r => r.user_id === a[0] && (!a[1] || r.order_id < a[1])).sort((a, b) => b.order_id - a.order_id).map(r => ({ orderId: r.order_id, productName: r.product_name_snapshot, quantity: r.quantity, pointsSpent: r.points_spent, orderStatus: '已成立', shippingFee: 0, shippingPaymentStatus: 'not_required' }))];
        // points-hold-compatibility: active mall reservations block legacy point writers.
        if (sql.startsWith('SELECT order_id FROM points_mall_point_holds WHERE user_id=?')) return [(state.mallHolds || []).filter(h => String(h.userId) === String(a[0])).map(h => ({ order_id: h.orderId }))];
        throw Error('Unexpected redemption SQL: ' + sql);
      } };
    return c;
  }, query: async (s, a) => { const c = await pool.getConnection(); try { return await c.query(s, a); } finally { c.release(); } } };
  return { pool, state };
}
module.exports = { fixture };
