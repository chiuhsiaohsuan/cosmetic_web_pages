'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const express = require('express'), http = require('node:http'), { Duplex } = require('node:stream');
const { createPointsMallShippingRouter } = require('../routes/points-mall-shipping');
function request(app, url, { method = 'GET', body, headers = {} } = {}) {
  const chunks = [], socket = new Duplex({ read() {}, write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  const req = new http.IncomingMessage(socket), payload = body === undefined ? null : JSON.stringify(body);
  req.body = body === undefined ? undefined : JSON.parse(payload);
  req.method = method; req.url = url; req.headers = { 'content-type': 'application/json', ...headers };
  if (payload) req.headers['content-length'] = String(Buffer.byteLength(payload));
  const res = new http.ServerResponse(req); res.assignSocket(socket);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Synthetic HTTP timeout')), 2000);
    res.once('finish', () => { clearTimeout(timer); const raw = Buffer.concat(chunks).toString('utf8');
      resolve({ status: res.statusCode, headers: res.getHeaders(), body: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) }); socket.destroy(); });
    res.once('error', reject); app.handle(req, res); if (payload) req.push(payload); req.push(null);
  });
}
function setup(approved = false,writeApproved=false) {
  const calls = [], application = {
    async quote(actor, input) { calls.push({ actor, input }); return { submissionEnabled: false, requiredPoints: 100 }; },
    async lookup(actor, action, key) { calls.push({ actor, action, key }); return { status: 'not_found', retryAllowed: false }; },
    async inspect(actor, orderId, admin) { calls.push({ actor, orderId, admin }); return { orderId, submissionEnabled: false }; },
    command() { throw Error('must never execute'); },
  };
  const verifyToken = (req, res, next) => {
    if (!req.headers['x-synthetic-user']) return res.status(401).json({ code: 'LOGIN_REQUIRED' });
    req.user = { id: 9, auth_version: 2, role: req.headers['x-synthetic-admin'] ? 'admin' : 'member' }; next();
  };
  const verifyAdmin = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ code: 'ADMIN_REQUIRED' });
  const csrf = (req, res, next) => req.headers['x-synthetic-csrf'] ? next() : res.status(403).json({ code: 'CSRF_REQUIRED' });
  // Exercise the router with an already parsed body; no TCP or HTTP parser simulation.
  const app = express();
  app.use(createPointsMallShippingRouter({ application, verifyToken, verifyAdmin, csrf,
    readApproved: approved, lookupApproved: approved,writeApproved }));
  return { app, calls, application };
}
test('factory defaults closed and capabilities never advertise writable redemption', async () => {
  const { app, calls } = setup();
  const cap = await request(app, '/points-mall/shipping-capabilities');
  assert.equal(cap.body.submissionEnabled, false); assert.equal(cap.body.readEnabled, false);
  assert.deepEqual(cap.body.delivery.map(d => d.fee), ['125.00', '80.00', '60.00', '60.00']);
  assert.equal(cap.headers['cache-control'], 'no-store');
  assert.equal((await request(app, '/member/points/mall/quote', { method: 'POST', body: {} })).status, 503);
  assert.equal(calls.length, 0);
  assert.throws(() => createPointsMallShippingRouter({ readApproved: true }));
});
test('approved quote requires authentication plus CSRF and maps actor from trusted middleware', async () => {
  const { app, calls } = setup(true), url = '/member/points/mall/quote';
  assert.equal((await request(app, url, { method: 'POST', body: {} })).status, 401);
  assert.equal((await request(app, url, { method: 'POST', body: {}, headers: { 'x-synthetic-user': 'yes' } })).status, 403);
  const response = await request(app, url, { method: 'POST', body: { ownerId: '999' },
    headers: { 'x-synthetic-user': 'yes', 'x-synthetic-csrf': 'yes' } });
  assert.equal(response.status, 200); assert.deepEqual(calls[0].actor, { ownerId: '9', authVersion: 2 });
});
test('lookup separates member and administrator actions and sanitizes storage errors', async () => {
  const { app, calls, application } = setup(true), headers = { 'x-synthetic-user': 'yes' };
  assert.equal((await request(app, '/member/points/mall/redeem/by-request/synthetic-key-0001', { headers })).status, 200);
  assert.equal(calls[0].action, 'redeem');
  assert.equal((await request(app, '/admin/points/mall/ship/by-request/synthetic-key-0001', { headers })).status, 403);
  assert.equal((await request(app, '/admin/points/mall/ship/by-request/synthetic-key-0001',
    { headers: { ...headers, 'x-synthetic-admin': 'yes' } })).status, 200);
  application.lookup = async () => { throw Error('PRIVATE DATABASE DETAIL'); };
  const failure = await request(app, '/member/points/mall/redeem/by-request/synthetic-key-0001', { headers });
  assert.equal(failure.status, 503); assert.equal(failure.body.code, 'POINTS_MALL_UNAVAILABLE');
  assert.ok(!JSON.stringify(failure.body).includes('PRIVATE'));
});
test('all writes stay closed despite approved reads, authenticated admin and CSRF', async () => {
  const { app, calls } = setup(true);
  for (const url of ['/member/points/mall/redemptions', '/member/points/mall/orders/1/cancel',
    '/admin/points/mall/orders/1/confirm-payment', '/admin/points/mall/orders/1/ship']) {
    const response = await request(app, url, { method: 'POST', body: {},
      headers: { 'x-synthetic-user': 'yes', 'x-synthetic-admin': 'yes', 'x-synthetic-csrf': 'yes' } });
    assert.equal(response.status, 503); assert.equal(response.body.submissionEnabled, false);
  }
  assert.equal(calls.length, 0);
});
test('order snapshots enforce admin middleware and preserve server-owned actor and role', async () => {
  const { app, calls } = setup(true), headers = { 'x-synthetic-user': 'yes' };
  assert.equal((await request(app, '/admin/points/mall/orders/1', { headers })).status, 403);
  assert.equal((await request(app, '/member/points/mall/orders/1', { headers })).status, 200);
  assert.equal(calls[0].admin, false);
  assert.equal((await request(app, '/admin/points/mall/orders/1', { headers: { ...headers, 'x-synthetic-admin': 'yes' } })).status, 200);
  assert.equal(calls[1].admin, true); assert.deepEqual(calls[1].actor, { ownerId: '9', authVersion: 2 });
});
test('explicit write composition requires quote, lookup and a real command method',()=>{
 for(const options of [{writeApproved:'true'},{writeApproved:true},{writeApproved:true,readApproved:true,lookupApproved:false}])assert.throws(()=>createPointsMallShippingRouter(options));
});
test('approved command routes enforce login, CSRF and admin isolation before one application call',async()=>{
 const {app,application}=setup(true,true),calls=[];
 application.command=async(...args)=>{calls.push(args);return {orderId:'5',version:'2'};};
 const member={'x-synthetic-user':'yes','x-synthetic-csrf':'yes','idempotency-key':'synthetic-write-key-0001'};
 const url='/admin/points/mall/orders/5/confirm-payment';
 assert.equal((await request(app,url,{method:'POST',body:{}})).status,401);
 assert.equal((await request(app,url,{method:'POST',body:{},headers:member})).status,403);
 assert.equal((await request(app,url,{method:'POST',body:{},headers:{'x-synthetic-user':'yes','x-synthetic-admin':'yes'}})).status,403);
 assert.equal(calls.length,0);
 const headers={...member,'x-synthetic-admin':'yes'};
 const r=await request(app,url,{method:'POST',body:{orderId:'999',amount:'125.00'},headers});
 assert.equal(r.status,200);assert.equal(calls.length,1);assert.deepEqual(calls[0],[{ownerId:'9',authVersion:2},'confirm_payment',{orderId:'5',amount:'125.00'},'synthetic-write-key-0001']);
 assert.equal(r.headers['cache-control'],'no-store');
 for(const [url,action]of [['/member/points/mall/redemptions','redeem'],['/member/points/mall/orders/5/cancel','cancel'],['/admin/points/mall/orders/5/ship','ship']]){
  assert.equal((await request(app,url,{method:'POST',body:{},headers})).status,200);assert.equal(calls.at(-1)[1],action);
 }
});
test('unknown command outcome is preserved without retry or sensitive error leakage',async()=>{
 const {app,application}=setup(true,true);let calls=0;application.command=async()=>{calls++;throw Object.assign(Error('PRIVATE SQL DETAIL'),{outcome:'unknown'});};
 const r=await request(app,'/member/points/mall/redemptions',{method:'POST',body:{},headers:{'x-synthetic-user':'yes','x-synthetic-csrf':'yes','idempotency-key':'synthetic-write-key-0002'}});
 assert.equal(r.status,503);assert.equal(r.body.outcome,'unknown');assert.equal(r.body.retryAllowed,false);assert.equal(calls,1);assert.doesNotMatch(JSON.stringify(r.body),/PRIVATE/);
});
