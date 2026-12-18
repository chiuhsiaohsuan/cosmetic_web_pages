'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createClientErrorsRouter } = require('../routes/client-errors');

test('前台錯誤回報: own origin only, trimmed into the log, query strings dropped, rate limited', async () => {
  const logged = [];
  const app = express();
  app.use('/api/client-errors', createClientErrorsRouter({ env: { NODE_ENV: 'production' }, log: (x) => logged.push(x) }));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}/api/client-errors`;
  const send = (body, origin = 'https://chengyi-group.com.tw') => fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: origin }, body });
  try {
    assert.equal((await send(JSON.stringify({ message: 'x' }), 'https://evil.example')).status, 403);
    assert.equal((await send('not json')).status, 400);
    assert.equal((await send(JSON.stringify({ message: '' }))).status, 400);
    assert.equal((await send(JSON.stringify({ message: 'TypeError: a is undefined\u0000', page: '/reset-password?token=secret', stack: 'at x', name: 'TypeError' }))).status, 204);
    assert.deepEqual(logged[0], { event: 'client_error', page: '/reset-password', name: 'TypeError', message: 'TypeError: a is undefined', stack: 'at x', ua: logged[0].ua });
    assert.equal((await send('x'.repeat(9000))).status, 413);
    let last;
    for (let i = 0; i < 20; i++) last = (await send(JSON.stringify({ message: 'm' + i }))).status;
    assert.equal(last, 429);
  } finally { server.close(); }
});
