'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateTarget}=require('../../verification/mysql/inspect-isolated-schema.cjs');
test('future isolated probe rejects absent approval, default port, nonloopback and wrong identity shape without connecting',()=>{
  const env={MYSQL_REMEDIATION_READONLY_APPROVED:'isolated-read-only',TEST_DB_HOST:'127.0.0.1',TEST_DB_PORT:'33319',
    TEST_DB_NAME:'cosmetic_e2e_synthetic_only',TEST_DB_USER:'synthetic',TEST_DB_PASSWORD:'synthetic',
    TEST_MYSQL_EXPECTED_SERVER_UUID:'123e4567-e89b-42d3-a456-426614174000'};
  assert.equal(validateTarget(env).multipleStatements,false);
  for(const override of [{MYSQL_REMEDIATION_READONLY_APPROVED:''},{TEST_DB_HOST:'production.invalid'},
    {TEST_DB_NAME:'cosmetic'},{TEST_DB_PORT:'3306'},{TEST_DB_PORT:'65536'},{TEST_MYSQL_EXPECTED_SERVER_UUID:''}])
    assert.throws(()=>validateTarget({...env,...override}));
});
