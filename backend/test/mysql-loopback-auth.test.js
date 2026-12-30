'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loopbackAuthOptions } = require('../services/mysql-loopback-auth');

test('public key retrieval is allowed only for loopback MySQL hosts', () => {
  for (const host of ['127.0.0.1', 'localhost', 'LOCALHOST', ' ::1 ']) assert.deepStrictEqual(loopbackAuthOptions(host), { allowPublicKeyRetrieval: true });
  for (const host of ['db.example.test', '10.0.0.5', '127.0.0.2', '', undefined, null]) assert.deepStrictEqual(loopbackAuthOptions(host), {});
});

