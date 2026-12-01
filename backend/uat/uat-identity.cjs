'use strict';
// Shared UAT target identity. No driver, no dotenv, no I/O.
// Every guard (runtime pool, mysql2 adapter, bootstrap runner, seed) uses this single definition,
// so the expected target cannot drift between entry points.

const TARGET = Object.freeze({
  host: '127.0.0.1',          // Windows-side HAProxy listener (only accepted DB_HOST)
  port: 33387,                // Windows-side HAProxy port (only accepted DB_PORT)
  serverPort: 3306,           // @@port as reported by mysqld inside the container
  schema: 'cosmetic_e2e_uat_local',
  uuid: '1a863ff1-e5bd-11f1-8b94-4a6984db87e3',
  version: '8.4.13',
});

// The only client host approved for UAT accounts. Evidence: R1-HOST-EVIDENCE.json (2026-11-21T16:28:54Z UTC):
// USER() host 172.18.0.4 through 127.0.0.1:33387, @@skip_name_resolve=1 (IP matching, no reverse DNS).
// The proxy IP is IPAM-assigned (I1 deferred): if it changes, every guard refuses; a new R1 and approval are required.
const APPROVED_CLIENT_HOST = '172.18.0.4';

const SYSTEM_SCHEMAS =Object.freeze(['information_schema', 'mysql', 'performance_schema', 'sys']);
const FORBIDDEN_PORTS = Object.freeze([3306, 33386, 33307, 33321, 33322]); // production / Phase4 / P3 instances

// One round trip. USER() is the client host MySQL actually saw; CURRENT_USER() is the matched account row.
const IDENTITY_SQL =
  'SELECT DATABASE() AS db,@@server_uuid AS uuid,@@version AS version,@@port AS serverPort,' +
  'CURRENT_USER() AS account,USER() AS sessionUser,@@skip_name_resolve AS skipNameResolve,' +
  '@@foreign_key_checks AS fk';

const fail = (code) => Object.assign(new Error(code), { code });

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,62})(?:\.[a-z0-9](?:[a-z0-9-]{0,62}))*$/i;
const USER = /^uat_[a-z_]{1,28}$/;

