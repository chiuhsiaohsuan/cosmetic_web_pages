'use strict';
// One-time empty-schema initializer. No application server, mailer or LINE imports.
const fs = require('node:fs');
const path = require('node:path');
const DB = 'cosmetic_test_member_20261022_64c9ab31';
const UUID = 'ec5a8106-cc6d-11f1-9085-bcfce7f2591c';
const RO = 'mem_ro_64c9ab31', APP = 'mem_app_64c9ab31';
const root = path.resolve(__dirname, '..');
const tables = 'users products cart_item orders order_items payments shipments order_requests line_bindings line_link_requests notification_outbox line_binding_audit notification_attempts line_webhook_receipts notification_mock_receipts notification_send_reservations member_email_change_requests member_security_rates member_security_audit member_mail_jobs member_addresses member_address_defaults member_address_requests'.split(' ');
const rights = {
  users: ['SELECT', 'INSERT'], products: ['SELECT'], cart_item: ['SELECT', 'DELETE'],
  orders: ['SELECT', 'INSERT'], order_items: ['SELECT', 'INSERT'],
  order_requests: ['SELECT', 'INSERT', 'UPDATE'],
  member_addresses: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  member_address_defaults: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  member_address_requests: ['SELECT', 'INSERT'],
  member_email_change_requests: ['SELECT', 'INSERT', 'UPDATE'],
  member_security_rates: ['SELECT', 'INSERT', 'UPDATE'],
  member_security_audit: ['INSERT'], member_mail_jobs: ['SELECT', 'INSERT', 'UPDATE'],
};
const updates = { users: ['name', 'phone', 'email', 'email_verified_at', 'password', 'reset_token', 'reset_token_expiry', 'auth_version'], products: ['stock'] };
const SQL = Object.freeze({
  disable: 'SET GLOBAL super_read_only=OFF', restore: 'SET GLOBAL super_read_only=ON',
  readonly: 'SELECT @@read_only ro,@@super_read_only sro',
  createDatabase: `CREATE DATABASE ${DB} CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`,
  createReadonly: `CREATE USER '${RO}'@'127.0.0.1' IDENTIFIED BY ?`,
  createApp: `CREATE USER '${APP}'@'127.0.0.1' IDENTIFIED BY ?`,
});
const normalize = value => String(value).replace(/\r\n/g, '\n').trimEnd();
function splitSQL(source) {
  let delimiter = ';', buffer = '', statements = [];
  for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^\s*--/.test(line)) continue;
    if (/^DELIMITER /.test(line)) {
      if (buffer.trim()) throw Error('sql_delimiter_buffer');
      delimiter = line.slice(10).trim(); continue;
    }
    buffer += line + '\n';
    if (buffer.trimEnd().endsWith(delimiter)) {
      const sql = buffer.trimEnd().slice(0, -delimiter.length).trim();
      if (sql) statements.push(sql);
      buffer = '';
    }
  }
  if (buffer.trim()) throw Error('unterminated_sql');
  return statements;
}
function plan() {
  const sources = ['backend/test/member-fixture.proposed.sql',
    ...['001_shipments.sql', '003_payment_method.sql', '004_line_outbox.sql',
      '005_line_claim_send_finalize.sql', '006_line_friendship.sql',
      '007_member_identity.proposed.sql', '008_member_addresses.proposed.sql'].map(n => 'backend/migrations/' + n)];
  const scripts = sources.map(file => ({ file, text: fs.readFileSync(path.join(root, file), 'utf8') }));
  const grants = tables.map(t => `GRANT SELECT ON ${DB}.${t} TO '${RO}'@'127.0.0.1'`);
  for (const [table, privileges] of Object.entries(rights))
    grants.push(`GRANT ${privileges.join(',')} ON ${DB}.${table} TO '${APP}'@'127.0.0.1'`);
  for (const [table, columns] of Object.entries(updates))
    grants.push(`GRANT UPDATE (${columns.join(',')}) ON ${DB}.${table} TO '${APP}'@'127.0.0.1'`);
  return { scripts, grants };
}
function renderPreview(p = plan()) {
  return [
    '-- PREVIEW ONLY. NO CONNECTION. No data rows or feature flags changed.',
    '-- read_only remains ON. The following instance-wide SET requires explicit initialization approval.',
    SQL.disable + ';', SQL.createDatabase + ';', `USE ${DB};`,
    ...p.scripts.map(s => `\n-- SOURCE ${s.file}\n${s.text}`),
    '-- Parameterized by the initializer; ? is never a literal password or a mysql CLI command.',
    SQL.createReadonly + ';', SQL.createApp + ';',
    ...p.grants.map(s => s + ';'),
    '-- FINALLY: attempted once even after failure; no reconnect or DDL replay.',
    SQL.restore + ';', SQL.readonly + ';',
    '-- Lost restoration acknowledgement/readback: READ_ONLY_RESTORE_UNVERIFIED, never PASS.',
  ].join('\n') + '\n';
}
async function initialize(input, mysql) {
  let c, ro, app, stage = 'credentials', partial = false, restore = false, result;
  try {
    if (!input || typeof input.admin !== 'string' || !input.admin || typeof input.adminPassword !== 'string' ||
        [input.ro, input.app].some(p => typeof p !== 'string' || p.length < 24) || input.ro === input.app)
      throw Error('invalid_credentials');
    const p = plan(), scripts = p.scripts.map(s => ({ file: s.file, statements: splitSQL(s.text) }));
    stage = 'preview_consistency';
    const reviewed = renderPreview(p);
    if (typeof input.reviewedPreview !== 'string' || normalize(input.reviewedPreview) !== normalize(reviewed) ||
        normalize(fs.readFileSync(path.join(__dirname, 'MEMBER_SYNTHETIC_DDL.preview.sql'), 'utf8')) !== normalize(reviewed))
      throw Error('preview_changed_stop_before_connection');
    if (scripts[0].statements.length !== 6) throw Error('base_schema_mismatch');
    stage = 'identity';
    c = await mysql.createConnection({ host: '127.0.0.1', port: 33307, user: input.admin,
      password: input.adminPassword, connectTimeout: 5000, multipleStatements: false });
    const [[s]] = await c.query('SELECT VERSION() version,@@server_uuid uuid,@@datadir datadir,@@port port,@@bind_address bind_address,@@read_only ro,@@super_read_only sro,@@event_scheduler scheduler,@@general_log general_log,@@slow_query_log slow_log');
    if (s.version !== '8.4.11' || s.uuid !== UUID || Number(s.port) !== 33307 || s.bind_address !== '127.0.0.1' ||
        !Number(s.ro) || !Number(s.sro) || s.scheduler !== 'OFF' || Number(s.general_log) || Number(s.slow_log) ||
        fs.realpathSync(s.datadir).replace(/[\\/]+$/, '').toLowerCase() !== fs.realpathSync(path.join(root, 'tmp/mysql8-p3/data')).toLowerCase())
      throw Error('identity_or_readonly_mismatch');
    stage = 'collision';
    const [dbs] = await c.query('SELECT SCHEMA_NAME FROM information_schema.schemata WHERE SCHEMA_NAME=?', [DB]);
    const [accounts] = await c.query('SELECT User,Host FROM mysql.user WHERE User IN (?,?)', [RO, APP]);
    if (dbs.length || accounts.length) throw Error('target_collision');
    // Keep read_only ON: only the privileged administrator can execute DDL.
    // Record restoration intent BEFORE the request: a lost SET acknowledgement is unknown.
    stage = 'super_read_only_off'; restore = true;
    await c.query(SQL.disable);
    const [[enabled]] = await c.query(SQL.readonly);
    if (Number(enabled.ro) !== 1 || Number(enabled.sro) !== 0) throw Error('readonly_state_changed');
    stage = 'database'; partial = true;
    await c.query(SQL.createDatabase);
    await c.changeUser({ database: DB });
    for (const script of scripts) {
      for (let i = 0; i < script.statements.length; i++) {
        stage = script.file + ':' + (i + 1);
        await c.query(script.statements[i]);
      }
    }
    stage = 'zero_schema';
    await require('../backend/services/line-push-schema').assertLineSchema(c.query.bind(c));
    const [actual] = await c.query('SELECT table_name AS name,engine AS engine FROM information_schema.tables WHERE table_schema=?', [DB]);
    if (actual.length !== tables.length || actual.some(t => !tables.includes(t.name) || t.engine !== 'InnoDB'))
      throw Object.assign(Error('table_schema_mismatch'), { code: 'MEMBER_TABLE_SCHEMA_MISMATCH' });
    const counts = {};
    for (const t of tables) {
      const [[row]] = await c.query('SELECT COUNT(*) n FROM `' + t + '`');
      counts[t] = Number(row.n); if (counts[t] !== 0) throw Object.assign(Error('unexpected_data'), { code: 'MEMBER_INITIAL_DATA_NOT_EMPTY' });
    }
    stage = 'accounts';
    await c.query(SQL.createReadonly, [input.ro]);
    await c.query(SQL.createApp, [input.app]);
    stage = 'grants'; for (const sql of p.grants) await c.query(sql);
    stage = 'account_verify';
    for (const [user, password] of [[RO, input.ro], [APP, input.app]]) {
      const connection = await mysql.createConnection({ host: '127.0.0.1', port: 33307, user, password, database: DB, connectTimeout: 5000 });
      if (user === RO) ro = connection; else app = connection;
      const [[identity]] = await connection.query('SELECT CURRENT_USER() account,CURRENT_ROLE() roles');
      if (identity.account !== user + '@127.0.0.1' || identity.roles !== 'NONE') throw Error('account_identity_mismatch');
      const grantee = `'${user}'@'127.0.0.1'`;
      const [global] = await c.query('SELECT privilege_type p FROM information_schema.user_privileges WHERE grantee=?', [grantee]);
      const [schema] = await c.query('SELECT privilege_type p FROM information_schema.schema_privileges WHERE grantee=?', [grantee]);
      if (global.some(r => r.p !== 'USAGE') || schema.length) throw Error('excess_privileges');
      const [tp] = await c.query('SELECT table_schema db,table_name t,privilege_type p,is_grantable g FROM information_schema.table_privileges WHERE grantee=?', [grantee]);
      const expected = user === RO ? tables.flatMap(t => [`${t}:SELECT`]) : Object.entries(rights).flatMap(([t, ps]) => ps.map(p => `${t}:${p}`));
      const actualRights = tp.map(r => `${r.t}:${r.p}`).sort();
      if (tp.some(r => r.db !== DB || r.g !== 'NO') || JSON.stringify(actualRights) !== JSON.stringify(expected.sort())) throw Error('table_grants_mismatch');
      const [cp] = await c.query('SELECT table_schema db,table_name t,column_name c,privilege_type p,is_grantable g FROM information_schema.column_privileges WHERE grantee=?', [grantee]);
      const expectedColumns = user === RO ? [] : Object.entries(updates).flatMap(([t, cs]) => cs.map(n => `${t}:${n}:UPDATE`));
      if (cp.some(r => r.db !== DB || r.g !== 'NO') || JSON.stringify(cp.map(r => `${r.t}:${r.c}:${r.p}`).sort()) !== JSON.stringify(expectedColumns.sort())) throw Error('column_grants_mismatch');
    }
    result = { status: 'PASS', database: DB, tableCount: tables.length, counts, accountsVerified: true };
  } catch (e) {
    result = { status: 'FAIL', failedStage: stage, errorClass: /^[A-Z0-9_]+$/.test(e.code || '') ? e.code : 'initialization_stopped', partialArtifactsMayExist: partial };
  } finally {
    if (restore) {
      try {
        await c.query({ sql: SQL.restore, timeout: 10000 });
        const [[state]] = await c.query({ sql: SQL.readonly, timeout: 10000 });
        if (Number(state.ro) !== 1 || Number(state.sro) !== 1) throw Error('restore_verification_failed');
        result.readOnlyRestored = true;
      } catch {
        result = { ...result, status: 'READ_ONLY_RESTORE_UNVERIFIED', errorClass: 'READ_ONLY_RESTORE_UNVERIFIED',
          failedStage: 'restore_readonly', previousStatus: result.status, previousFailedStage: result.failedStage || null,
          previousErrorClass: result.errorClass || null, readOnlyRestored: false, manualReadOnlyCheckRequired: true,
          partialArtifactsMayExist: partial };
      }
    }
    // Restore first. Do not let graceful socket shutdown block the restore or summary.
    // destroy() does not reconnect or issue rollback/cleanup SQL.
    for (const connection of [ro, app, c]) { try { connection?.destroy(); } catch {} }
    if (input) input.adminPassword = input.ro = input.app = input.reviewedPreview = null;
  }
  return { ...result, automaticRetry: false, automaticCleanup: false, lineApiCalled: false, mailSent: false };
}
// Account completion is a separate path: it never calls initialize(), executes
// migrations, creates a database/table, or repairs a partially existing account.
function accountPlan() {
  const text = fs.readFileSync(path.join(__dirname, 'MEMBER_SYNTHETIC_DDL.preview.sql'), 'utf8');
  if (normalize(text) !== normalize(renderPreview())) throw Object.assign(Error('preview mismatch'), { code: 'PREVIEW_MISMATCH' });
  const statements = splitSQL(text);
  const creates = statements.filter(s => /^CREATE USER /.test(s));
  const grants = statements.filter(s => /^GRANT /.test(s));
  if (JSON.stringify(creates) !== JSON.stringify([SQL.createReadonly, SQL.createApp]) ||
      JSON.stringify(grants) !== JSON.stringify(plan().grants))
    throw Object.assign(Error('account permission source mismatch'), { code: 'ACCOUNT_PREVIEW_MISMATCH' });
  // Execution uses the statements extracted from the approved SQL file.
  return { creates, grants };
}
function renderAccountsPreview() {
  const p = accountPlan();
  return ['-- ACCOUNT COMPLETION ONLY. Authority: MEMBER_SYNTHETIC_DDL.preview.sql.',
    '-- No database/table creation, migrations, row writes, password reset or account deletion.',
    '-- Instance-wide super_read_only change only after approval and exclusive administrator operation.',
    SQL.disable + ';', ...p.creates.map(s => s + ';'), ...p.grants.map(s => s + ';'),
    '-- FINALLY, including failure; no reconnect/retry/cleanup:', SQL.restore + ';', SQL.readonly + ';',
    '-- Password placeholders are bound from secure interactive input, never printed.',
  ].join('\n') + '\n';
}
const memberColumns = {
  users: { id:'int',email:'varchar(254)',email_canonical:'varchar(254)',email_verified_at:'datetime(3)',auth_version:'int unsigned',reset_token:'varchar(64)',reset_token_expiry:'datetime(3)' },
  orders: { receiver_county:'varchar(12)',receiver_district:'varchar(12)',receiver_postal_code:'char(3)',receiver_address_detail:'varchar(150)',receiver_address_data_version:'varchar(64)',paid_at:'datetime',shipped_at:'datetime',completed_at:'datetime',customer_received_at:'datetime',cancelled_at:'datetime',cancel_reason:'text',payment_method:"enum('bank_transfer','cash_on_delivery')" },
  payments: { confirmed_at:'datetime' }, line_bindings: { friendship_confirmed_at:'datetime(3)' },
  member_addresses: { id:'bigint unsigned',user_id:'int',recipient_name:'varchar(50)',phone:'varchar(24)',county:'varchar(12)',district:'varchar(12)',address_detail:'varchar(150)',postal_code:'char(3)',address_data_version:'varchar(64)',version:'bigint unsigned',created_at:'datetime(3)',updated_at:'datetime(3)' },
  member_address_defaults: { user_id:'int',address_id:'bigint unsigned' },
  member_address_requests: { user_id:'int',request_key:'varchar(100)',payload_hash:'char(64)',result_json:'json',created_at:'datetime(3)' },
  member_email_change_requests: { id:'char(36)',user_id:'int',purpose:"enum('email_change')",previous_email:'varchar(254)',new_email_canonical:'varchar(254)',code_hmac:'char(64)',auth_version:'int unsigned',failed_attempts:'smallint unsigned',expires_at:'datetime(3)',resend_after:'datetime(3)',reauthenticated_at:'datetime(3)',consumed_at:'datetime(3)',invalidated_at:'datetime(3)',created_at:'datetime(3)' },
  member_security_rates: { scope_hash:'char(64)',window_start:'datetime(3)',attempts:'int unsigned' },
  member_security_audit: { id:'bigint unsigned',user_id:'int',action:'varchar(60)',reference_id:'char(36)',created_at:'datetime(3)' },
  member_mail_jobs: { id:'char(36)',user_id:'int',event_key:'varchar(100)',kind:"enum('email_change_code','email_changed_notice')",challenge_id:'char(36)',payload_cipher:'text',status:"enum('queued','processing','sent','suppressed','uncertain')",created_at:'datetime(3)' },
  shipments: { id:'bigint unsigned',order_id:'int',carrier_name:'varchar(200)',carrier_code:'varchar(200)',tracking_number:'varchar(200)',tracking_url:'varchar(2048)',logistics_status:"enum('待交寄','運送中','配送中','已送達','配送異常','退回')",shipped_at:'datetime',delivered_at:'datetime',status_updated_at:'datetime',source:"enum('manual','integration')",created_at:'datetime',updated_at:'datetime' },
  order_requests: { scope:'varchar(100)',request_key:'varchar(100)',payload_hash:'char(64)',result_json:'json',created_at:'datetime' },
  line_link_requests: { state_hash:'char(64)',user_id:'int',session_hash:'char(64)',nonce:'varchar(64)',code_verifier:'varchar(128)',expected_version:'char(36)',expires_at:'datetime(3)',consumed_at:'datetime(3)',created_at:'datetime(3)' },
  line_binding_audit: { id:'bigint unsigned',user_id:'bigint',binding_version:'char(36)',action:'varchar(30)',consent_version:'varchar(40)',created_at:'datetime(3)' },
  line_webhook_receipts: { event_id:'varchar(100)',received_at:'datetime(3)' },
  notification_mock_receipts: { retry_key:'char(36)',request_hash:'char(64)',request_id:'char(36)',created_at:'datetime(3)' },
};
const memberKeys = {
  users:['id','email_canonical'],member_addresses:['id','user_id,id'],member_address_defaults:['user_id'],
  member_address_requests:['user_id,request_key'],member_email_change_requests:['id'],
  member_security_rates:['scope_hash,window_start'],member_security_audit:['id'],member_mail_jobs:['id','event_key'],
  order_requests:['scope,request_key'],line_bindings:['line_user_id'],
};
const migrationIndexes = {
  shipments:['order_id,id','tracking_number'], orders:['user_id,created_at'], cart_item:['user_id,product_id'],order_items:['order_id'],
  line_link_requests:['expires_at','user_id'],notification_outbox:['status,available_at,id','status,lease_until','user_id,status'],
  line_binding_audit:['user_id,created_at'],notification_attempts:['outbox_id,id'],
  member_email_change_requests:['user_id,created_at,id','expires_at'],member_security_audit:['user_id,created_at'],member_mail_jobs:['status,created_at'],
};
function validateAccountSchema(s,{validateCounts=true}={}) {
  const errors = [...(s.line.errors || [])];
  if (!s.line.ready) errors.push('line_schema_not_ready');
  if (s.tables.length !== tables.length || s.tables.some(t => !tables.includes(t.name) || t.engine !== 'InnoDB')) errors.push('table_set_or_engine');
  const column = (t,n) => s.columns.find(c => c.t === t && c.n === n);
  for (const [t,cs] of Object.entries(memberColumns)) for (const [n,type] of Object.entries(cs))
    if (column(t,n)?.type?.toLowerCase() !== type) errors.push(`column:${t}.${n}`);
  const canon = column('users','email_canonical');
  if (column('users','email')?.nullable !== 'NO' || canon?.collation !== 'utf8mb4_bin' || !canon?.extra?.includes('STORED GENERATED') ||
      canon?.expression?.replace(/[`\s]/g,'').toLowerCase() !== 'lower(trim(email))' || column('users','auth_version')?.nullable !== 'NO' || String(column('users','auth_version')?.default_value) !== '0') errors.push('email_identity_attributes');
  function index(t,cols,unique,primary=false) {
    const groups = new Map();
    for (const row of s.indexes.filter(i => i.t === t && (!unique || Number(i.non_unique) === 0) && (!primary || i.name==='PRIMARY'))) {
      if (!groups.has(row.name)) groups.set(row.name,[]); groups.get(row.name).push(row);
    }
    return [...groups.values()].some(rs => rs.every(r => r.sub_part == null) && rs.sort((a,b) => a.position-b.position).map(r => r.n).join(',') === cols);
  }
  for (const [t,keys] of Object.entries(memberKeys)) for (const key of keys) if (!index(t,key,true)) errors.push(`unique:${t}.${key}`);
  for (const [t,key] of Object.entries({users:'id',products:'id',cart_item:'id',orders:'id',order_items:'id',payments:'id',shipments:'id',order_requests:'scope,request_key',member_addresses:'id',member_address_defaults:'user_id',member_address_requests:'user_id,request_key',member_email_change_requests:'id',member_security_rates:'scope_hash,window_start',member_security_audit:'id',member_mail_jobs:'id',line_link_requests:'state_hash',line_webhook_receipts:'event_id',notification_mock_receipts:'retry_key'}))
    if (!index(t,key,true,true)) errors.push(`primary:${t}`);
  for (const [t,keys] of Object.entries(migrationIndexes)) for (const key of keys) if (!index(t,key,false)) errors.push(`index:${t}.${key}`);
  const fks = [['shipments','order_id','orders','id'],['line_bindings','user_id','users','id'],['line_link_requests','user_id','users','id'],['notification_outbox','order_id','orders','id'],['notification_outbox','user_id','users','id'],
    ...['member_addresses','member_address_requests','member_email_change_requests','member_security_audit','member_mail_jobs'].map(t => [t,'user_id','users','id']),
    ['member_mail_jobs','challenge_id','member_email_change_requests','id']];
  for (const [t,n,ref,rn] of fks) if (!s.foreignKeys.some(f => f.t === t && f.n === n && f.ref === ref && f.rn === rn && ['RESTRICT','NO ACTION'].includes(f.delete_rule))) errors.push(`foreign_key:${t}.${n}`);
  const defaults = s.foreignKeys.filter(f => f.t === 'member_address_defaults').sort((a,b) => a.position-b.position);
  if (defaults.length !== 2 || defaults[0].constraint_name !== defaults[1].constraint_name ||
      defaults.map(f => `${f.n}:${f.ref}.${f.rn}`).join(',') !== 'user_id:member_addresses.user_id,address_id:member_addresses.id' ||
      defaults.some(f => !['RESTRICT','NO ACTION'].includes(f.delete_rule))) errors.push('default_owner_composite_fk');
  const checks = s.checks.map(c => [c.t,c.clause.replace(/[`()\s]/g,'').toLowerCase()]);
  if (!checks.some(([t,c]) => t === 'users' && c === 'emailisnotnullandchar_lengthtrimemail>0')) errors.push('email_nonblank_check');
  if (!checks.some(([t,c]) => t === 'member_addresses' && c === 'version>0')) errors.push('address_version_check');
  if (validateCounts && (Object.keys(s.counts).length !== tables.length || Object.values(s.counts).some(n => n !== 0))) errors.push('nonempty_initial_data');
  return errors;
}
async function readAccountSchema(q,{countTables=tables,db=DB}={}) {
  const DB = db;
  const [ts] = await q('SELECT table_name AS name,engine AS engine FROM information_schema.tables WHERE table_schema=? ORDER BY table_name',[DB]);
  const [columns] = await q('SELECT table_name AS t,column_name AS n,column_type AS type,is_nullable AS nullable,collation_name AS collation,extra AS extra,generation_expression AS expression,column_default AS default_value FROM information_schema.columns WHERE table_schema=? ORDER BY table_name,ordinal_position',[DB]);
  const [indexes] = await q('SELECT table_name AS t,index_name AS name,non_unique AS non_unique,column_name AS n,seq_in_index AS position,sub_part AS sub_part FROM information_schema.statistics WHERE table_schema=? ORDER BY table_name,index_name,seq_in_index',[DB]);
  const [foreignKeys] = await q('SELECT k.table_name AS t,k.constraint_name AS constraint_name,k.column_name AS n,k.referenced_table_name AS ref,k.referenced_column_name AS rn,k.ordinal_position AS position,r.delete_rule AS delete_rule FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints r ON r.constraint_schema=k.constraint_schema AND r.constraint_name=k.constraint_name AND r.table_name=k.table_name WHERE k.table_schema=? ORDER BY k.table_name,k.constraint_name,k.ordinal_position',[DB]);
  const [checks] = await q('SELECT t.table_name AS t,c.check_clause AS clause FROM information_schema.table_constraints t JOIN information_schema.check_constraints c ON c.constraint_schema=t.constraint_schema AND c.constraint_name=t.constraint_name WHERE t.table_schema=? AND t.constraint_type=\'CHECK\' ORDER BY t.table_name,t.constraint_name',[DB]);
  const line = await require('../backend/services/line-push-schema').inspectLineSchema((sql,args) => q(sql.replaceAll('DATABASE()', `'${DB}'`),args));
  const counts = {};
  if (ts.length === tables.length && ts.every(t => tables.includes(t.name) && t.engine === 'InnoDB'))
    for (const t of countTables) {
      if (!tables.includes(t)) throw Error('Unknown schema count table');
      const [[r]] = await q(`SELECT COUNT(*) AS n FROM ${DB}.${t}`); counts[t] = Number(r.n);
    }
  return { tables:ts,columns,indexes,foreignKeys,checks,line,counts };
}
async function accountPrivileges(q,account) {
  const grantee = `'${account.user}'@'${account.host}'`;
  const result = {};
  for (const [kind,source,fields] of [['global','user_privileges','privilege_type AS privilege,is_grantable AS grantable'],['schema','schema_privileges','table_schema AS db,privilege_type AS privilege,is_grantable AS grantable'],['table','table_privileges','table_schema AS db,table_name AS name,privilege_type AS privilege,is_grantable AS grantable'],['column','column_privileges','table_schema AS db,table_name AS name,column_name AS column_name,privilege_type AS privilege,is_grantable AS grantable']])
    [result[kind]] = await q(`SELECT ${fields} FROM information_schema.${source} WHERE grantee=? ORDER BY 1,2`,[grantee]);
  [result.routine] = await q('SELECT Db AS db,Routine_name AS name,Proc_priv AS privilege FROM mysql.procs_priv WHERE User=? AND Host=? ORDER BY Db,Routine_name',[account.user,account.host]);
  const [roles] = await q('SELECT FROM_USER AS role_user,FROM_HOST AS role_host,WITH_ADMIN_OPTION AS admin_option FROM mysql.role_edges WHERE TO_USER=? AND TO_HOST=? ORDER BY FROM_USER,FROM_HOST',[account.user,account.host]);
  return { ...account,...result,roles };
}
function expectedAccountRights(p,user) {
  const expected = [];
  for (const sql of p.grants) {
    const m = /^GRANT ([A-Z,]+)(?: \(([^)]+)\))? ON (\w+)\.(\w+) TO '([^']+)'@'127\.0\.0\.1'$/.exec(sql);
    if (!m || m[3] !== DB) throw Object.assign(Error('permission preview invalid'),{code:'ACCOUNT_PREVIEW_MISMATCH'});
    if (m[5] === user) for (const privilege of m[1].split(','))
      for (const column of m[2] ? m[2].split(',') : ['']) expected.push(`${DB}.${m[4]}:${column}:${privilege}`);
  }
  return expected.sort();
}
function privilegeDifferences(actual,p) {
  const expected = expectedAccountRights(p,actual.user);
  const current = [...actual.table.map(r => `${r.db}.${r.name}::${r.privilege}`),...actual.column.map(r => `${r.db}.${r.name}:${r.column_name}:${r.privilege}`)].sort();
  return { missing:expected.filter(x => !current.includes(x)),extra:current.filter(x => !expected.includes(x)),
    forbidden: actual.host !== '127.0.0.1' || actual.global.some(r => r.privilege !== 'USAGE' || r.grantable !== 'NO') || actual.schema.length>0 || actual.routine.length>0 || actual.roles.length>0 || [...actual.table,...actual.column].some(r => r.grantable !== 'NO') };
}
async function completeAccounts(input,mysql,{apply=false,inspectSchema=readAccountSchema}={}) {
  let c,stage='credentials',restore=false,partial=false,result,accounts=[],schemaErrors=[];
  const connections=[];
  const fail=(ok,code) => { if (!ok) throw Object.assign(Error(code),{code}); };
  try {
    fail(input && typeof input.admin === 'string' && input.admin && typeof input.adminPassword === 'string','INVALID_CREDENTIALS');
    const p=accountPlan();
    if (apply) {
      fail(input.exclusiveAdminConfirmed === true,'EXCLUSIVE_ADMIN_REQUIRED');
      fail([input.ro,input.app].every(x => typeof x === 'string' && x.length>=24) && input.ro!==input.app,'INVALID_NEW_PASSWORDS');
      fail(normalize(input.reviewedPreview)===normalize(renderAccountsPreview()),'ACCOUNT_PREVIEW_MISMATCH');
    }
    stage='identity';
    c=await mysql.createConnection({host:'127.0.0.1',port:33307,user:input.admin,password:input.adminPassword,connectTimeout:5000,multipleStatements:false});
    const q=(sql,args) => { if (!/^SELECT\s/i.test(sql)) throw Error('readonly_query_required'); return c.query({sql,timeout:10000},args); };
    const [[s]]=await q('SELECT VERSION() AS version,@@server_uuid AS uuid,@@datadir AS datadir,@@port AS port,@@bind_address AS bind_address,@@read_only AS ro,@@super_read_only AS sro,@@event_scheduler AS scheduler,@@general_log AS general_log,@@slow_query_log AS slow_log');
    fail(s.version==='8.4.11' && s.uuid===UUID && Number(s.port)===33307 && s.bind_address==='127.0.0.1' && Number(s.ro)===1 && Number(s.sro)===1 && s.scheduler==='OFF' && !Number(s.general_log) && !Number(s.slow_log) &&
      fs.realpathSync(s.datadir).replace(/[\\/]+$/,'').toLowerCase()===fs.realpathSync(path.join(root,'tmp/mysql8-p3/data')).toLowerCase(),'IDENTITY_OR_READONLY_MISMATCH');
    stage='database';
    const [dbs]=await q('SELECT SCHEMA_NAME AS name FROM information_schema.schemata WHERE SCHEMA_NAME=?',[DB]);
    fail(dbs.length===1,'MEMBER_DATABASE_MISSING');
    stage='schema';
    const before=await inspectSchema(q); schemaErrors=validateAccountSchema(before);
    fail(schemaErrors.length===0,'MEMBER_SCHEMA_NOT_READY');
    stage='account_existence';
    const [existing]=await q('SELECT User AS user,Host AS host FROM mysql.user WHERE User IN (?,?) ORDER BY User,Host',[RO,APP]);
    for (const account of existing) { const actual=await accountPrivileges(q,account); accounts.push({...actual,differences:privilegeDifferences(actual,p)}); }
    fail(existing.length===0,'ACCOUNT_ALREADY_EXISTS_STOP');
    const [[busy]]=await q("SELECT (SELECT COUNT(*) FROM information_schema.processlist WHERE ID<>CONNECTION_ID() AND COMMAND NOT IN ('Sleep','Daemon'))+(SELECT COUNT(*) FROM information_schema.innodb_trx WHERE trx_mysql_thread_id<>CONNECTION_ID()) AS n");
    fail(Number(busy.n)===0,'OTHER_DATABASE_ACTIVITY_STOP');
    const collations=Object.fromEntries(before.columns.filter(r => r.t==='users' && ['email','email_canonical'].includes(r.n)).map(r => [r.n,r.collation]));
    if (!apply) {
      const [[finalState]]=await q(SQL.readonly);fail(Number(finalState.ro)===1 && Number(finalState.sro)===1,'READONLY_STATE_CHANGED');
      result={status:'PASS',mode:'account_preflight',database:DB,tableCount:tables.length,zeroDataConfirmed:true,accounts:[],collations,readOnlyConfirmed:true};
    }
    else {
      stage='super_read_only_off'; restore=true;
      await c.query({sql:SQL.disable,timeout:10000});
      const [[state]]=await q(SQL.readonly); fail(Number(state.ro)===1 && Number(state.sro)===0,'READONLY_STATE_CHANGED');
      stage='accounts';partial=true;
      await c.query({sql:p.creates[0],timeout:10000},[input.ro]);
      await c.query({sql:p.creates[1],timeout:10000},[input.app]);
      stage='grants';for (const sql of p.grants) await c.query({sql,timeout:10000});
      stage='account_verify';
      for (const [user,password] of [[RO,input.ro],[APP,input.app]]) {
        const connection=await mysql.createConnection({host:'127.0.0.1',port:33307,user,password,database:DB,connectTimeout:5000,multipleStatements:false});connections.push(connection);
        const [[who]]=await connection.query({sql:'SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS roles',timeout:10000});
        fail(who.account===user+'@127.0.0.1' && who.roles==='NONE','ACCOUNT_LOGIN_IDENTITY_MISMATCH');
        const actual=await accountPrivileges(q,{user,host:'127.0.0.1'}),diff=privilegeDifferences(actual,p);
        fail(!diff.forbidden && !diff.missing.length && !diff.extra.length,'ACCOUNT_PRIVILEGES_MISMATCH');
      }
      stage='schema_unchanged';
      const after=await inspectSchema(q);fail(JSON.stringify(before)===JSON.stringify(after),'MEMBER_SCHEMA_OR_DATA_CHANGED');
      result={status:'PASS',mode:'account_completion',database:DB,accountsVerified:true,schemaUnchanged:true,zeroDataConfirmed:true,collations};
    }
  } catch(e) { result={status:'FAIL',failedStage:stage,errorClass:/^[A-Z0-9_]+$/.test(e.code||'')?e.code:'account_operation_stopped',partialArtifactsMayExist:partial,accounts,schemaErrors}; }
  finally {
    if (restore) try {
      await c.query({sql:SQL.restore,timeout:10000});const [[s]]=await c.query({sql:SQL.readonly,timeout:10000});
      if (Number(s.ro)!==1 || Number(s.sro)!==1) throw Error('restore mismatch'); result.readOnlyRestored=true;
    } catch { result={...result,status:'READ_ONLY_RESTORE_UNVERIFIED',errorClass:'READ_ONLY_RESTORE_UNVERIFIED',previousFailedStage:result.failedStage||null,failedStage:'restore_readonly',readOnlyRestored:false,manualReadOnlyCheckRequired:true,partialArtifactsMayExist:partial}; }
    for (const connection of [...connections,c]) try { connection?.destroy(); } catch {}
    if (input) input.adminPassword=input.ro=input.app=input.reviewedPreview=null;
  }
  return {...result,automaticRetry:false,automaticCleanup:false,lineApiCalled:false,mailSent:false};
}
if (require.main === module) {
  if (process.argv[2] === '--preview') process.stdout.write(renderPreview());
  else if (process.argv[2] === '--accounts-preview') process.stdout.write(renderAccountsPreview());
  else if (['--initialize','--account-preflight','--complete-accounts'].includes(process.argv[2])) {
    let text = '';
    process.stdin.setEncoding('utf8'); process.stdin.on('data', s => { text += s; });
    process.stdin.on('end', async () => {
      try {
        const input = JSON.parse(text); text = '';
        const mysql=require('../backend/node_modules/mysql2/promise');
        const result = process.argv[2]==='--initialize' ? await initialize(input,mysql) : await completeAccounts(input,mysql,{apply:process.argv[2]==='--complete-accounts'});
        console.log(JSON.stringify(result)); if (result.status !== 'PASS') process.exitCode = 1;
      } catch { console.log('{"status":"FAIL","errorClass":"input_or_capture_unknown","automaticRetry":false}'); process.exitCode = 1; }
    });
  } else { console.error('Use --preview or explicit --initialize'); process.exitCode = 1; }
}
module.exports = { splitSQL, plan, renderPreview, initialize, SQL, DB, RO, APP, tables,
  accountPlan,renderAccountsPreview,completeAccounts,readAccountSchema,validateAccountSchema,memberColumns,memberKeys,migrationIndexes,
  accountPrivileges,privilegeDifferences };
