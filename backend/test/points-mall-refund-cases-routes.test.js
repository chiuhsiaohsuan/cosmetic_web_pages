'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const { Duplex } = require('node:stream');
const { createPointsMallRefundCasesRouter } = require('../routes/points-mall-refund-cases');

function request(app, url, { method = 'GET', body, headers = {} } = {}) {
  const chunks = [];
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) {
    chunks.push(Buffer.from(chunk)); callback();
  } });
  const req = new http.IncomingMessage(socket);
  const payload = body === undefined ? null : JSON.stringify(body);
  req.body = body === undefined ? undefined : JSON.parse(payload);
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json', ...headers };
  if (payload) req.headers['content-length'] = String(Buffer.byteLength(payload));
  const res = new http.ServerResponse(req);
  res.assignSocket(socket);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Synthetic HTTP timeout')), 2000);
    res.once('finish', () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        body: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)),
      });
      socket.destroy();
    });
    res.once('error', reject);
    app.handle(req, res);
    if (payload) req.push(payload);
    req.push(null);
  });
}

function setup({ readApproved = false, lookupApproved = false, writeApproved = false } = {}) {
  const calls = [];
  const application = {
    async listOpen(actor, options) {
      calls.push({ action: 'list', actor, options });
      return { items: [] };
    },
    async lookup(actor, key) {
      calls.push({ action: 'lookup', actor, key });
      return { status: 'not_found', retryAllowed: false };
    },
    async resolve(actor, input) {
      calls.push({ action: 'resolve', actor, input });
      return { refundId: input.refundId, status: 'open', balanceChanged: false };
    },
  };
  const verifyToken = (req, res, next) => {
    if (!req.headers['x-synthetic-user'])
      return res.status(401).json({ code: 'LOGIN_REQUIRED' });
    req.user = {
      id: 9,
      auth_version: 2,
      role: req.headers['x-synthetic-admin'] ? 'admin' : 'member',
    };
    next();
  };
  const verifyAdmin = (req, res, next) => req.user.role === 'admin'
    ? next() : res.status(403).json({ code: 'ADMIN_REQUIRED' });
  const csrf = (req, res, next) => req.headers['x-synthetic-csrf']
    ? next() : res.status(403).json({ code: 'CSRF_REQUIRED' });
  const app = express();
  app.use(createPointsMallRefundCasesRouter({
    application, verifyToken, verifyAdmin, csrf, readApproved, lookupApproved, writeApproved,
  }));
  return { app, calls, application };
}

test('factory defaults closed and exposes its disabled capabilities without storage access', async () => {
  const { app, calls } = setup();
  const capabilities = await request(app, '/points/mall/refund-cases/capabilities');
  assert.deepEqual(capabilities.body, {
    readEnabled: false, lookupEnabled: false, resolutionEnabled: false,
  });
  assert.equal(capabilities.headers['cache-control'], 'no-store');
  const response = await request(app, '/admin/points/mall/refund-cases');
  assert.equal(response.status, 503);
  assert.equal(response.body.resolutionEnabled, false);
  assert.equal(calls.length, 0);
});

test('closed resolution route preserves the separately enabled read capability', async () => {
  const { app } = setup({ readApproved: true });
  const response = await request(app, '/admin/points/mall/refund-cases/42/resolutions', {
    method: 'POST',
    body: { entries: [] },
  });
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, {
    code: 'POINTS_REFUND_CASES_NOT_OPEN',
    readEnabled: true,
    lookupEnabled: false,
    resolutionEnabled: false,
  });
});

