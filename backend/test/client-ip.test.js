'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { clientIp, clientIpMiddleware } = require('../middleware/client-ip');

const req = (peer, header) => ({ socket: { remoteAddress: peer }, headers: header == null ? {} : { 'x-real-ip': header } });

test('behind the local Nginx the visitor is X-Real-IP; anything else keeps the socket address', () => {
  assert.equal(clientIp(req('127.0.0.1', '203.0.113.7')), '203.0.113.7');
  assert.equal(clientIp(req('::ffff:127.0.0.1', ' 2001:db8::5 ')), '2001:db8::5');
  assert.equal(clientIp(req('::1', '198.51.100.20')), '198.51.100.20');
  assert.equal(clientIp(req('198.51.100.9', '203.0.113.7')), null, 'not from this machine: the header is not trusted');
  assert.equal(clientIp(req('127.0.0.1', 'not-an-ip')), null);
  assert.equal(clientIp(req('127.0.0.1', '203.0.113.7, 10.0.0.1')), null, 'a list is not an address');
  assert.equal(clientIp(req('127.0.0.1')), null);
});

test('req.ip in the app is the visitor, so two visitors no longer share one rate-limit bucket', async (t) => {
  const app = express();
  app.use(clientIpMiddleware);
  app.get('/ip', (r, res) => res.json({ ip: r.ip }));
  const server = http.createServer(app);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const get = (headers) => fetch(`http://127.0.0.1:${server.address().port}/ip`, { headers }).then((r) => r.json());
  assert.equal((await get({ 'X-Real-IP': '203.0.113.7' })).ip, '203.0.113.7');
  assert.equal((await get({ 'X-Real-IP': '203.0.113.8' })).ip, '203.0.113.8');
  assert.match((await get({})).ip, /127\.0\.0\.1$/, 'without the header: the socket address, as before');
});

test('CF-Connecting-IP alone is not used (production Nginx clears it and sends X-Real-IP)', () => {
  const r = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'cf-connecting-ip': '203.0.113.7' } };
  assert.equal(clientIp(r), null);
});
