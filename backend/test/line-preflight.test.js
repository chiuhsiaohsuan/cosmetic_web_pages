const {test} = require('node:test');
const assert = require('node:assert/strict');
const {inspect} = require('./line-preflight.cjs');
const valid = () => ({TEST_DB_HOST:'127.0.0.1',TEST_DB_PORT:'33306',TEST_DB_NAME:'cosmetic_copy_line_test',TEST_DB_USER:'synthetic',TEST_DB_PASSWORD:'private-test-password',JWT_SECRET:'private-test-jwt',LINE_LOGIN_CHANNEL_ID:'123',LINE_LOGIN_CHANNEL_SECRET:'private-login-secret',LINE_MESSAGING_CHANNEL_SECRET:'private-messaging-secret',LINE_BOT_USER_ID:'U'+'a'.repeat(32),LINE_BINDING_ENABLED:'true',LINE_SITE_URL:'https://line-test.example.test/',LINE_CALLBACK_URL:'https://line-test.example.test/api/line/callback'});
test('LINE preflight accepts isolated same-origin HTTPS config without claiming channel verification',()=>{
  const r=inspect(valid()); assert.equal(r.configuration_complete,true); assert.equal(r.real_send_enabled,false); assert.ok(r.unverified.includes('real OAuth/webhook'));
});
test('LINE preflight rejects remote DB, real sender and cross-origin callback without leaking values',()=>{
  const e={...valid(),TEST_DB_HOST:'company.invalid',LINE_SENDER_MODE:'line',LINE_CALLBACK_URL:'https://other.example.test/api/line/callback'};
  const r=inspect(e); assert.equal(r.configuration_complete,false); assert.equal(r.errors.length,3);
  for(const secret of [e.TEST_DB_PASSWORD,e.JWT_SECRET,e.LINE_LOGIN_CHANNEL_SECRET,e.LINE_MESSAGING_CHANNEL_SECRET,e.LINE_BOT_USER_ID]) assert.equal(JSON.stringify(r).includes(secret),false);
});
test('LINE preflight rejects incomplete settings and credential-bearing or non-HTTPS URLs',()=>{
  assert.equal(inspect({}).configuration_complete,false);
  for(const url of ['http://example.test/','https://user:password@example.test/','https://example.test/?token=secret','https://example.test/#secret']) assert.equal(inspect({...valid(),LINE_SITE_URL:url}).configuration_complete,false);
});