test('approved case listing requires an authenticated administrator and bounds the limit', async () => {
  const { app, calls } = setup({ readApproved: true });
  const url = '/admin/points/mall/refund-cases?limit=25';
  assert.equal((await request(app, url)).status, 401);
  assert.equal((await request(app, url, { headers: { 'x-synthetic-user': 'yes' } })).status, 403);
  const response = await request(app, url, {
    headers: { 'x-synthetic-user': 'yes', 'x-synthetic-admin': 'yes' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0], {
    action: 'list',
    actor: { id: 9, role: 'admin', auth_version: 2 },
    options: { limit: 25 },
  });
  const invalid = await request(app, '/admin/points/mall/refund-cases?limit=101', {
    headers: { 'x-synthetic-user': 'yes', 'x-synthetic-admin': 'yes' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 1);
});

test('classification requires administrator auth, CSRF, a request key, and forwards only trusted actor data', async () => {
  const { app, calls } = setup({ readApproved: true, lookupApproved: true, writeApproved: true });
  const url = '/admin/points/mall/refund-cases/42/resolutions';
  const body = { entries: [{ classification: 'redeemed', holdOrderId: null, points: 2, reason: 'verified' }] };
  const baseHeaders = { 'x-synthetic-user': 'yes', 'x-synthetic-csrf': 'yes' };
  assert.equal((await request(app, url, { method: 'POST', body, headers: baseHeaders })).status, 403);
  const adminHeaders = { ...baseHeaders, 'x-synthetic-admin': 'yes' };
  const noCsrfHeaders = { ...adminHeaders };
  delete noCsrfHeaders['x-synthetic-csrf'];
  assert.equal((await request(app, url, { method: 'POST', body, headers: noCsrfHeaders })).status, 403);
  assert.equal((await request(app, url, { method: 'POST', body, headers: adminHeaders })).status, 400);
  const response = await request(app, url, {
    method: 'POST',
    body,
    headers: { ...adminHeaders, 'idempotency-key': 'case-resolution-0001' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0], {
    action: 'resolve',
    actor: { id: 9, role: 'admin', auth_version: 2 },
    input: {
      refundId: '42',
      entries: body.entries,
      idempotencyKey: 'case-resolution-0001',
    },
  });
});

test('resolution rejects unsupported body fields and never returns storage details', async () => {
  const { app, calls, application } = setup({
    readApproved: true, lookupApproved: true, writeApproved: true,
  });
  const headers = {
    'x-synthetic-user': 'yes',
    'x-synthetic-admin': 'yes',
    'x-synthetic-csrf': 'yes',
    'idempotency-key': 'case-resolution-0002',
  };
  const invalid = await request(app, '/admin/points/mall/refund-cases/42/resolutions', {
    method: 'POST',
    body: { entries: [], accountBalance: 0 },
    headers,
  });
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 0);
  application.resolve = async () => {
    throw Object.assign(Error('PRIVATE DATABASE DETAIL'), {
      code: 'CASE_COMMIT_UNKNOWN',
      status: 503,
      outcome: 'unknown',
    });
  };
  const failed = await request(app, '/admin/points/mall/refund-cases/42/resolutions', {
    method: 'POST',
    body: { entries: [] },
    headers,
  });
  assert.equal(failed.status, 503);
  assert.equal(failed.body.outcome, 'unknown');
  assert.equal(failed.body.retryAllowed, false);
  assert.doesNotMatch(JSON.stringify(failed.body), /PRIVATE/);
});

test('write approval cannot be enabled without reads and a complete secure composition', () => {
  assert.throws(() => createPointsMallRefundCasesRouter({ writeApproved: true }));
  assert.throws(() => createPointsMallRefundCasesRouter({
    readApproved: true,
    writeApproved: true,
  }));
  assert.throws(() => createPointsMallRefundCasesRouter({
    readApproved: true,
    lookupApproved: true,
    writeApproved: true,
    application: { listOpen() {}, lookup() {}, resolve() {} },
    verifyToken() {},
    verifyAdmin() {},
  }));
  assert.throws(() => createPointsMallRefundCasesRouter({
    readApproved: true,
    lookupApproved: true,
    writeApproved: true,
    application: { listOpen() {}, resolve() {} },
    verifyToken() {},
    verifyAdmin() {},
  }));
});

test('request lookup is admin-only and returns only the application outcome', async () => {
  const { app, calls } = setup({ lookupApproved: true });
  const url = '/admin/points/mall/refund-cases/resolutions/by-request/case-resolution-0003';
  assert.equal((await request(app, url)).status, 401);
  assert.equal((await request(app, url, {
    headers: { 'x-synthetic-user': 'yes' },
  })).status, 403);
  const response = await request(app, url, {
    headers: { 'x-synthetic-user': 'yes', 'x-synthetic-admin': 'yes' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0], {
    action: 'lookup',
    actor: { id: 9, role: 'admin', auth_version: 2 },
    key: 'case-resolution-0003',
  });
});
