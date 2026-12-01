'use strict';
const assert = require('node:assert/strict'), crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const { performance } = require('node:perf_hooks');
const P = require('../services/points-repository'), R = require('../services/points-redemption');
const { expiresAt } = require('../services/points-calendar');
const { version } = require('../services/data/taiwan-postal-areas.json');
const schema = require('../../verification/initialize-member-synthetic.cjs');
const names = ['distributed_fixture_and_before_plans', 'migration_013_and_index_evidence', 'admin_types_scopes_and_pages', 'member_history_requests_and_orders', 'storage_and_write_maintenance', 'large_offset_and_final_assessment'];
const INDEXES = { idx_orders_payment_created: ['payment_method', 'created_at', 'id', 'order_status'], idx_orders_created_filter: ['created_at', 'id', 'payment_method', 'order_status'], idx_orders_status_created: ['order_status', 'created_at', 'id', 'payment_method'] };
const TYPES = ['all', 'points_redemption', 'cash'], SCOPES = ['all', 'ongoing', 'history', 'cancelled'];
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
function safeCount(value) {
  assert.ok(typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)), 'invalid count');
  const n=Number(value); assert.ok(Number.isSafeInteger(n) && n>=0, 'unsafe count'); return n;
}
function exactSum(value) { assert.ok(typeof value==='string' && /^\d+$/.test(value) || typeof value==='number' && Number.isSafeInteger(value) && value>=0, 'invalid SUM'); return String(value); }
function assertTriggerCount(result) { const [[row]]=result; assert.equal(safeCount(row.n),7); }
function metrics(tree) {
  const found = [...tree.matchAll(/actual time=(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\.\.(\d+(?:\.\d+)?(?:e[+-]?\d+)?) rows=(\d+(?:\.\d+)?(?:e[+-]?\d+)?) loops=(\d+)/ig)];
  assert.ok(found.length, 'EXPLAIN ANALYZE must contain actual timings and rows');
  return { rootMs: Number(found[0][2]), maxRows: Math.max(...found.map(m => Number(m[3]) * Number(m[4]))), iterators: found.length };
}
const policy=require('./points-p3-indexes-policy.cjs');
const judge=policy.judge;
const matches = (o, type, scope) => (type === 'all' || (type === 'cash' ? o.payment_method !== 'points' : o.payment_method === 'points')) &&
  (scope === 'all' || scope === 'history' ? scope === 'all' || o.order_status === '已完成' : scope === 'cancelled' ? o.order_status === '已取消' : !['已完成', '已取消'].includes(o.order_status));
const sorted = rows => [...rows].sort((a, b) => a.created_at === b.created_at ? b.id - a.id : a.created_at < b.created_at ? 1 : -1);

async function execute(ctx) {
  const { runId, q, admin, app, extra, results, setStage, DB } = ctx;
  let activeLabel, activeKind, captures = [], server, base, cookies = {}, model = [], beforeSchema, beforeDigest, beforeIndexes;
  extra.plansBefore = []; extra.plansAfter = []; extra.distribution = {}; extra.measurements = {};
  const now = new Date('2026-10-23T00:00:00.000Z'), BIG = 9007199254740993n, users = 80, total = 24000;
  const addressId = u => String(BIG + 200000n + BigInt(u)), lotId = u => String(BIG + 100000n + BigInt(u));
  const key = id => 'idx-' + runId + '-' + id;
  const profilePool = { getConnection: () => app.getConnection(), query: async (sql, args) => {
    if (activeLabel && (/^SELECT (?:COUNT\(\*\) AS total|id) FROM orders WHERE/.test(sql) || activeKind === 'repository')) captures.push({ label: activeLabel, kind: /^SELECT COUNT/.test(sql) ? 'count' : activeKind, sql, args: args ?? [] });
    return app.query(sql, args);
  } };
  async function scenario(name, work) { setStage(name); await work(); results.push({ name, status: 'PASS' }); }
  async function bulk(table, columns, rows) {
    assert.match(table, /^[a-z_]+$/); assert.ok(columns.every(c => /^[a-z_]+$/.test(c)));
    for (let start = 0; start < rows.length; start += 400) {
      const part = rows.slice(start, start + 400); await q('INSERT INTO ' + table + '(' + columns.join(',') + ') VALUES ' + part.map(() => '(' + columns.map(() => '?').join(',') + ')').join(','), part.flat());
    }
  }
  async function profile(item, phase, enforce) {
    assert.match(item.sql, /^SELECT /); assert.ok(!/\bFORCE\s+INDEX\b/i.test(item.sql));
    const [rows] = await q('EXPLAIN ' + item.sql, item.args);
    const observations=[];
    // Explicit warm-up, then five sequential warm observations in both phases.
    await q('EXPLAIN ANALYZE '+item.sql,item.args);
    for(let i=0;i<policy.POLICY.observations;i++){
      const [analyzed]=await q('EXPLAIN ANALYZE '+item.sql,item.args);
      assert.ok(Array.isArray(analyzed)&&analyzed.length===1,'ANALYZE row packaging');
      const tree=String(Object.values(analyzed[0])[0]);observations.push({tree,...metrics(tree)});
    }
    const timing=policy.summarize(observations.map(x=>x.rootMs));
    const [queryResult]=await q(item.sql,item.args);
    const result={...item,queryResult,timing,observations,tree:observations[2].tree,analyze:{rootMs:timing.median,maxRows:Math.max(...observations.map(x=>x.maxRows)),iterators:observations[0].iterators},
      allowedKeys:[...new Set([...beforeSchema.indexes.map(x=>x.name),...Object.keys(INDEXES)])],
      plan:rows.map(r=>({table:r.table,type:r.type,key:r.key,possibleKeys:r.possible_keys,rows:Number(r.rows),filtered:Number(r.filtered),extra:r.Extra}))};
    (phase==='before'?extra.plansBefore:extra.plansAfter).push(result);
    if(enforce){const baseline=extra.plansBefore.find(b=>policy.identity(b)===policy.identity(result));assert.ok(baseline,'missing before evidence');result.assessment=judge(result,baseline,{requireSamples:true});}
    return result;
  }

  async function capture(label, kind, work) {
    captures = []; activeLabel = label; activeKind = kind;
    try { const value = await work(); return { value, captures: [...captures] }; } finally { activeLabel = null; activeKind = null; }
  }
  async function inspectAdmin(type, scope, page, phase, enforce) {
    const label = [type, scope, 'page' + page].join('/');
    const r = await capture(label, 'admin-list', async () => {
      const response = await fetch(base + '/api/admin/orders?type=' + type + '&scope=' + scope + '&page=' + page + '&limit=10', { headers: { Cookie: cookies.admin } });
      assert.equal(response.status, 200, await response.clone().text()); return response.json();
    });
    const expected = sorted(model.filter(o => matches(o, type, scope)));
    assert.equal(safeCount(r.value.total), expected.length, label + ' exact COUNT');
    assert.deepEqual(r.value.data.map(o => o.id), expected.slice((page - 1) * 10, page * 10).map(o => o.id), label + ' IDs and ordering');
    assert.equal(r.captures.length, 2, 'capture actual route count and ID SQL');
    for (const item of r.captures) await profile(item, phase, enforce);
    return { label, total: expected.length, ids: r.value.data.map(o => o.id) };
  }
  async function analyzeTables() { await q('ANALYZE TABLE orders,order_items,points_redemption_orders,order_requests,points_transactions,points_lots,points_allocations'); }
  async function digestOrders() {
    const cols = extra.schemaAfter012.columns.filter(c => c.t === 'orders').map(c => { assert.match(c.n, /^[a-z_]+$/); return '`' + c.n + '`'; });
    const [[row]]=await q('SELECT COUNT(*) AS n,SUM(CAST(CRC32(JSON_ARRAY(' + cols.join(',') + ')) AS UNSIGNED)) AS digest FROM orders'); return {n:safeCount(row.n),digest:exactSum(row.digest)};
  }
  async function sizes() {
    const [rows] = await q("SELECT index_name,stat_value FROM mysql.innodb_index_stats WHERE database_name=? AND table_name='orders' AND stat_name='size' ORDER BY index_name", [DB]);
    const [[page]] = await q('SELECT @@innodb_page_size AS bytes');
    const [[table]]=await q('SELECT DATA_LENGTH AS dataBytes,INDEX_LENGTH AS indexBytes,DATA_FREE AS freeBytes FROM information_schema.tables WHERE table_schema=? AND table_name=?',[DB,'orders']);
    return {table:Object.fromEntries(Object.entries(table).map(([k,v])=>[k,safeCount(v)])),pageBytes:safeCount(page.bytes),indexes:rows.map(r=>({name:r.index_name,pages:safeCount(r.stat_value),bytes:safeCount(r.stat_value)*safeCount(page.bytes)}))};
  }
  async function maintenance() {
    const runs = [], c = await admin.getConnection();
    const [cashRows]=await q("SELECT id FROM orders WHERE payment_method='bank_transfer' ORDER BY id LIMIT 250"); const cashIds=cashRows.map(r=>r.id); assert.equal(cashIds.length,250);
    try {
      for (let trial = 0; trial < 5; trial++) {
        await c.beginTransaction(); const start = performance.now();
        const inserts = Array.from({ length: 250 }, () => [1, '合成維護測量', 100, 'bank_transfer', '已成立', '已付款', P.sqlUtc(now)]);
        const [r] = await c.query('INSERT INTO orders(user_id,receiver_name,total_amount,payment_method,order_status,payment_status,created_at) VALUES ' + inserts.map(() => '(?,?,?,?,?,?,?)').join(','), inserts.flat());
        const insertMs = performance.now() - start, updateStart = performance.now();
        const [updated]=await c.query("UPDATE orders SET order_status='已完成' WHERE id BETWEEN 1 AND 250");
        const updateMs = performance.now() - updateStart, paymentStart=performance.now();
        const [payment]=await c.query("UPDATE orders SET payment_method='cash_on_delivery' WHERE id IN ("+cashIds.map(()=>'?').join(',')+")",cashIds);
        const paymentMs=performance.now()-paymentStart; assert.equal(payment.affectedRows,250); await c.rollback(); runs.push({trial,insertRows:r.affectedRows,insertMs,updateRows:updated.affectedRows,updateMs,paymentRows:payment.affectedRows,paymentMs});
      }
    } finally { c.release(); }
    const median = field => policy.summarize(runs.map(r=>r[field])).median;
    return { runs, medianInsertMs: median('insertMs'), medianUpdateMs: median('updateMs'), medianPaymentMs:median('paymentMs'), ranges:Object.fromEntries(['insertMs','updateMs','paymentMs'].map(k=>[k,policy.summarize(runs.map(r=>r[k]))])), committed: false };
  }
  async function inspectMember(phase,enforce) {
      const first = model.find(o => o.payment_method === 'points' && o.user_id === 1);
      let before, ids = [], pages = 0;
      do {
        const c = await capture('member/redemptions/' + (before ?? 'first'), 'repository', () => R.history(profilePool, 1, before));
        for (const item of c.captures) await profile(item, phase, enforce);
        ids.push(...c.value.items.map(o => o.orderId)); before = c.value.nextCursor ?? undefined; pages++;
      } while (before);
      assert.deepEqual(ids, model.filter(o => o.user_id === 1 && o.payment_method === 'points').map(o => o.id).sort((a, b) => b - a));
      for (const [label, work, check] of [
        ['request/result', () => R.byRequest(profilePool, 1, key(first.id)), v => assert.equal(v.result.orderId, first.id)],
        ['request/missing', () => R.byRequest(profilePool, 1, 'missing-' + runId), v => assert.equal(v.status, 'not_found')],
        ['ledger/idempotency', () => P.findLedger(profilePool, P.ledgerKey('redeem', 1, key(first.id))), v => assert.equal(v.id, String(BIG + BigInt(first.id)))],
      ]) { const c = await capture(label, 'repository', work); check(c.value); for (const item of c.captures) await profile(item, phase, enforce); }
      const c = await capture('member/orders/my', 'member-list', async () => { const response = await fetch(base + '/api/orders/my', { headers: { Cookie: cookies.member } }); assert.equal(response.status, 200); return response.json(); });
      assert.equal(c.value.length, model.filter(o => o.user_id === 1).length);
      assert.ok(c.value.every(o => o.user_id === 1)); assert.ok(c.value.every((o, i) => !i || c.value[i - 1].created_at >= o.created_at));
      for (const item of c.captures) await profile(item, phase, enforce);
      extra.member ??= {}; extra.member[phase] = { historyRows: ids.length, pages, existingOrderRows: c.value.length, unpaginatedApiUnchanged: true };
  }
  try {
    await scenario(names[0], async () => {
      const userRows = Array.from({ length: users + 1 }, (_, i) => [i + 1, '合成會員' + (i + 1), 'index-' + runId + '-' + i + '@example.test', 'x'.repeat(60), i === users ? 'admin' : 'member']);
      await bulk('users', ['id', 'name', 'email', 'password', 'role'], userRows);
      await bulk('member_addresses', ['id', 'user_id', 'recipient_name', 'phone', 'county', 'district', 'address_detail', 'postal_code', 'address_data_version', 'created_at', 'updated_at'], Array.from({ length: users }, (_, i) => [addressId(i + 1), i + 1, '合成收件人', '0912345678', '臺北市', '中正區', '測試路123號', '100', version, P.sqlUtc(now), P.sqlUtc(now)]));
      await q("INSERT INTO products(id,name,price,stock,status) VALUES(1,'合成查詢商品',100,100000,'active')");
      await q("INSERT INTO points_redemption_items(product_id,points_cost,status,per_order_limit,shipping_mode,updated_by,updated_at) VALUES(1,60,'active',3,'free',?,?)", [users + 1, P.sqlUtc(now)]);
      const counts = Array(users + 1).fill(0), statusNames = ['待付款', '已成立', '已出貨', '已完成', '已取消'];
      for (let id = 1; id <= total; id++) {
        const u = 1 + Math.floor((id - 1) / 10) % users, method = id % 5 === 0 ? 'points' : id % 2 === 0 ? 'cash_on_delivery' : 'bank_transfer';
        let status = method === 'points' ? ['已成立', '已出貨', '已完成'][Math.floor(id / 5) % 3] : statusNames[Math.floor(id / 5) % 5];
        if (method === 'cash_on_delivery' && status === '待付款') status = '已成立';
        const created = new Date(now.getTime() - (3 + id % 180) * 86400000 - (id % 24) * 3600000), stamp = delta => P.sqlUtc(new Date(created.getTime() + delta));
        const paid = method === 'bank_transfer' && ['已成立', '已出貨', '已完成'].includes(status) || method === 'cash_on_delivery' && status === '已完成';
        model.push({ id, user_id: u, payment_method: method, order_status: status, payment_status: paid ? '已付款' : '未付款', created_at: P.sqlUtc(created), paid_at: paid ? stamp(60000) : null, shipped_at: ['已出貨', '已完成'].includes(status) ? stamp(1800000) : null, completed_at: status === '已完成' ? stamp(7200000) : null, cancelled_at: status === '已取消' ? stamp(60000) : null });
        if (method === 'points') counts[u]++;
      }
      await bulk('orders', ['id', 'user_id', 'receiver_name', 'receiver_phone', 'receiver_email', 'receiver_address', 'total_amount', 'payment_method', 'order_status', 'payment_status', 'created_at', 'paid_at', 'shipped_at', 'completed_at', 'customer_received_at', 'cancelled_at', 'cancel_reason', 'receiver_county', 'receiver_district', 'receiver_postal_code', 'receiver_address_detail', 'receiver_address_data_version'], model.map(o => [o.id, o.user_id, '合成收件人', '0912345678', 'index-' + runId + '-' + (o.user_id - 1) + '@example.test', '100 臺北市中正區測試路123號', o.payment_method === 'points' ? 0 : 100, o.payment_method, o.order_status, o.payment_status, o.created_at, o.paid_at, o.shipped_at, o.completed_at, o.completed_at, o.cancelled_at, o.cancelled_at ? '合成已取消紀錄' : null, '臺北市', '中正區', '100', '測試路123號', version]));
      await bulk('order_items', ['order_id', 'product_id', 'quantity', 'price'], model.map(o => [o.id, 1, 1, o.payment_method === 'points' ? 0 : 100]));
      const dispatched = model.filter(o => o.shipped_at);
      await bulk('shipments', ['order_id', 'carrier_name', 'tracking_number', 'logistics_status', 'shipped_at', 'delivered_at', 'status_updated_at', 'source'], dispatched.map(o => [o.id, '合成物流', 'SYNTHETIC-' + o.id, o.completed_at ? '已送達' : '運送中', o.shipped_at, o.completed_at, o.completed_at ?? o.shipped_at, 'manual']));
      const effective = new Date(now.getTime() - 185 * 86400000), expiry = expiresAt(effective);
      await bulk('points_lots', ['id', 'user_id', 'source_type', 'source_ref', 'points', 'matures_at', 'effective_at', 'expires_at', 'created_at'], Array.from({ length: users }, (_, i) => [lotId(i + 1), i + 1, 'admin_grant', 'idx-' + runId + '-' + (i + 1), counts[i + 1] * 60 + 60, P.sqlUtc(effective), P.sqlUtc(effective), P.sqlUtc(expiry), P.sqlUtc(effective)]));
      const init = [];
      for (let u = 1; u <= users; u++) for (const [n, type, pd, ad] of [[0, 'earn', counts[u] * 60 + 60, 0], [1, 'activate', -(counts[u] * 60 + 60), counts[u] * 60 + 60]]) init.push([String(BIG + 50000n + BigInt(u * 2 + n)), u, type, pd, ad, lotId(u), hash('init-' + runId + '-' + u + '-' + n), hash('init-payload-' + u + n), P.sqlUtc(effective)]);
      await bulk('points_transactions', ['id', 'user_id', 'type', 'pending_delta', 'available_delta', 'lot_id', 'idem_key', 'request_hash', 'created_at'], init);
      const points = model.filter(o => o.payment_method === 'points');
      await bulk('points_transactions', ['id', 'user_id', 'type', 'available_delta', 'order_id', 'idem_key', 'request_hash', 'created_at'], points.map(o => [String(BIG + BigInt(o.id)), o.user_id, 'redeem', -60, o.id, P.ledgerKey('redeem', o.user_id, key(o.id)), P.sha256(JSON.stringify(['redeem', o.user_id, 60, o.id])), o.created_at]));
      await bulk('points_allocations', ['txn_id', 'lot_id', 'points', 'created_at'], points.map(o => [String(BIG + BigInt(o.id)), lotId(o.user_id), 60, o.created_at]));
      await bulk('points_accounts', ['user_id', 'available_points', 'updated_at'], Array.from({ length: users }, (_, i) => [i + 1, 60, P.sqlUtc(now)]));
      await bulk('points_redemption_orders', ['order_id', 'user_id', 'product_id', 'quantity', 'points_each', 'points_spent', 'shipping_mode', 'shipping_fee', 'shipping_payment_status', 'debit_txn_id', 'product_name_snapshot', 'created_at'], points.map(o => [o.id, o.user_id, 1, 1, 60, 60, 'free', 0, 'not_required', String(BIG + BigInt(o.id)), '合成查詢商品', o.created_at]));
      await bulk('order_requests', ['scope', 'request_key', 'payload_hash', 'result_json', 'created_at'], points.map(o => ['points:' + o.user_id, key(o.id), P.sha256(JSON.stringify(['points-order-v1', o.user_id, 1, 1, addressId(o.user_id)])), JSON.stringify({ orderId: o.id, type: 'points_redemption', pointsSpent: 60, debitTxnId: String(BIG + BigInt(o.id)), shippingFee: 0, shippingPaymentStatus: 'not_required' }), o.created_at]));
      await q('UPDATE products SET stock=stock-? WHERE id=1', [model.filter(o => o.order_status !== '已取消').length]);
      for (const u of [1, 40, 80]) assert.equal((await P.readSnapshot(app, c => P.reconcileMember(c, u, { now }))).ok, true, 'fixture accounting');
      extra.distribution = { users, orders: total, points: points.length, methods: Object.fromEntries(['points', 'bank_transfer', 'cash_on_delivery'].map(m => [m, model.filter(o => o.payment_method === m).length])), groups: (await q('SELECT payment_method,order_status,COUNT(*) AS n,MIN(created_at) AS firstDate,MAX(created_at) AS lastDate FROM orders GROUP BY payment_method,order_status ORDER BY 1,2'))[0] };

      const dbFile = require.resolve('../db'), shim = { promise: () => profilePool, query(sql, args, cb) { app.query(sql, args).then(([r]) => cb(null, r), cb); } };
      require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: shim };
      const jwt = require('jsonwebtoken'), secret = crypto.randomBytes(32).toString('hex');
      const auth = require('../middleware/verifyToken').createVerifyToken({ database: shim, enabled: () => true, secret: () => secret });
      require.cache[require.resolve('../middleware/verifyToken')].exports = auth;
      const api = require('express')(); api.use(require('cookie-parser')()); api.use('/api/admin/orders', require('../routes/adminOrders')); api.use('/api/orders', require('../routes/order'));
      server = api.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); base = 'http://127.0.0.1:' + server.address().port;
      cookies = { admin: 'token=' + jwt.sign({ id: users + 1, auth_version: 0 }, secret), member: 'token=' + jwt.sign({ id: 1, auth_version: 0 }, secret) };
      await analyzeTables(); beforeSchema = await schema.readAccountSchema(q, { db: DB }); beforeDigest = await digestOrders(); beforeIndexes = (await q('SHOW INDEX FROM orders'))[0];
      extra.indexesBefore = beforeIndexes; extra.storageBefore = await sizes(); extra.measurements.before = await maintenance(); assert.deepEqual(await digestOrders(), beforeDigest);
      extra.apiBefore = [];
      for (const type of TYPES) for (const scope of SCOPES) for(const page of [1,51,1101]) extra.apiBefore.push(await inspectAdmin(type,scope,page,'before',false));
      await inspectMember('before',false);
      extra.fixtureAnchor=now.toISOString(); extra.fixtureModelSha256=hash(JSON.stringify(model));
      assert.ok(extra.plansBefore.some(p => p.label === 'points_redemption/all/page1' && p.kind === 'admin-list' && p.plan.some(r => r.type === 'ALL')), 'reproduce 33319 missing-index issue');
    });
    await scenario(names[1], async () => {
      const source = fs.readFileSync(path.join(__dirname, '../migrations/013_points_redemption_indexes.proposed.sql'), 'utf8'), statements = schema.splitSQL(source); assert.equal(statements.length, 1);
      for (const name of Object.keys(INDEXES)) assert.ok(!beforeIndexes.some(r => r.Key_name === name), 'index name collision');
      await q(statements[0]); extra.migration013 = { statements: 1, sha256: hash(source), appliedOnlyInSynthetic: true };
      await analyzeTables(); const after = await schema.readAccountSchema(q, { db: DB });
      for (const field of ['columns', 'foreignKeys', 'checks', 'tables', 'line']) assert.deepEqual(after[field], beforeSchema[field], field + ' unchanged');
      assert.deepEqual(after.indexes.filter(r => !(r.t === 'orders' && Object.hasOwn(INDEXES, r.name))), beforeSchema.indexes);
      assert.deepEqual(await digestOrders(), beforeDigest, 'all orders columns unchanged');
      extra.indexesAfter = (await q('SHOW INDEX FROM orders'))[0]; extra.showCreateOrders = (await q('SHOW CREATE TABLE orders'))[0][0]['Create Table'];
      for (const [name, columns] of Object.entries(INDEXES)) assert.deepEqual(extra.indexesAfter.filter(r => r.Key_name === name).sort((a, b) => a.Seq_in_index - b.Seq_in_index).map(r => r.Column_name), columns);
      assertTriggerCount(await q('SELECT COUNT(*) AS n FROM information_schema.triggers WHERE trigger_schema=DATABASE()'));
      extra.storageAfter = await sizes();
    });
    await scenario(names[2], async () => {
      extra.apiAfter = [];
      for (const type of TYPES) for (const scope of SCOPES) for (const page of [1, 51, 1101]) extra.apiAfter.push(await inspectAdmin(type, scope, page, 'after', true));
    });
    await scenario(names[3], async () => {
      await inspectMember('after',true);
    });
    await scenario(names[4], async () => {
      extra.measurements.after = await maintenance(); assert.deepEqual(await digestOrders(), beforeDigest);
      extra.writeCostComparison=['insertMs','updateMs','paymentMs'].map(k=>{const b=extra.measurements.before.ranges[k],a=extra.measurements.after.ranges[k];assert.ok(a.median<1000,'write diagnostic ceiling');assert.ok(!(a.median>b.median*10&&a.median>b.median+50),'material write cost regression');return{operation:k,before:b,after:a,ratio:a.median/b.median,warning:a.median>b.median*3?'relative overhead over 3x; review absolute cost':null};});
      const added = extra.storageAfter.indexes.filter(i => Object.hasOwn(INDEXES, i.name));
      assert.equal(added.length, 3); const bytes = added.reduce((n, i) => n + i.bytes, 0);
      extra.storageAssessment = { addedIndexes: added, addedBytes: bytes, bytesPerOrder: bytes / total, diagnosticBudgetBytesPerOrder: 1024, writeBenchmarkRows: 250, writeBenchmarkTrials: 5 };
      assert.ok(bytes / total < 1024, 'new synthetic index footprint exceeds diagnostic budget');
      assert.ok(extra.measurements.after.medianInsertMs < 1000 && extra.measurements.after.medianUpdateMs < 1000 && extra.measurements.after.medianPaymentMs < 1000, '250-row synthetic maintenance exceeds 1s diagnostic ceiling');
    });
    await scenario(names[5], async () => {
      assert.deepEqual(extra.apiAfter,extra.apiBefore,'identical COUNT, IDs and paging before/after');
      extra.assessments=policy.complete(extra.plansBefore,extra.plansAfter);
      extra.comparison=extra.plansAfter.map(p=>{const before=extra.plansBefore.find(b=>b.label===p.label&&b.sql===p.sql&&JSON.stringify(b.args)===JSON.stringify(p.args)); assert.ok(before,'matching baseline SQL'); assert.deepEqual(p.queryResult,before.queryResult,'unchanged query rows');return {label:p.label,kind:p.kind,beforeTiming:before.timing,afterTiming:p.timing,before:before.analyze,after:p.analyze,beforeKeys:before.plan.map(r=>r.key),afterKeys:p.plan.map(r=>r.key),timeRatio:p.analyze.rootMs/before.analyze.rootMs};});
      const point=extra.comparison.find(p=>p.label==='points_redemption/all/page1'&&p.kind==='admin-list');assert.ok(point.after.maxRows<point.before.maxRows/10,'points actual row reduction must exceed 10x');
      extra.offset = extra.plansAfter.filter(p => p.kind === 'admin-list' && /\/all\/page(?:1|1101)$/.test(p.label)).map(p => ({ label: p.label, ...p.analyze, keys: p.plan.map(r => r.key) }));
      extra.finalAssessment = { largeBaseTableAllScans: extra.plansAfter.flatMap(p => p.plan.filter(r => r.type === 'ALL' && r.rows > 200).map(r => ({ label: p.label, ...r }))), adminFilesorts: extra.plansAfter.filter(p => p.kind === 'admin-list' && p.plan.some(r => /filesort/i.test(r.extra || ''))).map(p => p.label), countScansDocumented: true, forceIndexUsed: false, apiContractChanged: false, previousTransactionScenariosRun: false };
    });
  } finally { if (server) await new Promise(r => server.close(r)); }
}
module.exports = { execute, names, INDEXES, TYPES, SCOPES, metrics, judge, matches, sorted, assertTriggerCount, safeCount, exactSum };
