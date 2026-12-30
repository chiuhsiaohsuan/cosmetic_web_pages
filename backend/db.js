const mysql = require('mysql2');
require('dotenv').config({ path: process.env.COSMETIC_ENV_FILE || '.env' });
const UAT_SCHEMA = 'cosmetic_e2e_uat_local';
const uatTarget = process.env.DB_PORT === '33387' || process.env.DB_NAME === UAT_SCHEMA;
if (process.env.UAT_RUN_MODE === 'uat-local' || uatTarget) {
  // UAT only: refuse a plain pool to the UAT target. Every checkout is verified server side
  // (UUID, version, @@port, DATABASE(), CURRENT_USER(), USER()) and fails closed.
  if (process.env.UAT_RUN_MODE !== 'uat-local') throw Error('UAT target requires the UAT launcher (UAT_RUN_MODE=uat-local)');
  module.exports = require('./uat/uat-mysql2-adapter.cjs').createUatPool({ env: process.env, createPool: mysql.createPool });
} else {
  module.exports = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    connectionLimit: 10,
    waitForConnections: true,
    connectTimeout: 5000,
    charset: 'utf8mb4',
    ...require('./services/mysql-loopback-auth').loopbackAuthOptions(process.env.DB_HOST),
  });
}
