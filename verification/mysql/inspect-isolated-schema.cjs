'use strict';
// Prepared for a future explicitly authorized ISOLATED instance. No dotenv, provisioning or DDL.
function validateTarget(env) {
  if (env.MYSQL_REMEDIATION_READONLY_APPROVED !== 'isolated-read-only') throw Error('APPROVAL_REQUIRED');
  if (env.TEST_DB_HOST !== '127.0.0.1' || !/^cosmetic_e2e_[a-z0-9_]{8,80}$/.test(env.TEST_DB_NAME || '') ||
      !/^\d{2,5}$/.test(env.TEST_DB_PORT || '') || Number(env.TEST_DB_PORT) === 3306 ||
      Number(env.TEST_DB_PORT) < 1024 || Number(env.TEST_DB_PORT) > 65535 ||
      !/^[a-zA-Z0-9_]{1,32}$/.test(env.TEST_DB_USER || '') || !env.TEST_DB_PASSWORD ||
      !/^[a-f0-9-]{36}$/i.test(env.TEST_MYSQL_EXPECTED_SERVER_UUID || '')) throw Error('TARGET_GUARD');
  return { host: env.TEST_DB_HOST, port: Number(env.TEST_DB_PORT), user: env.TEST_DB_USER,
    password: env.TEST_DB_PASSWORD, database: env.TEST_DB_NAME, connectTimeout: 3000, multipleStatements: false };
}
async function main(env = process.env) {
  let config;
  try { config = validateTarget(env); }
  catch { console.log('NOT TESTED: explicit isolated-instance approval and target identity required'); return 2; }
  let c;
  try {
    c = await require('../../backend/node_modules/mysql2/promise').createConnection(config);
    const [[identity]] = await c.query('SELECT DATABASE() AS db,@@server_uuid AS uuid,VERSION() AS version');
    if (identity.db !== env.TEST_DB_NAME || identity.uuid !== env.TEST_MYSQL_EXPECTED_SERVER_UUID) throw Error('IDENTITY');
    await c.query('SET TRANSACTION READ ONLY'); await c.beginTransaction();
    await require('../../backend/services/shipment-schema').assertShipmentSchema(c);
    await require('../../backend/services/sku-points-schema').schema(c);
    await c.rollback();
    console.log(JSON.stringify({ scope:'isolated-read-only-schema-contracts', status:'PASS',
      writesExecuted:false, businessTransactions:'NOT TESTED', ddlRecovery:'NOT TESTED' }));
    return 0;
  } catch {
    console.log('FAIL: isolated schema/connection contract; raw SQL errors and credentials withheld'); return 1;
  } finally { if (c) await c.end().catch(()=>{}); }
}
module.exports = { validateTarget, main };
if (require.main === module) main().then(code=>{process.exitCode=code;});