// The client host is a reviewed literal: one exact IPv4 address or one exact host name, as returned by
// USER() in the approved read-only evidence step. Wildcards, netmasks, localhost and 127.0.0.1 are refused:
// through HAProxy, MySQL never sees the Windows loopback address.
function clientHost(value) {
  if (typeof value !== 'string' || /[%_/*\s]/.test(value)) throw fail('UAT_CLIENT_HOST_REJECTED');
  if (['localhost', '127.0.0.1', '::1'].includes(value.toLowerCase())) throw fail('UAT_CLIENT_HOST_REJECTED');
  if (!IPV4.test(value) && !HOSTNAME.test(value)) throw fail('UAT_CLIENT_HOST_REJECTED');
  return value;
}

function principal(user, host) {
  if (typeof user !== 'string' || !USER.test(user)) throw fail('UAT_ACCOUNT_REJECTED');
  const h = clientHost(host);
  return Object.freeze({ user, host: h, account: `${user}@${h}` });
}

// mode 'runtime': DATABASE() must be the UAT schema.
// mode 'bootstrap': DATABASE() may be NULL (schema absent) or the UAT schema after USE.
function check(row, expected, { mode = 'runtime' } = {}) {
  if (!row) throw fail('UAT_IDENTITY_MISMATCH');
  const dbOk = mode === 'bootstrap' ? row.db === null || row.db === TARGET.schema : row.db === TARGET.schema;
  if (
    !dbOk ||
    row.uuid !== TARGET.uuid ||
    row.version !== TARGET.version ||
    Number(row.serverPort) !== TARGET.serverPort ||
    row.account !== expected.account ||
    row.sessionUser !== expected.sessionUser ||
    Number(row.fk) !== 1
  )
    throw fail('UAT_IDENTITY_MISMATCH');
  return row;
}

async function verify(connection, expected, options) {
  let rows;
  try {
    [rows] = await connection.query(IDENTITY_SQL);
  } catch {
    throw fail('UAT_IDENTITY_QUERY_FAILED');
  }
  return check(Array.isArray(rows) ? rows[0] : undefined, expected, options);
}

// Environment check for runtime processes. Only exact literals are accepted; nothing is defaulted.
function runtimeConfig(env) {
  if (
    env.NODE_ENV !== 'test' ||
    env.UAT_RUN_MODE !== 'uat-local' ||
    env.DB_HOST !== TARGET.host ||
    env.DB_PORT !== String(TARGET.port) ||
    env.DB_NAME !== TARGET.schema ||
    env.UAT_DB_UUID !== TARGET.uuid ||
    env.UAT_DB_VERSION !== TARGET.version
  )
    throw fail('UAT_CONFIG_REJECTED');
  if (env.DB_USER !== 'uat_site_app' || typeof env.DB_PASSWORD !== 'string' || env.DB_PASSWORD.length < 24)
    throw fail('UAT_ACCOUNT_REJECTED');
  const p = principal(env.DB_USER, env.UAT_DB_CLIENT_HOST);
  if (p.host !== APPROVED_CLIENT_HOST) throw fail('UAT_CLIENT_HOST_NOT_APPROVED');
  return Object.freeze({
    expected: Object.freeze({ account: p.account, sessionUser: p.account }),
    driver: Object.freeze({
      host: TARGET.host,
      port: TARGET.port,
      database: TARGET.schema,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      multipleStatements: false,
      connectTimeout: 5000,
      connectionLimit: 4,
      waitForConnections: true,
      charset: 'utf8mb4',
      timezone: 'Z',
    }),
  });
}

// Statement control for runtime traffic. Not a SQL parser: it only refuses statement classes that can
// change target, session identity or escape the single-statement contract. MySQL grants are the real limit.
const ALLOWED_SET = [
  /^SET TRANSACTION ISOLATION LEVEL (?:READ COMMITTED|REPEATABLE READ)(?:\s*,\s*READ (?:ONLY|WRITE))?$/i,
  /^SET SESSION TRANSACTION READ ONLY$/i,
  /^SET SESSION time_zone='\+00:00'$/i,
];
function statementAllowed(sql) {
  if (typeof sql !== 'string') return false;
  const s = sql.trim();
  if (/;|\/\*!|\b(?:OUTFILE|DUMPFILE|LOAD_FILE|INFILE)\b/i.test(s)) return false;
  if (/^SET\b/i.test(s)) return ALLOWED_SET.some((r) => r.test(s));
  if (/^SHOW\b/i.test(s)) return /^SHOW (?:WARNINGS|GRANTS(?: FOR CURRENT_USER(?:\(\))?)?)$/i.test(s);
  if (!/^(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(s)) return false; // USE, CALL, PREPARE, DDL, GRANT, LOCK...
  return !/\b(?:CALL|PREPARE|EXECUTE\s+\w|DEALLOCATE)\b/i.test(s);
}

// Driver errors are passed on with their code (the application branches on ER_DUP_ENTRY, lock timeouts...)
// but without .sql/.values, which can carry interpolated parameters such as password hashes.
function sanitizeDriverError(e) {
  const out = new Error(typeof e?.sqlMessage === 'string' ? e.sqlMessage.slice(0, 300) : 'UAT_STATEMENT_FAILED');
  for (const k of ['code', 'errno', 'sqlState', 'fatal']) if (e && e[k] !== undefined) out[k] = e[k];
  return out;
}

module.exports = {
  TARGET,
  APPROVED_CLIENT_HOST,
  SYSTEM_SCHEMAS,
  FORBIDDEN_PORTS,
  IDENTITY_SQL,
  fail,
  clientHost,
  principal,
  check,
  verify,
  runtimeConfig,
  statementAllowed,
  sanitizeDriverError,
};
