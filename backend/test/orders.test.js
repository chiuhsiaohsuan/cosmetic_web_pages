const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = 'local-test-secret-only';
process.env.COSMETIC_ENV_FILE = require('node:path').join(__dirname,'../.env.example');
process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_NAME = 'cosmetic_e2e_mock_orders';
process.env.MAIL_DISABLED = 'true';
// No environment database is accessed: substitute the pool before loading the app.
let state, commits, rollbacks, releases, failItem, failOutbox, failCommit;
let writeQueries = [];
let transactionTail = Promise.resolve();
function reset() {
  state = {
    order: {
      id: 1,
      user_id: 1,
      order_status: '待付款',
      payment_status: '未付款',
      total_amount: 100,
    },
    stock: 5,
    shipments: [],
    requests: [],
    items: [{ product_id: 1, quantity: 2, price: 50 }],
    cart: [{ product_id: 1, quantity: 2 }],
    outboxes: [],
    binding: null,
    notifications: [],
  };
  commits = rollbacks = releases = 0;
  writeQueries = [];
  failItem = false;
  failOutbox = false;
  failCommit = false;
}
async function query(sql, args = []) {
  if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)) {
    writeQueries.push({ sql, args });
  }
  if (sql.startsWith('INSERT INTO payments')) { (state.payments ||= []).push({order_id:args[0],amount:args[3]}); return [{insertId:77}]; }
  if (sql.includes("SET payment_status='\u5f85\u78ba\u8a8d'")) { state.order.payment_status='\u5f85\u78ba\u8a8d';return [{affectedRows:1}]; }

  if (sql.includes("TABLE_NAME IN ('orders','shipments')")) return [[
    { TABLE_NAME:'orders', COLUMN_NAME:'shipped_at', COLUMN_TYPE:'datetime(3)', IS_NULLABLE:'YES', COLUMN_DEFAULT:null },
    { TABLE_NAME:'shipments', COLUMN_NAME:'source', COLUMN_TYPE:'varchar(32)', IS_NULLABLE:'YES', COLUMN_DEFAULT:null, CHARACTER_SET_NAME:'ascii', COLLATION_NAME:'ascii_bin' },
    { TABLE_NAME:'shipments', COLUMN_NAME:'status_updated_at', COLUMN_TYPE:'datetime(3)', IS_NULLABLE:'YES', COLUMN_DEFAULT:null },
    ...[['orders','shipped_at_basis'],['shipments','shipped_at_basis'],['shipments','delivered_at_basis'],['shipments','status_updated_at_basis']].map(([TABLE_NAME,COLUMN_NAME])=>({TABLE_NAME,COLUMN_NAME,COLUMN_TYPE:"enum('UTC')",IS_NULLABLE:'YES',COLUMN_DEFAULT:null}))
  ]];
  // Simulate a UTC+08 server: the same instant must remain UTC in DATETIME.
  if (sql.includes('AS shipment_event_at')) return [[{ shipment_event_at:sql.includes('UTC_TIMESTAMP(3)')?'2026-11-07 00:00:00.123000':'2026-11-07 08:00:00.123000' }]];
  if (/^(INSERT INTO|UPDATE) shipments/.test(sql)) {
    assert.doesNotMatch(sql,/CURRENT_TIMESTAMP\(|\bNOW\(/,'H2 writes must not use the session-local clock');
  }

  if (sql.startsWith('SELECT r.*,CAST')) return [[state.redemption].filter(Boolean)];
  if(sql.startsWith('INSERT INTO member_notifications')){
    if(state.failNotifications)throw Error('synthetic notification failure');
    if(state.notifications.some(n=>n.user===args[0]&&n.key===args[1]))throw Object.assign(Error('duplicate'),{code:'ER_DUP_ENTRY'});
    state.notifications.push({user:args[0],key:args[1],kind:args[2],reference_id:args[4]});return [{}];
  }
  if(sql.startsWith('SELECT kind,reference_id FROM member_notifications'))return [state.notifications.filter(n=>n.user===args[0]&&n.key===args[1])];
  if(sql==='SELECT id FROM orders WHERE user_id=? ORDER BY created_at DESC')return [Number(args[0])===Number(state.order.user_id)?[{id:state.order.id}]:[]];
  if(sql==='SELECT DATABASE() AS database_name,@@server_uuid AS server_uuid')return [[state.identity||{database_name:'cosmetic_test_line_worker_20261021_7e8c41d2',server_uuid:'123e4567-e89b-42d3-a456-426614174000'}]];
  if (sql.startsWith('SELECT * FROM orders')) return [[state.order]];
  if (sql.startsWith('SELECT o.*'))
    return [[...(!args[1] || args[1] === state.order.user_id ? [state.order] : [])]];
  if (sql.startsWith('SELECT oi.')) return [state.items];
  if (sql.startsWith('SELECT id,payer_name')) return [[]];
  if (sql.startsWith('SELECT * FROM shipments')||sql.startsWith('SELECT *,DATE_FORMAT(shipped_at')) return [state.shipments];
  if (sql.startsWith('SELECT product_id,quantity FROM order_items')) return [state.items];
  if (sql.startsWith('SELECT id FROM users')) return [[{ id: 1 }]];
  if (sql.startsWith('SELECT id,status,is_deleted FROM users')) return [[{id:1,status:'active',is_deleted:0}]];
  if (sql.startsWith('SELECT * FROM line_bindings')) return [[state.binding].filter(Boolean)];
  if (sql.startsWith('SELECT line_user_id,notifications_enabled')) return [[state.binding].filter(Boolean)];
  if (sql.startsWith('SELECT id FROM notification_outbox WHERE event_key IN')) return [state.outboxes.filter(o => args.includes(o.event_key)).slice(0, 1)];
  if (sql.startsWith('INSERT INTO notification_outbox')) {
    if (failOutbox) throw new Error('synthetic outbox write failure');
    if (state.outboxes.some(o => o.event_key === args[0])) return [{ affectedRows: 0 }];
    state.outboxes.push({ id: state.outboxes.length + 1, event_key: args[0], order_id: args[1], user_id: args[2],
      recipient_id: args[3], binding_version: args[4], payload: args[5], sender_mode: args[6], status: args[7], retry_key: args[8], last_result: args[9] });
    return [{insertId:state.outboxes.length}];
  }
  if (sql.startsWith('SELECT product_id, quantity FROM cart_item')) return [state.cart];
  if (sql.startsWith('SELECT * FROM products'))
    return [[state.product || { id: 1, status: 'active', stock: state.stock, price: 50 }]];
  if (sql.startsWith('INSERT INTO order_requests')) {
    if (!state.requests.length) state.requests.push({ payload_hash: args[2] });
    return [{}];
  }
  if (sql.startsWith('SELECT * FROM order_requests')) return [state.requests];
  if (sql.startsWith('UPDATE order_requests')) {
    state.requests[0].result_json = args[0];
    return [{}];
  }
  if (sql.startsWith('INSERT INTO orders')) {
    state.createdTotal=args[5];
    state.order.id = 2;
    if(sql.includes('receiver_county'))Object.assign(state.order,{receiver_address:args[4],snapshot:args.slice(8)});
    return [{ insertId: 2 }];
  }
  if (sql.startsWith('INSERT INTO order_items')) {
    if (failItem) throw new Error('injected item failure');
    (state.chargedLines ||= []).push(args);
    return [{}];
  }
  if (sql.startsWith('UPDATE products SET stock=stock-')) {
    state.stock -= args[0];
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('UPDATE products SET stock=stock+')) {
    state.stock += args[0];
    return [{}];
  }
  if (sql.startsWith('DELETE FROM cart_item WHERE user_id')) {
    state.cart = [];
    return [{}];
  }
  if (sql.includes("SET order_status='已取消'")) {
    state.order.order_status = '已取消';
    return [{}];
  }
  if (sql.includes("SET order_status='已完成'")) {
    state.order.order_status = '已完成';
    state.order.customer_received_at = 'now';
    return [{}];
  }
  if (sql.includes("SET payment_status='已付款'")) {
    state.order.payment_status = '已付款';
    if (sql.includes("order_status='已成立'")) state.order.order_status = '已成立';
    state.order.paid_at = 'now';
    return [{}];
  }
  if (sql.startsWith('UPDATE payments')) return [{}];
  if (sql.startsWith('INSERT INTO shipments')) {
    state.shipments = [
      { id: 1, order_id: args[0], carrier_name: args[1], carrier_code: args[2], tracking_number: args[3], tracking_url: args[4], logistics_status: args[5],status_updated_at:'2026-11-07 00:00:00.123',status_updated_at_basis:'UTC' },
    ];
    return [{}];
  }
  if (sql.startsWith('UPDATE shipments SET carrier_name')) {
    Object.assign(state.shipments[0], { carrier_name: args[0], carrier_code: args[1], tracking_number: args[2], tracking_url: args[3], logistics_status: args[4],status_updated_at:'2026-11-07 00:00:00.123',status_updated_at_basis:'UTC' });
    if(args[5]==='已送達'&&!state.shipments[0].delivered_at)Object.assign(state.shipments[0],{delivered_at:'2026-11-07 01:00:00.123',delivered_at_basis:'UTC'});
    assert.equal(args.length,8);assert.equal(args[5],args[6]);assert.equal(args[7],state.shipments[0].id);
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('UPDATE shipments SET logistics_status')) {
    Object.assign(state.shipments[0], { logistics_status: '運送中', shipped_at: args[0], status_updated_at: args[1],shipped_at_basis:'UTC',status_updated_at_basis:'UTC' });
    return [{}];
  }
  if (sql.includes("SET order_status='已出貨'")) {
    state.order.order_status = '已出貨';
    if(state.order.shipped_at==null)state.order.shipped_at_basis='UTC';
    state.order.shipped_at ??= args[0];
    return [{}];
  }
  if (sql.startsWith('SELECT p.stock')) return [[]];
  if (sql.startsWith('DELETE FROM cart_item WHERE id')) return [{ affectedRows: 0 }];
  // 優惠券 (063): these orders used no coupon, so cancelling releases nothing.
  if (sql.includes('FROM coupon_redemptions WHERE order_id=?')) return [[]];
  if (sql.includes('FROM order_gifts WHERE order_id=?')) return [[]];
  throw new Error('Unexpected SQL: ' + sql);
}
function connection() {
  let snapshot, unlock;
  return {
  query,
  beginTransaction: async () => {
    const previous = transactionTail;
    transactionTail = new Promise(resolve => { unlock = resolve; });
    await previous;
    snapshot = structuredClone(state);
  },
  commit: async () => {
    if (failCommit) throw new Error('injected commit failure');
    commits++;
  },
  rollback: async () => {
    state = snapshot;
    rollbacks++;
  },
  release: () => {
    releases++;
    unlock?.();
  },
  };
}
const fakePool = {
  query,
  promise: () => ({ query, getConnection: async () => connection() }),
  // Callback connection used by the login route to bind the session to the database identity.
  getConnection: cb => cb(null, {
    query: (sql, args, done) => sql === 'SELECT DATABASE() AS identity_db, @@server_uuid AS identity_server_uuid'
      ? done(null, [{ identity_db: 'cosmetic_v2', identity_server_uuid: '11111111-2222-4333-8444-555555555555' }])
      : fakePool.query(sql, args, done),
    release: () => {},
  }),
  end: () => {},
};
fakePool.query = (sql, args, cb) => {
  if(typeof args==='function'){cb=args;args=[];}
  if(typeof cb==='function' && ['SELECT * FROM users WHERE email=?','SELECT * FROM users WHERE email_canonical=?'].includes(sql)) return cb(null,[{id:1,email:args[0],name:'Local',role:'member',status:'active',is_deleted:0,auth_version:state.userAuthVersion||0,password:require('bcrypt').hashSync('local-password-only',4)}]);
  if (typeof cb === 'function')
    return cb(null, [
      { status: 'active', is_deleted: 0, role: [9, 10].includes(args[0]) ? 'admin' : 'member', auth_version:state.userAuthVersion||0 },
    ]);
  return query(sql, args);
};
require.cache[require.resolve('../db')] = {
  id: require.resolve('../db'),
  filename: require.resolve('../db'),
  loaded: true,
  exports: fakePool,
};
const s = require('../services/orders');
test('D2-D mapped cohort is rejected by v1 member/admin create and legacy cancellation before stock mutation',async()=>{
  reset();state.product={id:1,status:'active',price:50,stock:5,family_id:'9007199254743001',sku_version:'1'};
  const body={receiver_name:'Synthetic',receiver_phone:'0900000000',receiver_address:'Synthetic road',receiver_email:'demo@example.invalid',payment_method:'bank_transfer',items:[{product_id:1,quantity:1}]};
  await assert.rejects(s.create(body,1,false,'d2d-legacy-key-0001'),{code:'SKU_LEGACY_WRITER_BLOCKED'});
  await assert.rejects(s.create(body,1,true,'d2d-legacy-key-0002',9),{code:'SKU_LEGACY_WRITER_BLOCKED'});
  await assert.rejects(s.status(1,{order_status:'已取消',cancel_reason:'Synthetic'},1),{code:'SKU_LEGACY_WRITER_BLOCKED'});assert.equal(state.stock,5);assert.equal(state.order.order_status,'待付款');
});
let server, base;
before(async () => {
  reset();
  server = require('../server').listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => new Promise((resolve) => server.close(resolve)));
const token = (id) => jwt.sign({ id, role: [9, 10].includes(id) ? 'admin' : 'member' }, process.env.JWT_SECRET);
const csrf = 'a'.repeat(64);
async function request(path, method = 'GET', id, body) {
  return fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf,
      Cookie: `csrf=${csrf}${id ? '; token=' + token(id) : ''}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
test('anonymous cannot create, list, read or inspect shipments', async () => {
  for (const [p, m] of [
    ['/api/orders', 'POST'],
    ['/api/orders/my', 'GET'],
    ['/api/orders/1', 'GET'],
    ['/api/orders/1/shipments', 'GET'],
    ['/api/member/notifications', 'GET'],
    ['/api/member/notifications/1/read', 'POST'],
  ])
    assert.equal((await request(p, m)).status, 401);
});
test('notification HTTP writes retain production CSRF and disabled feature never queries notification tables',async()=>{
 const old=process.env.IN_APP_NOTIFICATIONS_ENABLED;process.env.IN_APP_NOTIFICATIONS_ENABLED='false';
 try{
  assert.equal((await request('/api/member/notifications','GET',1)).status,503);
  const res=await fetch(base+'/api/member/notifications/1/read',{method:'POST',headers:{'Content-Type':'application/json',Cookie:'token='+token(1)},body:'{}'});
  assert.equal(res.status,403);
 }finally{if(old===undefined)delete process.env.IN_APP_NOTIFICATIONS_ENABLED;else process.env.IN_APP_NOTIFICATIONS_ENABLED=old;}
});
test('in-app notification is committed with actual order cancellation and rolls back on insert failure',async()=>{
 const old=process.env.IN_APP_NOTIFICATIONS_ENABLED;process.env.IN_APP_NOTIFICATIONS_ENABLED='true';
 try{
  reset();await s.status(1,{order_status:'已取消',cancel_reason:'Synthetic'},1);
  assert.equal(state.order.order_status,'已取消');assert.equal(state.notifications.length,1);assert.equal(state.notifications[0].kind,'order_cancelled');
  await s.status(1,{order_status:'已取消',cancel_reason:'Synthetic'},1);assert.equal(state.notifications.length,1);
  reset();state.failNotifications=true;await assert.rejects(s.status(1,{order_status:'已取消',cancel_reason:'Synthetic'},1));
  assert.equal(state.order.order_status,'待付款');assert.equal(state.stock,5);assert.equal(state.notifications.length,0);assert.equal(rollbacks,1);
 }finally{if(old===undefined)delete process.env.IN_APP_NOTIFICATIONS_ENABLED;else process.env.IN_APP_NOTIFICATIONS_ENABLED=old;}
});
test('member category queries are authenticated, owner-scoped and classify real payment/order fields',async()=>{
 reset();
 for(const [status,method,payment,category] of [
  ['待付款','bank_transfer','未付款','awaiting_payment'],
  ['待付款','bank_transfer','待確認','awaiting_payment'],
  ['已成立','bank_transfer','已付款','awaiting_shipment'],
  ['已成立','cash_on_delivery','未付款','awaiting_shipment'],
  ['已出貨','cash_on_delivery','未付款','shipped'],
  ['已完成','cash_on_delivery','未付款','completed'],
  ['已取消','bank_transfer','已付款','cancelled'],
 ]){
  Object.assign(state.order,{order_status:status,payment_method:method,payment_status:payment});
  const own=await request('/api/orders/my?category='+category,'GET',1);
  assert.equal(own.status,200);const body=await own.json();assert.equal(body.length,1);assert.equal(body[0].member_category,category);
  assert.deepEqual(await (await request('/api/orders/my?category='+category+'&user_id=1','GET',2)).json(),[]);
 }
 assert.deepEqual(await (await request('/api/orders/my?category=after_sales','GET',1)).json(),[]);
 assert.equal((await request('/api/orders/my?category=not-real','GET',1)).status,400);
 assert.equal((await request('/api/orders/my?category=all&category=cancelled','GET',1)).status,400);
 state.order.order_status='unknown';
 assert.equal((await (await request('/api/orders/my?category=all','GET',1)).json())[0].member_category,'other');
 assert.deepEqual(await (await request('/api/orders/my?category=cancelled','GET',1)).json(),[]);
});
test('member cannot use admin routes', async () => {
  assert.equal((await request('/api/admin/orders', 'GET', 1)).status, 403);
  assert.equal((await request('/api/admin/orders/1/dispatch', 'POST', 1, {})).status, 403);
});
test('production login/logout keep Secure, HttpOnly and SameSite=None cookies',async()=>{
  const previous=process.env.NODE_ENV;process.env.NODE_ENV='production';
  try {
    const login=await request('/api/login','POST',undefined,{email:'local@example.test',password:'local-password-only'});
    assert.equal(login.status,200);const cookie=login.headers.get('set-cookie');
    assert.match(cookie,/HttpOnly/i);assert.match(cookie,/Secure/i);assert.match(cookie,/SameSite=None/i);
    const logout=await request('/api/logout','POST',undefined,{});
    assert.match(logout.headers.get('set-cookie'),/Secure/i);assert.match(logout.headers.get('set-cookie'),/SameSite=None/i);
  } finally {process.env.NODE_ENV=previous;}
});
test('expired JWT is rejected by the real verification middleware',async()=>{
  const expired=jwt.sign({id:1},process.env.JWT_SECRET,{expiresIn:-1});
  const r=await fetch(base+'/api/orders/my',{headers:{Cookie:'token='+expired}});
  assert.equal(r.status,401);
});
test('JWT admin claim cannot override the current database role', async () => {
  const forgedRole = jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET);
  assert.equal(
    (await fetch(base + '/api/admin/orders', { headers: { Cookie: 'token=' + forgedRole } }))
      .status,
    403,
  );
});
test('member creation uses authenticated identity, ignoring submitted user_id', async () => {
  reset();
  let owner;
  const original = s.create;
  s.create = async (b, id) => {
    owner = id;
    return { order_id: 123 };
  };
  try {
    const r = await request('/api/orders', 'POST', 1, { user_id: 2 });
    assert.equal(r.status, 200);
    assert.equal(owner, 1);
  } finally {
    s.create = original;
  }
});
test('versioned login signs auth_version and the original API middleware rejects the token after identity changes',async()=>{
  reset();const previous=process.env.MEMBER_SECURITY_ENABLED;process.env.MEMBER_SECURITY_ENABLED='true';
  try{
    const login=await request('/api/login','POST',undefined,{email:'MEMBER@EXAMPLE.TEST',password:'local-password-only'});assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').match(/token=([^;]+)/)[1],claims=jwt.verify(cookie,process.env.JWT_SECRET);assert.equal(claims.auth_version,0);assert.equal(claims.email,'member@example.test');
    state.userAuthVersion=1;const r=await fetch(base+'/api/orders/my',{headers:{Cookie:'token='+cookie}});assert.equal(r.status,401);
  }finally{if(previous===undefined)delete process.env.MEMBER_SECURITY_ENABLED;else process.env.MEMBER_SECURITY_ENABLED=previous;reset();}
});
test('both payment submission URLs require login; confirm requires admin', async () => {
  for (const url of ['/api/payments', '/api/admin/payments'])
    assert.equal((await request(url, 'POST', undefined, {})).status, 401);
  assert.equal((await request('/api/payments/1/confirm', 'PUT', 1, {})).status, 403);
});
test('member B cannot read or mutate member A order, shipment, cart', async () => {
  reset();
  for (const [p, m, b] of [
    ['/api/orders/1', 'GET'],
    ['/api/orders/1/shipments', 'GET'],
    ['/api/orders/1/status', 'PUT', { order_status: '已取消', cancel_reason: 'test' }],
    ['/api/cart/1', 'GET'],
    ['/api/cart/update/1', 'PUT', { quantity: 1 }],
    ['/api/cart/1', 'DELETE'],
  ])
    assert.equal((await request(p, m, 2, b)).status, 404, p);
});
test('CSRF rejects cookie-only writes; token endpoint is not cached', async () => {
  const r = await fetch(base + '/api/orders', {
    method: 'POST',
    headers: { Cookie: 'token=' + token(1) },
  });
  assert.equal(r.status, 403);
  const t = await fetch(base + '/api/csrf-token');
  assert.equal(t.headers.get('cache-control'), 'no-store');
  assert.match((await t.json()).token, /^[a-f0-9]{64}$/);
});
test('invalid statuses and unreasonable transitions reject with rollback/release', async () => {
  for (const b of [
    { order_status: 'anything' },
    { order_status: '已出貨' },
    { order_status: '已完成' },
    { payment_status: 'anything' },
  ]) {
    reset();
    await assert.rejects(s.status(1, b, undefined, true));
    assert.equal(rollbacks, 1);
    assert.equal(releases, 1);
  }
});
test('cancel twice restores stock once', async () => {
  reset();
  await s.status(1, { order_status: '已取消', cancel_reason: 'test' }, 1);
  await s.status(1, { order_status: '已取消', cancel_reason: 'test' }, 1);
  assert.equal(state.stock, 7);
  assert.equal(commits, 2);
  assert.equal(releases, 2);
});
const body = {
  receiver_name: 'Test',
  receiver_phone: '123',
  receiver_email: 'test@example.com',
  receiver_address: 'Local',
  items: [{ product_id: 1, quantity: 2 }],
};
const key = '12345678-1234-1234-1234-123456789012';
test('member checkout uses locked member price and ignores forged client prices', async()=>{
  reset();state.product={id:1,status:'active',stock:5,price:100,member_price:80};
  const result=await s.create({...body,price:1,total_amount:1,member_price:1},1,false,key);
  assert.equal(result.total_amount,160);assert.equal(state.createdTotal,'160.00');assert.equal(state.chargedLines[0][3],'80.00');assert.equal(state.stock,3);
});
test('manual guest and member orders receive canonical general and member prices respectively',async()=>{
  for(const [userId,expected] of [[null,200],[1,160]]){
    reset();state.product={id:1,status:'active',stock:5,price:100,member_price:80};
    const result=await s.create({...body,items:[{product_id:1,quantity:2,price:1}]},userId,true,key,9);
    assert.equal(result.total_amount,expected);assert.equal(state.chargedLines[0][3],expected===200?'100.00':'80.00');
  }
});
test('invalid stored member price aborts checkout without order or stock writes',async()=>{
  reset();state.product={id:1,status:'active',stock:5,price:100,member_price:120};
  await assert.rejects(s.create(body,1,false,key));assert.equal(state.stock,5);assert.equal(state.createdTotal,undefined);assert.equal(commits,0);
});
test('structured address is validated and snapshotted inside the original bank/COD order transaction',async()=>{
  const previous=process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED;process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED='true';
  try{for(const payment_method of ['bank_transfer','cash_on_delivery']){
    reset();const b={...body,receiver_name:'合成會員',receiver_phone:'0912345678',receiver_address:'untrusted text',county:'臺北市',district:'中正區',postalCode:'100',addressDetail:'合成路一號',dataVersion:require('../services/member-validation').DATA_VERSION,payment_method};
    const first=await s.create(b,1,false,key),repeat=await s.create(b,1,false,key);
    assert.deepEqual(first,repeat);assert.equal(state.stock,3);assert.equal(state.order.receiver_address,'100 臺北市中正區合成路一號');
    assert.deepEqual(state.order.snapshot,['臺北市','中正區','100','合成路一號',b.dataVersion]);
    b.addressDetail='會員之後更改地址';assert.equal(state.order.snapshot[3],'合成路一號');
  }}finally{if(previous===undefined)delete process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED;else process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED=previous;}
});
test('invalid region/version or disabled snapshot support stops before an order transaction',async()=>{
  const previous=process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED;const b={...body,receiver_phone:'0912345678',county:'臺北市',district:'中正區',postalCode:'999',addressDetail:'合成地址',dataVersion:require('../services/member-validation').DATA_VERSION};
  try{reset();process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED='true';await assert.rejects(s.create(b,1,false,key));assert.equal(commits,0);assert.equal(state.stock,5);
    process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED='false';await assert.rejects(s.create({...b,postalCode:'100'},1,false,key),e=>e.status===503);assert.equal(commits,0);
  }finally{if(previous===undefined)delete process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED;else process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED=previous;}
});
test('structured snapshot insert and original stock/cart/order writes roll back together',async()=>{
  const previous=process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED;
  try{reset();process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED='true';failItem=true;const prior=structuredClone(state);
    await assert.rejects(s.create({...body,receiver_phone:'0912345678',county:'臺北市',district:'中正區',postalCode:'100',addressDetail:'合成路一號',dataVersion:require('../services/member-validation').DATA_VERSION},1,false,key));
    assert.deepEqual(state,prior);assert.equal(rollbacks,1);
  }finally{if(previous===undefined)delete process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED;else process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED=previous;}
});
test('insufficient stock leaves no partial order', async () => {
  reset();
  state.stock = 1;
  const prior = structuredClone(state);
  await assert.rejects(s.create(body, 1, false, key));
  assert.deepEqual(state, prior);
  assert.equal(rollbacks, 1);
  assert.equal(releases, 1);
});
test('item SQL error rolls back order and inventory and stops processing', async () => {
  reset();
  const prior = structuredClone(state);
  failItem = true;
  await assert.rejects(s.create(body, 1, false, key));
  assert.deepEqual(state, prior);
  assert.equal(commits, 0);
  assert.equal(releases, 1);
});
test('commit failure rolls back and releases the connection', async () => {
  reset();
  const prior = structuredClone(state);
  failCommit = true;
  try {
    await assert.rejects(s.create(body, 1, false, key));
    assert.deepEqual(state, prior);
    assert.equal(releases, 1);
    assert.equal(rollbacks, 1);
  } finally {
    failCommit = false;
  }
});
test('checkout retry returns same order without another stock deduction', async () => {
  reset();
  const first = await s.create(body, 1, false, key);
  const second = await s.create(body, 1, false, key);
  assert.deepEqual(first, second);
  assert.equal(state.stock, 3);
});
test('invalid quantities rejected', async () => {
  for (const q of [0, -1, 1.5, '2']) {
    reset();
    await assert.rejects(
      s.create({ ...body, items: [{ product_id: 1, quantity: q }] }, null, true, key, 9),
    );
    assert.equal(state.stock, 5);
  }
});
test('payment confirmation twice preserves original timestamp', async () => {
  reset();
  await s.status(1, { payment_status: '已付款' }, undefined, true);
  state.order.paid_at = 'original';
  await s.status(1, { payment_status: '已付款' }, undefined, true);
  assert.equal(state.order.paid_at, 'original');
  assert.equal(state.order.order_status, '已成立');
});
const delivery = {
  carrier_name: 'Generic',
  carrier_code: '',
  tracking_number: 'T1',
  tracking_url: 'https://example.com/track',
  logistics_status: '待交寄',
};
test('legacy points order status and shipment writers cannot bypass Checkout', async () => {
  reset();
  Object.assign(state.order, { payment_method: 'points', order_status: '已成立', total_amount: 0 });
  state.redemption = { order_id: 1, user_id: 1, product_id: 1, points_each: 50, points_spent: 100, quantity: 2, product_name_snapshot: '兌換快照', shipping_mode: 'free', shipping_fee: 0, shipping_payment_status: 'not_required', debit_txn_id: '900' };
  await assert.rejects(s.status(1, { order_status: '已取消', cancel_reason: 'synthetic' }, 1), { status: 409 });
  await assert.rejects(s.status(1, { payment_status: '已付款' }, undefined, true), { status: 409 });
  assert.equal(state.stock, 5); assert.equal(state.order.payment_status, '未付款');
  await assert.rejects(s.shipment(1, delivery), { status: 409 });
  const detail = await s.detail(1, 1); assert.equal(detail.order_type, 'points_redemption'); assert.equal(detail.items[0].product_name, '兌換快照');
  await assert.rejects(s.shipment(1, { expected_dispatch_version: detail.dispatch_version }, true, { senderMode: 'mock' }), { status: 409 });
  await assert.rejects(s.status(1, { order_status:'已完成' }, 1), { status:409 });
  assert.equal(state.order.order_status, '已成立'); assert.equal(state.outboxes.length, 0);
  assert.equal(state.order.payment_status, '未付款'); assert.equal(state.order.paid_at, undefined);
  assert.deepEqual(writeQueries, [], 'Points orders must not execute INSERT, UPDATE, DELETE or REPLACE through legacy writers');
});
test('delivery save does not dispatch; explicit dispatch is idempotent', async () => {
  reset();
  state.order.order_status = '已成立';
  state.order.payment_status = '已付款';
  await s.shipment(1, delivery);
  assert.equal(state.order.shipped_at, undefined);
  assert.equal(state.shipments[0].shipped_at, undefined);
  await s.shipment(1, { expected_dispatch_version: (await s.detail(1)).dispatch_version }, true);
  assert.equal(state.order.order_status, '已出貨');
  assert.equal(state.order.shipped_at, '2026-11-07 00:00:00.123000');
  assert.equal(state.shipments[0].shipped_at, state.order.shipped_at);
  assert.equal(state.shipments[0].status_updated_at, state.order.shipped_at);
  state.order.shipped_at = '2026-11-06 23:59:59.987';
  await s.shipment(1, { expected_dispatch_version: (await s.detail(1)).dispatch_version }, true);
  assert.equal(state.order.shipped_at, '2026-11-06 23:59:59.987');
});
test('actual detail serializes marked UTC, retaining unmarked legacy times and dispatch version',async()=>{
  reset();state.order.order_status='已成立';state.order.payment_status='已付款';
  await s.shipment(1,delivery);const version=(await s.detail(1)).dispatch_version;
  await s.shipment(1,{expected_dispatch_version:version},true);
  const current=await s.detail(1);assert.equal(current.shipped_at,'2026-11-07T00:00:00.123Z');
  assert.equal(current.shipments[0].shipped_at,current.shipped_at);assert.equal(current.dispatch_version,version);
  state.order.shipped_at_basis=null;state.shipments[0].shipped_at_basis=null;
  const historic=await s.detail(1);assert.equal(historic.shipped_at,'2026-11-07 00:00:00.123000');
  assert.equal(historic.shipments[0].shipped_at,historic.shipped_at);
  assert.equal(historic.shipments[0].status_updated_at,'2026-11-07T00:00:00.123Z');
});
test('cancelled or unpaid order cannot ship', async () => {
  for (const status of ['已取消', '待付款']) {
    reset();
    state.order.order_status = status;
    await assert.rejects(s.shipment(1, {}, true));
    assert.equal(commits, 0);
  }
});
test('invalid tracking URLs and logistics status rejected', () => {
  for (const url of [
    'javascript:alert(1)',
    'http://example.com',
    'https://user:pass@example.com',
    'bad',
  ])
    assert.throws(() => s.shipmentInput({ ...delivery, tracking_url: url }));
  assert.throws(() => s.shipmentInput({ ...delivery, logistics_status: 'bad' }));
});
test('old orders return empty shipments and retain timestamps', async () => {
  reset();
  state.order.shipped_at = 'original';
  const o = await s.detail(1, 1);
  assert.deepEqual(o.shipments, []);
  assert.equal(o.shipped_at, 'original');
});
test('customer receipt does not set carrier delivered time', async () => {
  reset();
  state.order.order_status = '已出貨';
  state.shipments = [{ id: 1, delivered_at: null }];
  await s.status(1, { order_status: '已完成' }, 1);
  assert.equal(state.shipments[0].delivered_at, null);
  assert.equal(state.order.customer_received_at, 'now');
});
test('COD ships unpaid; receipt and settlement are independent and settlement is idempotent', async () => {
  reset();
  Object.assign(state.order, { payment_method: 'cash_on_delivery', order_status: '已成立' });
  await assert.rejects(s.status(1, { payment_status: '已付款' }, undefined, true));
  await s.shipment(1, delivery);
  await s.shipment(1, { expected_dispatch_version: (await s.detail(1)).dispatch_version }, true);
  assert.equal(state.order.payment_status, '未付款');
  await s.status(1, { order_status: '已完成' }, 1);
  assert.equal(state.order.payment_status, '未付款');
  await s.status(1, { payment_status: '已付款' }, undefined, true);
  assert.equal(state.order.order_status, '已完成');
  state.order.paid_at = 'original';
  await s.status(1, { payment_status: '已付款' }, undefined, true);
  assert.equal(state.order.paid_at, 'original');
});
async function preparedDispatch() {
  reset();
  Object.assign(state.order, { order_status: '已成立', payment_status: '已付款', payment_method: 'bank_transfer' });
  await s.shipment(1, delivery);
  const response = await request('/api/admin/orders/1', 'GET', 9);
  assert.equal(response.status, 200);
  return (await response.json()).dispatch_version;
}
function syntheticLineSettings(t) {
  const values = { LINE_BINDING_ENABLED:'true', LINE_SITE_URL: 'https://example.test/', LINE_CALLBACK_URL: 'https://example.test/api/line/callback',
    LINE_LOGIN_CHANNEL_ID: '123', LINE_LOGIN_CHANNEL_SECRET: require('crypto').randomUUID(),
    LINE_MESSAGING_CHANNEL_SECRET: require('crypto').randomUUID(), LINE_BOT_USER_ID: 'U'+'b'.repeat(32) };
  const previous = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  Object.assign(process.env, values);
  t.after(() => { for (const [k,v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
}

test('cross-origin LINE routes enforce cookies, CSRF, Host/Origin and redirect errors to the front-end',async t=>{
  syntheticLineSettings(t);reset();
  process.env.LINE_SITE_URL='https://chengyi-group.com.tw/';process.env.LINE_CALLBACK_URL=base+'/api/line/callback';
  const origin='https://chengyi-group.com.tw';
  const preflight=await fetch(base+'/api/line/bind',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'X-CSRF-Token,Content-Type'}});
  assert.equal(preflight.headers.get('access-control-allow-origin'),origin);assert.equal(preflight.headers.get('access-control-allow-credentials'),'true');
  const liffPreflight=await fetch(base+'/api/commerce/booking-requests',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'X-CSRF-Token,Content-Type,Idempotency-Key,X-Booking-Client,X-Line-Id-Token'}});
  const allowed=(liffPreflight.headers.get('access-control-allow-headers')||'').toLowerCase().split(',').map(s=>s.trim());
  for(const h of ['x-booking-client','x-line-id-token','x-csrf-token','idempotency-key'])assert.ok(allowed.includes(h),'CORS must allow '+h);
  const cookies=`csrf=${csrf}; token=${token(1)}`;
  const send=(originValue,csrfValue)=>fetch(base+'/api/line/bind',{method:'POST',headers:{Origin:originValue,Cookie:cookies,'Content-Type':'application/json',...(csrfValue?{'X-CSRF-Token':csrfValue}:{})},body:JSON.stringify({consent:false})});
  assert.equal((await send(origin,null)).status,403);
  assert.equal((await send('https://attacker.example.test',csrf)).status,403);
  assert.equal((await send(origin,csrf)).status,400); // Explicit consent required, no OAuth HTTP.
  assert.equal((await fetch(base+'/api/line/callback?state=bad&code=synthetic',{redirect:'manual'})).status,401);
  const callback=await fetch(base+'/api/line/callback?state=bad&code=synthetic',{headers:{Cookie:cookies},redirect:'manual'});
  assert.equal(callback.status,303);assert.equal(callback.headers.get('location'),origin+'/member?line=failed');
  const app=require('../server'),stateValue='b'.repeat(64);
  app.locals.lineTestDependencies={
    pool:{query:async()=>[[]]},
    transaction:async fn=>fn({query:async sql=>sql.startsWith('SELECT *,expires_at')?[[{user_id:1,valid:1,session_hash:require('../services/line').hash(cookies.split('token=')[1]),nonce:'synthetic'}]]:[{affectedRows:1}]}),
    identity:async()=>{throw Object.assign(Error('friendship_forbidden'),{status:502,code:'friendship_forbidden'});},
  };
  t.after(()=>{delete app.locals.lineTestDependencies;});
  const friendFailure=await fetch(base+'/api/line/callback?state='+stateValue+'&code=synthetic',{headers:{Cookie:cookies},redirect:'manual'});
  assert.equal(friendFailure.status,303);assert.equal(friendFailure.headers.get('location'),origin+'/member?line=friendship_failed');
  assert.equal(state.binding,null);
  delete app.locals.lineTestDependencies;
  process.env.LINE_CALLBACK_URL='https://wrong-api.example.test/api/line/callback';
  assert.equal((await fetch(base+'/api/line/status',{headers:{Cookie:cookies}})).status,403);
});
test('dispatch detail exposes a version; admin B changing tracking after admin A GET makes POST conflict without writes', async () => {
  const expected = await preparedDispatch();
  assert.match(expected, /^[a-f0-9]{64}$/);
  state.shipments[0].updated_at = '2026-10-21 10:00:00';
  const edited = await request('/api/admin/orders/1/shipment', 'PUT', 10, { ...delivery, tracking_number: 'B-CORRECTED' });
  assert.equal(edited.status, 200);
  const before = structuredClone(state);
  const response = await request('/api/admin/orders/1/dispatch', 'POST', 9, { expected_dispatch_version: expected });
  assert.equal(response.status, 409); assert.match((await response.json()).message, /重新核對/);
  assert.deepEqual(state, before); assert.equal(state.outboxes.length, 0);
});
for (const expected of [undefined, 'bad', '0'.repeat(64)]) test(`missing, malformed or stale dispatch version fails closed: ${expected === undefined ? 'missing' : expected.length}`, async () => {
  await preparedDispatch();const before = structuredClone(state);
  const response = await request('/api/admin/orders/1/dispatch', 'POST', 9, { expected_dispatch_version: expected });
  assert.equal(response.status, 409);assert.deepEqual(state, before);
});
test('two admins concurrently dispatch one order: locking and shipped_at allow only one canonical outbox', async () => {
  const expected = await preparedDispatch();
  const responses = await Promise.all([9,10].map(admin => request('/api/admin/orders/1/dispatch', 'POST', admin, { expected_dispatch_version: expected })));
  assert.deepEqual(responses.map(r => r.status), [200,200]);assert.equal(state.order.order_status, '已出貨');
  assert.equal(state.outboxes.length, 1);assert.equal(state.outboxes[0].event_key, 'shipment:1:dispatched');
  const before = structuredClone(state);
  assert.equal((await request('/api/admin/orders/1/dispatch', 'POST', 9, { expected_dispatch_version: expected })).status, 200);
  assert.deepEqual(state, before);
});
test('unrelated order edits and same-second shipment timestamps do not cause version conflicts', async () => {
  const expected = await preparedDispatch();
  state.order.receiver_name = 'Another synthetic name';state.order.paid_at = 'changed timestamp';
  state.shipments[0].updated_at = '2026-10-21 10:00:00';state.shipments[0].status_updated_at = '2026-10-21 10:00:00';
  assert.equal((await s.detail(1)).dispatch_version, expected);
  assert.equal((await request('/api/admin/orders/1/dispatch', 'POST', 9, { expected_dispatch_version: expected })).status, 200);
  assert.equal(state.outboxes.length, 1);
});
test('outbox failure rolls back shipment time and order status in the same dispatch transaction', async () => {
  const expected = await preparedDispatch(), before = structuredClone(state);failOutbox = true;
  await assert.rejects(s.shipment(1, { expected_dispatch_version: expected }, true), /outbox write failure/);
  assert.deepEqual(state, before);assert.equal(rollbacks, 1);
});
for (const mode of ['unbound','opt_out','blocked','consented']) test(`shipping succeeds with ${mode} membership and never invokes a sender`, async t => {
  syntheticLineSettings(t);const expected = await preparedDispatch();
  if (mode !== 'unbound') state.binding = { line_user_id: 'U'+'a'.repeat(32), binding_version: 'synthetic-binding', notifications_enabled: mode !== 'opt_out', consent_at: '2026-10-21', blocked: mode === 'blocked' };
  const nativeFetch = global.fetch;let remoteCalls=0;
  global.fetch = async (url, options) => { if (!String(url).startsWith(base+'/')) { remoteCalls++; throw Error('external request forbidden'); } return nativeFetch(url,options); };
  t.after(() => { global.fetch = nativeFetch; });
  const response = await request('/api/admin/orders/1/dispatch', 'POST', 9, { expected_dispatch_version: expected,
    senderMode:'line', sender_mode:'line', recipient:'forged', payload:{text:'forged'}, carrier_name:'forged', tracking_number:'forged' });
  assert.equal(response.status, 200);assert.equal(state.order.order_status, '已出貨');assert.equal(remoteCalls, 0);
  assert.equal(state.outboxes.length, 1);assert.equal(state.outboxes[0].sender_mode, 'mock');
  assert.equal(state.outboxes[0].status, mode === 'consented' ? 'pending' : 'cancelled');
  assert.ok(!state.outboxes[0].payload.includes('forged'));assert.equal(state.shipments[0].tracking_number, 'T1');
});
test('tracking correction after shipping neither creates a second event nor rewrites the first payload', async () => {
  const expected = await preparedDispatch();await s.shipment(1,{expected_dispatch_version:expected},true);
  const events = structuredClone(state.outboxes);
  await s.shipment(1,{...delivery,tracking_number:'CORRECTED-AFTER-DISPATCH',logistics_status:'運送中'});
  assert.deepEqual(state.outboxes, events);
  await s.shipment(1,{expected_dispatch_version:expected},true);assert.deepEqual(state.outboxes, events);
});
test('legacy versioned event is preserved without inserting a canonical duplicate', async () => {
  const expected = await preparedDispatch();
  state.outboxes.push({id:123,event_key:'shipment:1:dispatched:v1',status:'accepted',retry_key:'synthetic-history'});
  const events = structuredClone(state.outboxes);
  await s.shipment(1,{expected_dispatch_version:expected},true);assert.deepEqual(state.outboxes, events);
});
test('legacy shipment:<id> event is also preserved with no second dispatch event',async()=>{
  const expected=await preparedDispatch();state.outboxes.push({id:123,event_key:'shipment:1',status:'accepted'});
  const old=structuredClone(state.outboxes);await s.shipment(1,{expected_dispatch_version:expected},true);assert.deepEqual(state.outboxes,old);
});
for(const memberMode of ['bound','unbound','opt_out','unconfirmed_friend','cod','identity_mismatch','outbox_failure'])test(`official backend feature flag enqueues only qualified members: ${memberMode}`,async t=>{
  syntheticLineSettings(t);
  const settings={LINE_OFFICIAL_ENABLED:'true',LINE_SENDER_MODE:'line',LINE_DB_RESERVATION:'true',LINE_RESERVATION_STRATEGY:'db',DB_NAME:'cosmetic_test_line_worker_20261021_7e8c41d2',LINE_OFFICIAL_DATABASE:'cosmetic_test_line_worker_20261021_7e8c41d2',LINE_OFFICIAL_SERVER_UUID:'123e4567-e89b-42d3-a456-426614174000',LINE_OFFICIAL_ACTIVATION_ID:'123e4567-e89b-42d3-a456-426614174001',LINE_OFFICIAL_ACTIVATED_AT:'2026-01-01T00:00:00.000Z'};
  const before=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));Object.assign(process.env,settings);
  t.after(()=>{for(const [k,v] of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  const expected=await preparedDispatch();
  if(memberMode!=='unbound')state.binding={line_user_id:'U'+'a'.repeat(32),binding_version:'synthetic',notifications_enabled:memberMode!=='opt_out',consent_at:'synthetic',friendship_confirmed_at:memberMode==='unconfirmed_friend'?null:'2026-01-01',blocked:0};
  if(memberMode==='cod'){state.order.payment_method='cash_on_delivery';state.order.payment_status='未付款';}
  if(['identity_mismatch','outbox_failure'].includes(memberMode)){
    if(memberMode==='identity_mismatch')state.identity={database_name:'wrong',server_uuid:'wrong'};else failOutbox=true;
    const snapshot=structuredClone(state);await assert.rejects(s.shipment(1,{expected_dispatch_version:expected},true));assert.deepEqual(state,snapshot);assert.equal(state.outboxes.length,0);return;
  }
  const result=await request('/api/admin/orders/1/dispatch','POST',9,{expected_dispatch_version:expected,senderMode:'mock',recipient:'forged'});
  assert.equal(result.status,200);assert.equal(state.order.order_status,'已出貨');
  const row=state.outboxes[0];assert.equal(row.sender_mode,'line');assert.equal(row.status,['bound','cod'].includes(memberMode)?'pending':'cancelled');
  const payload=JSON.parse(row.payload);assert.equal(payload._notification.source,'official-site-v1');assert.equal(payload._notification.activationId,settings.LINE_OFFICIAL_ACTIVATION_ID);assert.ok(!row.payload.includes('forged'));
});
test('current payment eligibility is rechecked under lock independently of the content version', async () => {
  const expected = await preparedDispatch();state.order.payment_status = '待確認';
  assert.equal((await request('/api/admin/orders/1/dispatch','POST',9,{expected_dispatch_version:expected})).status,409);
  assert.equal(state.outboxes.length,0);
  state.order.payment_method='cash_on_delivery';state.order.payment_status='未付款';
  assert.equal((await request('/api/admin/orders/1/dispatch','POST',9,{expected_dispatch_version:expected})).status,200);
});
test('unknown payment method is rejected before any transaction', async () => {
  reset();
  await assert.rejects(s.create({payment_method:'arbitrary'},1,false,'local-invalid-method-001'), /無效付款方式/);
  assert.equal(commits,0);
  assert.equal(state.stock,5);
});

test('legacy order commit uncertainty is explicit and never auto-retries (SQL double)',async()=>{
  reset();failCommit=true;
  try{await assert.rejects(s.create(body,1,false,key),e=>e.code==='ORDER_COMMIT_UNKNOWN'&&e.outcome==='unknown'&&e.retryAllowed===false);}
  finally{failCommit=false;}
});
test('payment format rejects extra cents/exponents and accepts the exact decimal order amount',async()=>{
  for(const amount of ['1e2','100.00000000000000001','-100.00']){
    reset();assert.equal((await request('/api/payments','POST',1,{order_id:1,payer_name:'Synthetic',account_last5:'12345',amount})).status,400);
    assert.equal(state.order.payment_status,'\u672a\u4ed8\u6b3e');
  }
  reset();state.order.total_amount='19.99';
  const payment={order_id:1,payer_name:'Synthetic',account_last5:'12345',amount:'19.99'};
  assert.equal((await request('/api/payments','POST',1,payment)).status,200);
  assert.equal(state.payments[0].amount,'19.99');
  assert.equal((await request('/api/payments','POST',1,payment)).status,409);assert.equal(state.payments.length,1);
});
