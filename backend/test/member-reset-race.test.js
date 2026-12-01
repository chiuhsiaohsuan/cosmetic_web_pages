'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
let mode,
  mailCalls = 0,
  updates = [];
const db = {
  query(sql, args, cb) {
    if (sql.trim().startsWith('SELECT')) return cb(null, [{ id: 1, email: 'old@example.test', reset_token: args[1] }]);
    updates.push({ sql, args });
    return cb(null, { affectedRows: mode === 'success' ? 1 : 0 });
  },
};
require.cache[require.resolve('../db')] = {
  id: require.resolve('../db'),
  filename: require.resolve('../db'),
  loaded: true,
  exports: db,
};
require.cache[require.resolve('../middleware/mailer')] = {
  id: require.resolve('../middleware/mailer'),
  filename: require.resolve('../middleware/mailer'),
  loaded: true,
  exports: {
    sendMail() {
      mailCalls++;
      throw Error('Must not send in reset race test');
    },
  },
};
let server, base, previous;
test.before(async () => {
  previous = process.env.MEMBER_SECURITY_ENABLED;
  process.env.MEMBER_SECURITY_ENABLED = 'true';
  const app = express();
  app.use(express.json());
  app.use('/api', require('../routes/forgotPass'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (previous === undefined) delete process.env.MEMBER_SECURITY_ENABLED;
  else process.env.MEMBER_SECURITY_ENABLED = previous;
  await new Promise((r) => server.close(r));
});
async function post(path, body) {
  return fetch(base + '/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
test('forgot-password cannot create a new reset link after the selected old Email changes', async () => {
  mode = 'changed';
  updates = [];
  const r = await post('forgot-password', { email: 'old@example.test' });
  assert.equal(r.status, 200);
  assert.equal(mailCalls, 0);
  assert.match(updates[0].sql, /WHERE id = \? AND email = \?/);
  assert.equal(updates[0].args.at(-1), 'old@example.test');
});
test('reset link selected before an Email change cannot update password after the link is cleared', async () => {
  mode = 'changed';
  updates = [];
  const r = await post('reset-password', {
    token: 'synthetic-reset-token',
    newPassword: 'synthetic-new-password',
  });
  assert.equal(r.status, 400);
  assert.match(
    updates[0].sql,
    /WHERE id = \? AND reset_token = \? AND reset_token_expiry > NOW\(\)/,
  );
  assert.match(updates[0].sql, /auth_version = auth_version \+ 1/);
});
test('successful reset consumes the exact token and increments the versioned session identity', async () => {
  mode = 'success';
  updates = [];
  const r = await post('reset-password', {
    token: 'synthetic-reset-token',
    newPassword: 'synthetic-new-password',
  });
  assert.equal(r.status, 200);
  assert.equal(updates[0].args[2], 'synthetic-reset-token');
  assert.notEqual(updates[0].args[0], 'synthetic-new-password');
  assert.equal(mailCalls, 0);
});
