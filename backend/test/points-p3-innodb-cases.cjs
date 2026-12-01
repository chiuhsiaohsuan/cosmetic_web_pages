'use strict';
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const P = require('../services/points-repository'), R = require('../services/points-redemption');
const N = require('../services/in-app-notifications'), life = require('../services/points-lifecycle');
const checks = require('./points-innodb-checks.cjs');
const { version } = require('../services/data/taiwan-postal-areas.json');
const names = ['schema_012_and_grants', 'free_order_atomic_fefo', 'rollback_each_write', 'idempotency_case_and_race', 'commit_unknown_and_uncommitted', 'same_member_points_race', 'different_members_stock_race', 'cash_and_points_stock_race', 'rejections_and_shipping', 'revalidate_after_lock_wait', 'bigint_and_numeric_cursors', 'orders_dispatch_notifications_line', 'http_owner_admin_and_sealed_post', 'explain_redemption_and_admin'];
const ENV = Object.freeze({ POINTS_ENABLED: 'true', POINTS_REDEMPTION_ENABLED: 'true', IN_APP_NOTIFICATIONS_ENABLED: 'true' });
const pause = ms => new Promise(r => setTimeout(r, ms));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const digest = s => crypto.createHash('sha256').update(s).digest('hex');
function wrap(pool, { before, after, lostCommit = false } = {}) {
  return { query: (s, a) => pool.query(s, a), getConnection: async () => {
    const c = await pool.getConnection();
    return { query: async (s, a) => { await before?.(s, a); const r = await c.query(s, a); await after?.(s, a, r); return r; }, beginTransaction: () => c.beginTransaction(),
      commit: async () => { await c.commit(); if (lostCommit) throw Object.assign(Error('synthetic committed ACK loss'), { code: 'PROTOCOL_CONNECTION_LOST' }); }, rollback: () => c.rollback(), release: () => c.release() };
  } };
}
async function execute(ctx) {
  const { runId, admin, app, ro, q, results, setStage, extra, APP_GRANTS, RO_TABLES, APP, RO, DB } = ctx;
  const now = new Date(), DAY = 86400000; let seq = 0, big = 9007199254740993n, fixture;
  extra.fixtures = []; extra.races = []; extra.expectedFaults = [];
  const key = () => 'p3-' + runId + '-' + (++seq);
  const scalar = async (sql, a = []) => Number((await q(sql, a))[0][0].n);
  const executeTx = (fn, pool = app) => P.runTransaction(pool, fn);
  const audit = async u => { const r = await P.readSnapshot(app, c => P.reconcileMember(c, u, { now })); assert.equal(r.ok, true, JSON.stringify(r)); };
  async function scenario(name, work) {
    setStage(name); fixture = { name, users: [], products: [], addresses: [], keys: [] }; extra.fixtures.push(fixture);
    await work(); results.push({ name, status: 'PASS' });
  }
  async function user(role = 'member') {
    const [r] = await q("INSERT INTO users(name,email,password,phone,role,status,is_deleted) VALUES(?,?,?,'0912345678',?,'active',0)", ['Synthetic ' + runId, key() + '@example.test', 'x'.repeat(60), role]);
    fixture.users.push(r.insertId); return r.insertId;
  }
  async function address(u) {
    const id = String(big++);
    await q("INSERT INTO member_addresses(id,user_id,recipient_name,phone,county,district,address_detail,postal_code,address_data_version,created_at,updated_at) VALUES(?,?,'合成收件人','0912345678','臺北市','中正區','測試路123號','100',?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))", [id, u, version]);
    fixture.addresses.push(id); return id;
  }
  async function product(u, stock = 5, cost = 60) {
    const [r] = await q("INSERT INTO products(name,price,stock,status) VALUES('合成兌換商品',100,?,'active')", [stock]);
    await q("INSERT INTO points_redemption_items(product_id,points_cost,status,per_order_limit,shipping_mode,updated_by,updated_at) VALUES(?,?,'active',3,'free',?,UTC_TIMESTAMP(3))", [r.insertId, cost, u]);
    fixture.products.push(r.insertId); return r.insertId;
  }
  // Minimal valid preexisting balance, not a rerun of earn/activation acceptance.
  // Administrative fixture inserts use the original immutable ledger types and cache identities.
  async function balance(u, chunks = [40, 80], expiry = new Date(now.getTime() + 30 * DAY)) {
    const [[last]] = await q('SELECT CAST(COALESCE(MAX(id),0) AS CHAR) AS n FROM points_transactions');
    if (BigInt(last.n) >= big) big = BigInt(last.n) + 1000n;
    for (const points of chunks) {
      const id = String(big++), at = P.sqlUtc(new Date(now.getTime() - DAY));
      await q("INSERT INTO points_lots(id,user_id,source_type,source_ref,points,matures_at,effective_at,expires_at,created_at) VALUES(?,?,'admin_grant',?,?,?,?,?,?)", [id, u, key(), points, at, at, P.sqlUtc(expiry), at]);
      for (const [type, pd, ad] of [['earn', points, 0], ['activate', -points, points]]) {
        await q('INSERT INTO points_transactions(id,user_id,type,pending_delta,available_delta,lot_id,idem_key,request_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?)', [String(big++), u, type, pd, ad, id, digest(key()), digest(key()), at]);
      }
    }
    const sum = chunks.reduce((a, b) => a + b, 0);
    await q('INSERT INTO points_accounts(user_id,available_points,updated_at) VALUES(?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE available_points=available_points+VALUES(available_points)', [u, sum]);
  }
  async function seed({ stock = 5, chunks = [40, 80], expiry } = {}) {
    const u = await user(), a = await address(u), p = await product(u, stock); await balance(u, chunks, expiry); return { u, a, p };
  }
  const body = (s, qty = 1) => ({ productId: String(s.p), addressId: s.a, quantity: qty });
  const redeem = (s, qty = 1, k = key(), pool = app) => { fixture.keys.push({ userId: s.u, key: k }); return executeTx(c => R.redeem(c, s.u, body(s, qty), k, { env: ENV, now }), pool); };
  const snapshot = async s => {
    const out = {};
    for (const t of ['orders', 'points_redemption_orders', 'points_transactions', 'points_lots', 'points_accounts', 'member_notifications']) out[t] = (await q('SELECT * FROM ' + t + ' WHERE user_id=? ORDER BY 1', [s.u]))[0];
    out.stock = (await q('SELECT stock FROM products WHERE id=?', [s.p]))[0][0].stock;
    out.allocations = (await q('SELECT a.* FROM points_allocations a JOIN points_transactions t ON t.id=a.txn_id WHERE t.user_id=? ORDER BY a.id', [s.u]))[0];
    out.lines = (await q('SELECT i.* FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.user_id=? ORDER BY i.id', [s.u]))[0];
    out.requests = (await q('SELECT scope,request_key,payload_hash,result_json FROM order_requests WHERE scope=? ORDER BY request_key', ['points:' + s.u]))[0];
    return out;
  };

  // Existing orders/routes have a pool singleton. Bind it to this fixture only, before import.
  const dbFile = require.resolve('../db');
  const orderPool = { delegate: app, getConnection() { return this.delegate.getConnection(); }, query(s, a) { return this.delegate.query(s, a); } };
  const dbShim = { promise: () => orderPool, query(s, a, cb) { if (typeof a === 'function') { cb = a; a = []; } app.query(s, a).then(([rows]) => cb(null, rows), cb); } };
  require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: dbShim };
  const notificationFile = require.resolve('../services/in-app-notifications');
  require.cache[notificationFile].exports = { ...N, enqueueNotification: (c, event, env) => N.enqueueNotification(c, event, env ?? ENV) };
  const orders = require('../services/orders');

  async function waitForLock() {
    for (let i = 0; i < 80; i++) { if (await scalar('SELECT COUNT(*) AS n FROM performance_schema.data_lock_waits') > 0) return; await pause(25); }
    assert.fail('second independent connection did not enter an InnoDB lock wait');
  }
  async function race(first, second, pattern = /SELECT .*FROM products WHERE/) {
    const held = deferred(), release = deferred(), ids = new Set(); let firstPaused = false;
    const monitored = wrap(app, { after: async (s, a, r) => { if (pattern.test(s) && /FOR UPDATE/.test(s) && !firstPaused) { firstPaused = true; held.resolve(); await release.promise; } } });
    const tracked = pool => ({ query: (s, a) => pool.query(s, a), getConnection: async () => { const c = await pool.getConnection(); const [[id]] = await c.query('SELECT CONNECTION_ID() AS n'); ids.add(Number(id.n)); return c; } });
    const one = first(tracked(monitored));
    // Surface a first-connection SQL error immediately instead of hanging on a barrier.
    await Promise.race([held.promise, one.then(() => { throw Error('first transaction never reached lock barrier'); })]);
    const two = second(tracked(app)); let outcomes;
    try { await waitForLock(); } finally { release.resolve(); outcomes = await Promise.allSettled([one, two]); }
    assert.equal(ids.size, 2, 'two independent MySQL connections');
    extra.races.push({ name: fixture.name, connectionIds: [...ids], lockWaitObserved: true, outcomes: outcomes.map(r => ({ status: r.status, code: r.reason?.code, message: r.reason?.message, value: r.value?.value })) });
    return outcomes;
  }

  await scenario(names[0], async () => {
    const before = extra.schemaBefore012, after = extra.schemaAfter012;
    assert.equal(after.tables.length, 32); assert.ok(after.tables.every(t => t.engine === 'InnoDB'));
    assert.deepEqual(before.foreignKeys, after.foreignKeys); assert.deepEqual(before.checks, after.checks); assert.deepEqual(before.indexes, after.indexes);
    const added = after.columns.filter(c => !before.columns.some(b => b.t === c.t && b.n === c.n));
    assert.deepEqual(added.map(c => [c.t, c.n, c.type, c.nullable]), [['points_redemption_orders', 'product_name_snapshot', 'varchar(255)', 'YES']]);
    const changed = after.columns.filter(c => before.columns.some(b => b.t === c.t && b.n === c.n && JSON.stringify(b) !== JSON.stringify(c)));
    assert.deepEqual(changed.map(c => [c.t, c.n, c.type]), [['orders', 'payment_method', "enum('bank_transfer','cash_on_delivery','points')"]]);
    assert.equal(await scalar('SELECT COUNT(*) AS n FROM information_schema.triggers WHERE trigger_schema=DATABASE()'), 7);
    const [constraints] = await q("SELECT t.table_name AS t,t.constraint_name AS name,t.enforced AS enforced,c.check_clause AS clause FROM information_schema.table_constraints t JOIN information_schema.check_constraints c ON c.constraint_schema=t.constraint_schema AND c.constraint_name=t.constraint_name WHERE t.table_schema=DATABASE() AND t.constraint_type='CHECK'");
    assert.ok(constraints.length >= 15 && constraints.every(c => c.enforced === 'YES'));
    extra.schemaSummary = { tables: after.tables.length, fkColumns: after.foreignKeys.length, checks: constraints.length, triggers: 7, indexesUnchangedBy012: true, constraints };
    const grants = {};
    for (const account of [APP, RO]) grants[account] = (await q("SHOW GRANTS FOR '" + account + "'@'127.0.0.1'"))[0].map(r => Object.values(r)[0]);
    assert.deepEqual(checks.compareGrants(grants[APP], APP_GRANTS, DB), []); assert.deepEqual(checks.compareReadonlyGrants(grants[RO], RO_TABLES, DB), []);
    assert.deepEqual(checks.checkVisibleDatabases((await app.query('SHOW DATABASES'))[0], DB), []); extra.grants = grants;
    const denied = e => ['ER_TABLEACCESS_DENIED_ERROR', 'ER_COLUMNACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_SPECIFIC_ACCESS_DENIED_ERROR'].includes(e.code);
    for (const sql of ['DELETE FROM orders LIMIT 1', 'UPDATE products SET price=0', 'UPDATE orders SET total_amount=0', 'UPDATE users SET role=role', 'UPDATE member_addresses SET address_detail=address_detail', 'ALTER TABLE orders ADD COLUMN forbidden INT', 'DROP TABLE orders', 'SELECT * FROM mysql.user']) await assert.rejects(app.query(sql), denied, sql);
    // Explicitly expected permission failures are not unexpected SQL failures.
    await assert.rejects(executeTx(c => c.query('SELECT * FROM products FOR UPDATE'), ro), denied);
  });
  await scenario(names[1], async () => {
    const s = await seed(), before = await snapshot(s), { value: r } = await redeem(s); const after = await snapshot(s);
    assert.equal(r.pointsSpent, 60); assert.equal(typeof r.debitTxnId, 'string'); assert.ok(BigInt(r.debitTxnId) > BigInt(Number.MAX_SAFE_INTEGER));
    assert.deepEqual([after.orders.length, after.lines.length, after.points_redemption_orders.length, after.points_transactions.length - before.points_transactions.length, after.member_notifications.length, after.requests.length], [1, 1, 1, 1, 1, 1]);
    assert.deepEqual(after.allocations.map(a => Number(a.points)), [40, 20]); assert.equal(after.stock, 4);
    assert.equal(after.orders[0].payment_method, 'points'); assert.equal(after.orders[0].payment_status, '未付款'); assert.equal(after.orders[0].paid_at, null); assert.equal(Number(after.orders[0].total_amount), 0);
    assert.equal(after.points_redemption_orders[0].shipping_payment_status, 'not_required'); await audit(s.u); extra.atomicExample = { result: r, snapshot: after };
  });
  await scenario(names[2], async () => {
    for (const prefix of ['INSERT INTO orders', 'INSERT INTO order_items', 'INSERT INTO points_transactions', 'INSERT INTO points_allocations', 'UPDATE points_accounts SET available_points', 'UPDATE products SET stock=', 'INSERT INTO points_redemption_orders', 'INSERT INTO member_notifications', 'UPDATE order_requests SET result_json']) {
      const s = await seed(), before = await snapshot(s);
      const faulty = wrap(app, { before: sql => { if (sql.startsWith(prefix)) throw Object.assign(Error('deliberate P3 write interruption'), { code: 'SYNTH_FAIL' }); } });
      await assert.rejects(redeem(s, 1, key(), faulty), e => e.code === 'SYNTH_FAIL' && e.pointsOutcome === 'rolled_back');
      assert.deepEqual(await snapshot(s), before, prefix); await audit(s.u); extra.expectedFaults.push({ prefix, rollbackIdentical: true });
    }
  });
  await scenario(names[3], async () => {
    const s = await seed(), k = key(), first = (await redeem(s, 1, k)).value;
    assert.deepEqual((await redeem(s, 1, k.toUpperCase())).value, { ...first, replayed: true });
    await assert.rejects(redeem(s, 2, k), { code: 'REDEMPTION_IDEMPOTENCY_CONFLICT', status: 409 });
    const k2 = key(), a = await race(p => redeem(s, 1, k2, p), p => redeem(s, 1, k2, p));
    assert.ok(a.every(x => x.status === 'fulfilled')); assert.deepEqual(a.map(x => x.value.value.replayed === true).sort(), [false, true]);
    assert.equal(await scalar('SELECT COUNT(*) AS n FROM orders WHERE user_id=?', [s.u]), 2); await audit(s.u);
  });
  await scenario(names[4], async () => {
    const s = await seed(), k = key(); let work = 0;
    const lossy = wrap(app, { lostCommit: true, before: sql => { if (sql.startsWith('INSERT INTO orders')) work++; } });
    await assert.rejects(redeem(s, 1, k, lossy), { code: 'POINTS_COMMIT_UNKNOWN', pointsOutcome: 'unknown' }); assert.equal(work, 1);
    assert.equal((await R.byRequest(ro, s.u, k)).status, 'committed'); assert.equal((await R.byRequest(ro, await user(), k)).status, 'not_found');
    const s2 = await seed(), k2 = key(), c = await app.getConnection();
    try { await c.beginTransaction(); await R.redeem(c, s2.u, body(s2), k2, { env: ENV, now });
      assert.deepEqual(await R.byRequest(ro, s2.u, k2), { status: 'not_found', retryAllowed: false }); await c.rollback();
    } finally { c.release(); }
    assert.equal((await R.byRequest(ro, s2.u, k2)).status, 'not_found'); await audit(s.u); await audit(s2.u);
  });
  await scenario(names[5], async () => {
    const s = await seed({ stock: 4 }); const r = await race(p => redeem(s, 2, key(), p), p => redeem(s, 2, key(), p));
    assert.equal(r.filter(x => x.status === 'fulfilled').length, 1); assert.equal(r.find(x => x.status === 'rejected').reason.code, 'POINTS_INSUFFICIENT'); await audit(s.u);
  });
  await scenario(names[6], async () => {
    const s = await seed({ stock: 1 }), u = await user(), a = await address(u); await balance(u); const t = { u, a, p: s.p };
    const r = await race(p => redeem(s, 1, key(), p), p => redeem(t, 1, key(), p)); assert.equal(r.filter(x => x.status === 'fulfilled').length, 1); assert.equal(r.find(x => x.status === 'rejected').reason.code, 'OUT_OF_STOCK'); await audit(s.u); await audit(u);
  });
  await scenario(names[7], async () => {
    for (const cashFirst of [false, true]) {
      const s = await seed({ stock: 1 }), cashUser = await user();
      const cash = async p => { orderPool.delegate = p; try { return { value: await orders.create({ receiver_name: '合成現金訂單', receiver_phone: '0912345678', receiver_address: '合成地址', receiver_email: 'cash@example.test', items: [{ product_id: s.p, quantity: 1 }] }, cashUser, true, key(), cashUser) }; } finally { orderPool.delegate = app; } };
      const r = cashFirst ? await race(cash, p => redeem(s, 1, key(), p)) : await race(p => redeem(s, 1, key(), p), cash);
      assert.equal(r.filter(x => x.status === 'fulfilled').length, 1); const e = r.find(x => x.status === 'rejected').reason;
      if (cashFirst) assert.equal(e.code, 'OUT_OF_STOCK'); else assert.ok(e.status === 400 && e.message.includes('庫存不足'));
      assert.equal(await scalar('SELECT stock AS n FROM products WHERE id=?', [s.p]), 0); assert.equal(await scalar('SELECT COUNT(*) AS n FROM order_items WHERE product_id=?', [s.p]), 1); await audit(s.u);
    }
  });
  await scenario(names[8], async () => {
    const cases = [
      ['POINTS_INSUFFICIENT', async s => {}, 3],
      ['POINTS_DEBT', async s => { await q("INSERT INTO points_transactions(user_id,type,debt_delta,idem_key,request_hash,created_at) VALUES(?,'adjust',1,?,?,UTC_TIMESTAMP(3))", [s.u, digest(key()), digest(key())]); await q('UPDATE points_accounts SET debt_points=1 WHERE user_id=?', [s.u]); }],
      ['POINTS_INSUFFICIENT', async () => {}, 1, { expiry: new Date(now.getTime() - 1) }],
      ['REDEMPTION_ITEM_UNAVAILABLE', s => q("UPDATE products SET status='inactive' WHERE id=?", [s.p])],
      ['REDEMPTION_ITEM_UNAVAILABLE', s => q("UPDATE points_redemption_items SET status='paused' WHERE product_id=?", [s.p])],
      ['REDEMPTION_PERIOD_CLOSED', s => q('UPDATE points_redemption_items SET ends_at=? WHERE product_id=?', [P.sqlUtc(now), s.p])],
      ['ADDRESS_DATA_VERSION', s => q("UPDATE member_addresses SET address_data_version='obsolete' WHERE id=?", [s.a])],
      ['REDEMPTION_ADDRESS_NOT_FOUND', async s => { s.a = await address(await user()); }],
      ['REDEMPTION_LIMIT', async () => {}, 4],
      ['SHIPPING_POLICY_UNDECIDED', s => q("UPDATE points_redemption_items SET shipping_mode='fixed',shipping_fee=0 WHERE product_id=?", [s.p])],
      ['SHIPPING_POLICY_UNDECIDED', s => q("UPDATE points_redemption_items SET shipping_mode='threshold_free',shipping_fee=60,free_shipping_min_points=1 WHERE product_id=?", [s.p])],
      ['SHIPPING_RESTRICTED', s => q("UPDATE points_redemption_items SET shipping_mode='restricted' WHERE product_id=?", [s.p])],
    ];
    for (const [code, edit, qty = 1, seedOptions = {}] of cases) { const s = await seed(seedOptions); await edit(s); const before = await snapshot(s); await assert.rejects(redeem(s, qty), { code }); assert.deepEqual(await snapshot(s), before, code); }
  });
  await scenario(names[9], async () => {
    for (const target of ['product', 'item', 'address']) {
      const s = await seed(), c = await admin.getConnection(); let pending;
      try { await c.beginTransaction();
        await c.query(target === 'product' ? 'SELECT * FROM products WHERE id=? FOR UPDATE' : target === 'item' ? 'SELECT * FROM points_redemption_items WHERE product_id=? FOR UPDATE' : 'SELECT * FROM member_addresses WHERE id=? FOR UPDATE', [target === 'address' ? s.a : s.p]);
        pending = redeem(s); const settled = Promise.allSettled([pending]); await waitForLock();
        if (target === 'product') await c.query("UPDATE products SET status='inactive' WHERE id=?", [s.p]);
        if (target === 'item') await c.query("UPDATE points_redemption_items SET status='paused' WHERE product_id=?", [s.p]);
        if (target === 'address') await c.query("UPDATE member_addresses SET address_data_version='obsolete',version=version+1 WHERE id=?", [s.a]);
        await c.commit(); const [r] = await settled; assert.equal(r.status, 'rejected'); assert.equal(r.reason.code, target === 'address' ? 'ADDRESS_DATA_VERSION' : 'REDEMPTION_ITEM_UNAVAILABLE');
      } finally { await c.rollback(); c.release(); if (pending) await Promise.allSettled([pending]); }
      assert.equal(await scalar('SELECT COUNT(*) AS n FROM orders WHERE user_id=?', [s.u]), 0); await audit(s.u);
    }
  });
  await scenario(names[10], async () => {
    const s = await seed({ stock: 30, chunks: [2000] });
    await q('ALTER TABLE orders AUTO_INCREMENT=95');
    for (let i = 0; i < 23; i++) await redeem(s);
    const pages = [], all = []; let before;
    do { const p = await R.history(ro, s.u, before); pages.push(p.items.length); all.push(...p.items.map(x => x.orderId)); before = p.nextCursor ?? undefined; } while (before);
    assert.deepEqual(pages, [20, 3]); assert.equal(new Set(all).size, 23); assert.ok(all.every((id, i) => !i || Number(all[i - 1]) > Number(id)));
    const snapshot = await R.orderSnapshot(ro, all[0], s.u); assert.equal(typeof snapshot.debit_txn_id, 'string'); assert.ok(BigInt(snapshot.debit_txn_id) > 9007199254740991n);
    assert.ok(BigInt(s.a) > 9007199254740991n); await audit(s.u);
  });
  let httpOrder, httpOwner, httpOther, httpAdmin, httpKey;
  await scenario(names[11], async () => {
    const s = await seed(); httpKey = key(); const { value } = await redeem(s, 1, httpKey); httpOrder = value.orderId; httpOwner = s.u; httpOther = await user(); httpAdmin = await user('admin');
    let d = await orders.detail(httpOrder, s.u); assert.equal(d.order_type, 'points_redemption');
    const frozen = [d.receiver_address, d.items[0].product_name]; await q("UPDATE products SET name='後來改名' WHERE id=?", [s.p]); await q("UPDATE member_addresses SET address_detail='後來地址456號',version=version+1 WHERE id=?", [s.a]);
    d = await orders.detail(httpOrder, s.u); assert.deepEqual([d.receiver_address, d.items[0].product_name], frozen);
    assert.equal(require('../services/member-order-category').categoryFor(d), 'awaiting_shipment');
    await assert.rejects(orders.status(httpOrder, { order_status: '已取消', cancel_reason: 'synthetic' }, s.u), { status: 409 });
    await assert.rejects(orders.status(httpOrder, { payment_status: '已付款' }, undefined, true), { status: 409 });
    await assert.rejects(orders.shipment(httpOrder, {}, true, { senderMode: 'mock' }), { status: 409 });
    await orders.shipment(httpOrder, { carrier_name: '合成物流', carrier_code: 'TEST', tracking_number: 'SYNTHETIC-ONLY', tracking_url: '', logistics_status: '待交寄' });
    await assert.rejects(orders.shipment(httpOrder, { expected_dispatch_version: '0'.repeat(64) }, true, { senderMode: 'mock' }), { status: 409 });
    d = await orders.detail(httpOrder, s.u); await orders.shipment(httpOrder, { expected_dispatch_version: d.dispatch_version }, true, { senderMode: 'mock' }); await orders.shipment(httpOrder, { expected_dispatch_version: d.dispatch_version }, true, { senderMode: 'mock' });
    assert.equal(await scalar('SELECT COUNT(*) AS n FROM notification_outbox WHERE order_id=?', [httpOrder]), 1);
    assert.equal(await scalar("SELECT COUNT(*) AS n FROM member_notifications WHERE user_id=? AND kind='shipment_dispatched'", [s.u]), 1);
    assert.equal(await scalar("SELECT COUNT(*) AS n FROM notification_outbox WHERE sender_mode<>'mock'"), 0); assert.equal(await scalar('SELECT COUNT(*) AS n FROM notification_attempts'), 0);
    for (const event of ['payment_confirmed', 'order_completed']) assert.equal((await executeTx(c => life.grantForOrderEvent(c, { orderId: httpOrder, event }, { env: ENV, now }))).value.reason, 'REDEMPTION_ORDER');
    await orders.status(httpOrder, { order_status: '已完成' }, s.u); d = await orders.detail(httpOrder, s.u); assert.equal(d.payment_status, '未付款'); assert.equal(d.paid_at, null); await audit(s.u);
  });
  await scenario(names[12], async () => {
    const express = require('express'), jwt = require('jsonwebtoken'), secret = crypto.randomBytes(32).toString('hex');
    const verifierModule = require('../middleware/verifyToken'); const verifyToken = verifierModule.createVerifyToken({ database: dbShim, enabled: () => true, secret: () => secret });
    require.cache[require.resolve('../middleware/verifyToken')].exports = verifyToken;
    const verifyAdmin = require('../middleware/verifyAdmin');
    const { createPointsRouters } = require('../routes/points'), routers = createPointsRouters({ pool: app, verifyToken, verifyAdmin, env: ENV, now: () => now });
    const api = express(); api.use(express.json(), require('cookie-parser')()); api.use('/api/member/points', routers.member); api.use('/api/admin/points', routers.admin);
    api.use('/api/orders', require('../routes/order')); api.use('/api/admin/orders', require('../routes/adminOrders')); api.use('/api/payments', require('../routes/payment'));
    const server = api.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
    const call = (url, u, method = 'GET', body) => fetch('http://127.0.0.1:' + server.address().port + url, { method, headers: { 'Content-Type': 'application/json', ...(u ? { Cookie: 'token=' + jwt.sign({ id: u, auth_version: 0 }, secret) } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    try {
      assert.equal((await call('/api/member/points/redemptions')).status, 401);
      assert.equal((await call('/api/admin/orders?type=points_redemption', httpOther)).status, 403);
      assert.equal((await call('/api/admin/points/items', httpOther)).status, 403);
      assert.equal((await call('/api/orders/' + httpOrder, httpOther)).status, 404);
      assert.equal((await (await call('/api/member/points/redemptions/by-request/' + httpKey, httpOther)).json()).status, 'not_found');
      assert.equal((await (await call('/api/member/points/redemptions/by-request/' + httpKey, httpOwner)).json()).status, 'committed');
      const before = await scalar('SELECT COUNT(*) AS n FROM orders'); const sealed = await call('/api/member/points/redemptions', httpOwner, 'POST', {}); assert.equal(sealed.status, 503); assert.equal((await sealed.json()).code, 'REDEMPTION_NOT_OPEN'); assert.equal(await scalar('SELECT COUNT(*) AS n FROM orders'), before);
      assert.equal((await call('/api/payments', httpOwner, 'POST', { order_id: httpOrder })).status, 409);
      const r = await call('/api/admin/orders?type=points_redemption', httpAdmin); assert.equal(r.status, 200); assert.ok((await r.json()).data.every(o => o.order_type === 'points_redemption'));
      const cash = await call('/api/admin/orders?type=cash', httpAdmin); assert.equal(cash.status, 200); assert.ok((await cash.json()).data.every(o => o.order_type === 'cash'));
    } finally { await new Promise(r => server.close(r)); }
  });
  await scenario(names[13], async () => {
    const u = await user(), a = await address(u), p = await product(u, 3); await balance(u);
    const fillUser = await user();
    await q('SET SESSION cte_max_recursion_depth=5000');
    await q("INSERT INTO orders(user_id,receiver_name,total_amount,payment_method,order_status,payment_status) WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM s WHERE i<3000) SELECT ?,'合成填充',100,'bank_transfer','已成立','未付款' FROM s", [u]);
    await q("INSERT INTO points_lots(user_id,source_type,source_ref,points,matures_at,created_at) WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM s WHERE i<3000) SELECT ?,'admin_grant',CONCAT(?,i),1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3) FROM s", [fillUser, 'fill-' + runId]);
    await q("INSERT INTO points_transactions(user_id,type,idem_key,request_hash,created_at) WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM s WHERE i<3000) SELECT ?,'adjust',SHA2(CONCAT(?,i),256),SHA2('fill',256),UTC_TIMESTAMP(3) FROM s", [fillUser, 'fill-' + runId]);
    await q('ANALYZE TABLE orders,points_redemption_orders,order_requests,points_transactions,points_lots,points_allocations');
    const seen = [], capture = wrap(app, { before: (sql, args) => { if (/^SELECT/.test(sql)) seen.push({ sql, args }); } });
    const s = { u, a, p }; await redeem(s, 1, key(), capture);
    seen.push({ sql: "SELECT id FROM orders WHERE 1=1 AND payment_method='points' ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?", args: [10, 0] });
    seen.push({ sql: 'SELECT r.order_id FROM points_redemption_orders r WHERE r.user_id=? ORDER BY r.order_id DESC LIMIT 21', args: [u] });
    const unique = new Map(seen.map(x => [x.sql, x])); extra.explain = [];
    for (const { sql, args } of unique.values()) {
      const [rows] = await q('EXPLAIN ' + sql, args); const plan = rows.map(r => ({ table: r.table, type: r.type, key: r.key, possible: r.possible_keys, rows: Number(r.rows), extra: r.Extra }));
      extra.explain.push({ sql, plan });
      assert.deepEqual(plan.filter(r => r.type === 'ALL' && r.rows > 200), [], 'large-table ALL scan: ' + sql);
    }
    extra.tableRows = { orders: await scalar('SELECT COUNT(*) AS n FROM orders'), lots: await scalar('SELECT COUNT(*) AS n FROM points_lots'), transactions: await scalar('SELECT COUNT(*) AS n FROM points_transactions') };
    assert.ok(extra.explain.length >= 8 && extra.tableRows.orders > 3000); await audit(u);
  });
}
module.exports = { names, execute, wrap, deferred };
