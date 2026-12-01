'use strict';
// Deterministic generator for the cosmetic_v2 INITIAL SCHEMA BASELINE package. Writes files only.
//   node backend/tools/cosmetic-v2-baseline.cjs <path-to-accepted create-and-import.sql>
// Source: the structure-only dump accepted by the isolated Phase 4 runs (SHA-256 pinned below).
// Transform: new schema name, production DEFINER, test accounts/grants removed, reviewed least-privilege
// accounts added. Never emits DROP/TRUNCATE/DELETE/INSERT, IF NOT EXISTS, passwords or data rows.
// Existing output files are never overwritten with different content (STOP instead).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

const SOURCE_SHA256 = '18f0622cc83e0ac58cdc3f59efb5ef883a99c3599aa3d0738b29741ee3f103cc';
// Targets: 'production' (default, versioned output) or 'rehearsal' (Windows isolated MySQL, git-ignored output).
// The rehearsal schema must match server.js's NODE_ENV=test guard (cosmetic_e2e_*; loopback listener).
const TARGETS = {
  production: { VERSION: 'cosmetic_v2-baseline-4', AUDIT_VIEW: 'definer-function', LOCK_GRANTS: true, SCHEMA: 'cosmetic_v2', HOST: 'localhost', APP_HOST: '127.0.0.1', DEFINER: 'cosmetic_v2_definer', MALL: 'cosmetic_v2_mall', SITE: 'cosmetic_v2_app', OUT: path.join(__dirname, '../schema/cosmetic_v2') },
  rehearsal: { VERSION: 'cosmetic_v2-baseline-1+rehearsal', SCHEMA: 'cosmetic_e2e_v2_rehearsal', HOST: '127.0.0.1', DEFINER: 'cosmetic_v2r_definer', MALL: 'cosmetic_v2r_mall', SITE: 'cosmetic_v2r_app', OUT: path.join(__dirname, '../../.tmp/cosmetic_e2e_v2_rehearsal') },
  // Fresh-schema rehearsal of baseline-4: same configuration as production, new names (never reuses cosmetic_e2e_v2_rehearsal).
  rehearsal4: { VERSION: 'cosmetic_v2-baseline-4+rehearsal4', AUDIT_VIEW: 'definer-function', LOCK_GRANTS: true, REHEARSAL: true, SCHEMA: 'cosmetic_e2e_v2b4_rehearsal', HOST: 'localhost', APP_HOST: '127.0.0.1', DEFINER: 'cosmetic_v2b4_definer', MALL: 'cosmetic_v2b4_mall', SITE: 'cosmetic_v2b4_app', COMPARE_SCHEMA: 'cosmetic_e2e_v2_rehearsal', OUT: path.join(__dirname, '../../.tmp/cosmetic_e2e_v2b4_rehearsal') },
};
const TARGET_NAME = process.argv[3] || 'production';
if (!TARGETS[TARGET_NAME]) throw Error('STOP: unknown target ' + TARGET_NAME);
// HOST = locked trigger/view DEFINER host; APP_HOST = application accounts (local TCP; mysql2 does not use the socket).
const { VERSION, SCHEMA, HOST, DEFINER, MALL, SITE, OUT } = TARGETS[TARGET_NAME];
const APP_HOST = TARGETS[TARGET_NAME].APP_HOST || HOST;
// 'definer-function' (baseline-3, verified in rehearsal by apply-027-fix + startup-check + 910): the view reads
// trigger metadata through a SQL SECURITY DEFINER function, because inside a DEFINER *view* information_schema
// row visibility follows the INVOKER. 'information-schema' is the original form, kept so rehearsal stays byte-identical.
const AUDIT_VIEW = TARGETS[TARGET_NAME].AUDIT_VIEW || 'information-schema';
const ROUTINES = AUDIT_VIEW === 'definer-function' ? 1 : 0;
// baseline-4: privileges required ONLY so the site account's existing SELECT ... FOR UPDATE locking reads run
// (the code never UPDATEs these tables). Verified in rehearsal: refund continuation 6/6 and service schedule 9/9,
// site-account probes without ERROR 1142. Refund tables use the narrowest column grant that satisfied the lock check;
// order_items.id / commerce_refund_items.refund_id are FK-referenced identity columns (ON UPDATE RESTRICT), no money column.
const SITE_LOCK_GRANTS = TARGETS[TARGET_NAME].LOCK_GRANTS ? {
  order_items: 'UPDATE (`id`)', commerce_refund_items: 'UPDATE (`refund_id`)', service_schedule_resources: 'UPDATE' } : {};
const ACCEPTED_SCHEMA = 'cosmetic_e2e_p4_transaction_20261119', ACCEPTED_DEFINER = 'cosmetic_p4_tx_definer@127.0.0.1';
const OLD_DEFINER = '`cosmetic_p4_tx_definer`@`127.0.0.1`';
const EXPECT = { tables: 87, foreignKeys: 179, checks: 105, triggers: 55, views: 0 }; // views counted in the dump body
const VIEWS = 1; // + commerce_audit_trigger_metadata (migration 027, adapted to cosmetic_v2)
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const need = (ok, msg) => { if (!ok) throw Error('STOP: ' + msg); };

// Reviewed site (cosmetic_v2_app) writes, derived from SQL reachable from server.js (2026-11-20 review).
// Upserts (ON DUPLICATE KEY UPDATE) carry UPDATE. Deliberately NOT granted (mall account or closed paths):
//   points_redemption_orders INSERT (legacy single-SKU redemption is closed; checkout-v2 uses the mall account),
//   any points_mall_* write, products DELETE (pending review: legacy admin delete vs. SKU release boundary).
const SITE_WRITES = {
  articles: 'DELETE,INSERT,UPDATE', business_divisions: 'INSERT,UPDATE', cart_item: 'DELETE,INSERT,UPDATE', catalog_admin_audit: 'INSERT',
  commerce_admin_audit: 'INSERT', commerce_notifications: 'INSERT,UPDATE', commerce_order_terms: 'INSERT,UPDATE', commerce_refund_items: 'INSERT',
  commerce_refunds: 'INSERT,UPDATE', home_banners: 'DELETE,INSERT,UPDATE', line_binding_audit: 'INSERT', line_bindings: 'INSERT,UPDATE',
  line_link_requests: 'DELETE,INSERT,UPDATE', line_webhook_receipts: 'INSERT', member_address_defaults: 'DELETE,INSERT,UPDATE',
  member_address_requests: 'INSERT', member_addresses: 'DELETE,INSERT,UPDATE', member_email_change_requests: 'INSERT,UPDATE',
  member_mail_jobs: 'INSERT,UPDATE', member_notifications: 'INSERT,UPDATE', member_security_audit: 'INSERT', member_security_rates: 'INSERT,UPDATE',
  news: 'DELETE,INSERT,UPDATE', notification_attempts: 'INSERT,UPDATE', notification_mock_receipts: 'INSERT', notification_outbox: 'INSERT,UPDATE',
  order_items: 'INSERT', order_requests: 'INSERT,UPDATE', orders: 'INSERT,UPDATE', payments: 'INSERT,UPDATE', points_accounts: 'INSERT,UPDATE',
  points_admin_audit: 'INSERT', points_allocations: 'INSERT', points_lots: 'INSERT,UPDATE', points_redemption_items: 'INSERT,UPDATE',
  points_rules: 'INSERT,UPDATE', points_transactions: 'INSERT', product_categories: 'DELETE,INSERT,UPDATE', product_category_groups: 'DELETE,INSERT,UPDATE',
  product_content_templates: 'DELETE,INSERT', product_detail_images: 'DELETE,INSERT', product_families: 'INSERT,UPDATE', product_family_media: 'DELETE,INSERT',
  product_media_assets: 'INSERT,UPDATE', product_skin_types: 'DELETE,INSERT', products: 'INSERT,UPDATE', service_appointments: 'INSERT,UPDATE',
  service_booking_requests: 'INSERT,UPDATE', service_entitlements: 'INSERT,UPDATE', service_resource_qualifications: 'INSERT,UPDATE',
  service_schedule_resources: 'INSERT', service_schedule_rules: 'INSERT,UPDATE', service_schedule_slots: 'INSERT,UPDATE', shipments: 'INSERT,UPDATE',
  skin_analysis_records: 'INSERT', sku_inventory_movements: 'INSERT', users: 'INSERT,UPDATE',
};

function main() {
  const src = process.argv[2];
  need(src && fs.existsSync(src), 'source path required');
  const raw = fs.readFileSync(src);
  need(sha(raw) === SOURCE_SHA256, 'source SHA-256 mismatch ' + sha(raw));
  const text = raw.toString('utf8');
  need(!/^﻿/.test(text), 'unexpected BOM');
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => l.startsWith('-- MySQL dump')), end = lines.findIndex(l => l.startsWith('-- Dump completed'));
  need(start > 0 && end > start, 'dump boundaries not found');
  const sourceGrants = lines.slice(end + 1).filter(l => l.startsWith('GRANT '));
  const preamble = lines.slice(0, start);
  need(preamble.length === 4 && preamble[2].startsWith("CREATE USER 'cosmetic_p4_tx_definer'"), 'unexpected preamble');

  // --- schema body: keep the dump verbatim except the trigger DEFINER and the identifying host comment ---
  let body = lines.slice(start, end + 1).join('\n') + '\n';
  const definers = body.match(/DEFINER=`[^`]+`@`[^`]+`/g) || [];
  need(definers.length === EXPECT.triggers && definers.every(d => d === 'DEFINER=' + OLD_DEFINER), 'unexpected DEFINER set');
  body = body.split('DEFINER=' + OLD_DEFINER).join('DEFINER=`' + DEFINER + '`@`' + HOST + '`');
  body = body.replace(/^-- Host: .*$/m, '-- Host: (source structure accepted in isolated Phase 4; see MANIFEST.json)');
  const count = re => (body.match(re) || []).length;
  const tableNames = [...body.matchAll(/^CREATE TABLE `([a-z0-9_]+)`/gm)].map(m => m[1]);
  need(tableNames.length === EXPECT.tables, 'table count ' + tableNames.length);
  need(count(/^\s*CONSTRAINT `[^`]+` FOREIGN KEY/gm) === EXPECT.foreignKeys, 'FK count ' + count(/^\s*CONSTRAINT `[^`]+` FOREIGN KEY/gm));
  need(count(/^\s*CONSTRAINT `[^`]+` CHECK/gm) === EXPECT.checks, 'CHECK count ' + count(/^\s*CONSTRAINT `[^`]+` CHECK/gm));
  need(count(/\bTRIGGER `[a-z0-9_]+` (BEFORE|AFTER) /g) === EXPECT.triggers, 'trigger count');
  // Safety and portability checks.
  need(!/\b(DROP|TRUNCATE|DELETE\s+FROM|INSERT\s+INTO|REPLACE\s+INTO|LOCK\s+TABLES|IF\s+NOT\s+EXISTS)\b/i.test(body.replace(/'[^']*'/g, "''")), 'forbidden statement in body');
  need(!/CREATE\s+(ALGORITHM|VIEW|PROCEDURE|FUNCTION|EVENT)|SQL SECURITY/i.test(body), 'views/routines/events are not expected');
  need(!/cosmetic_e2e_p4|cosmetic_p4|cosmetic_phase4/.test(body), 'accepted-test identifiers remain in body');
  if (TARGET_NAME === 'production') need(!/cosmetic_e2e|127\.0\.0\.1/.test(body), 'test identifiers remain in production body');
  need(!/REFERENCES `[a-z0-9_]+`\.`/.test(body), 'cross-schema foreign key');
  for (const m of body.matchAll(/REFERENCES `([a-z0-9_]+)`/g)) need(tableNames.includes(m[1]), 'FK to unknown table ' + m[1]);
  for (const m of body.matchAll(/TRIGGER `[a-z0-9_]+` (?:BEFORE|AFTER) [A-Z]+ ON `([a-z0-9_]+)`/g)) need(tableNames.includes(m[1]), 'trigger on unknown table ' + m[1]);

  // --- grants retargeted from the accepted isolated accounts ---
  const parse = who => sourceGrants.filter(g => g.includes(`TO '${who}'@'127.0.0.1'`)).map(g => {
    const m = /^GRANT (.+) ON `[^`]+`\.`?([a-z0-9_]+)`? TO /.exec(g); need(m, 'grant parse ' + g); return [m[2], m[1]];
  });
  const definerGrants = parse('cosmetic_p4_tx_definer'), mallGrants = parse('cosmetic_p4_tx_app');
  need(definerGrants.length === 29 && mallGrants.length === 75, `grant counts ${definerGrants.length}/${mallGrants.length}`);
  for (const [t] of [...definerGrants, ...mallGrants]) need(tableNames.includes(t), 'grant on unknown table ' + t);
  for (const t of Object.keys(SITE_WRITES)) need(tableNames.includes(t), 'site grant on unknown table ' + t);
  const q = t => '`' + SCHEMA + '`.`' + t + '`', acct = a => `'${a}'@'${a === DEFINER ? HOST : APP_HOST}'`;
  const grant = (privs, t, who) => `GRANT ${privs} ON ${q(t)} TO ${acct(who)};`;
  // Mall: accepted set + shipments for fulfillment (verified in the isolated shipment acceptance).
  const mallMap = new Map();
  for (const [t, p] of mallGrants) for (const x of p.split(',').map(s => s.trim())) (mallMap.get(t) ?? mallMap.set(t, new Set()).get(t)).add(x);
  (mallMap.get('shipments') ?? mallMap.set('shipments', new Set()).get('shipments'));
  for (const p of ['SELECT', 'INSERT', 'UPDATE']) mallMap.get('shipments').add(p);
  const order = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRIGGER'];
  // Column privileges (e.g. UPDATE (`id`)) sort after the table-level ones; table-level order is unchanged.
  const rank = p => (p.includes('(') ? 100 : 0) + order.indexOf(p.split(' ')[0]);
  const fmt = set => [...set].sort((a, b) => rank(a) - rank(b)).join(', ');
  const siteMap = new Map([...tableNames, 'commerce_audit_trigger_metadata'].map(t => [t, new Set(['SELECT'])]));
  for (const [t, p] of Object.entries(SITE_WRITES)) for (const x of p.split(',')) siteMap.get(t).add(x);
  for (const [t, p] of Object.entries(SITE_LOCK_GRANTS)) { need(tableNames.includes(t), 'lock grant on unknown table ' + t); siteMap.get(t).add(p); }

  const header = (title, lines) => ['-- ' + VERSION + ' :: ' + title, ...lines.map(l => '-- ' + l), ''].join('\n');
  const files = {
    '010-database-and-definer.sql': header('create the new schema and the locked trigger DEFINER account', [
      'Run once, as a local DBA account allowed to create users (never through the application).',
      'Fails (and must STOP) if the schema or account already exists: no IF NOT EXISTS, no DROP.',
      'The locked DEFINER gets a MySQL-generated random password so validate_password accepts it; ACCOUNT LOCK means it never logs in.']) +
      `CREATE DATABASE \`${SCHEMA}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;\nCREATE USER ${acct(DEFINER)} IDENTIFIED BY RANDOM PASSWORD ACCOUNT LOCK;\n`,
    '020-schema.sql': header('87 tables, 179 FK, 105 CHECK, indexes, 55 triggers (accepted structure, verbatim)', [
      'Creating triggers with another DEFINER requires SET_ANY_DEFINER (or SET_USER_ID) for the executing DBA.',
      'Seven ledger triggers keep their original big5 client charset (ASCII-only bodies) for byte parity.']) +
      'USE `' + SCHEMA + '`;\n' + body,
    '030-definer-grants.sql': header('privileges used inside trigger bodies (definer is ACCOUNT LOCK)', []) +
      definerGrants.map(([t, p]) => grant(p, t, DEFINER)).join('\n') + '\n',
    '035-audit-metadata-view.sql': AUDIT_VIEW === 'definer-function'
      ? header('read-only trigger metadata view required by the commerce audit check (migration 027, definer-function form)', [
        'Inside a SQL SECURITY DEFINER view, information_schema row visibility follows the INVOKER, so the site account saw 0 rows.',
        'A SQL SECURITY DEFINER function runs in the locked definer context (its existing TRIGGER privilege on commerce_admin_audit).',
        'The site account keeps SELECT on the view only (no TRIGGER, no EXECUTE). The definer gains EXECUTE on this one function.',
        'Verified in rehearsal: apply-027-fix (7/7 after compare fix), startup-check 6/6, 910 triggerBody=0, audit triggers 2/2.',
        'With binary logging ON and log_bin_trust_function_creators=OFF the executing DBA needs SUPER (READS SQL DATA is declared).']) +
        `CREATE DEFINER=${acct(DEFINER)} FUNCTION ${q('commerce_audit_trigger_metadata_json')}()\n` +
        `  RETURNS JSON\n  READS SQL DATA\n  SQL SECURITY DEFINER\n` +
        `  COMMENT 'Read-only metadata of the append-only commerce_admin_audit triggers (027)'\n` +
        `  RETURN (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(\n` +
        `            'TRIGGER_SCHEMA', TRIGGER_SCHEMA, 'TRIGGER_NAME', TRIGGER_NAME, 'ACTION_TIMING', ACTION_TIMING,\n` +
        `            'EVENT_MANIPULATION', EVENT_MANIPULATION, 'EVENT_OBJECT_TABLE', EVENT_OBJECT_TABLE,\n` +
        `            'ACTION_ORIENTATION', ACTION_ORIENTATION, 'ACTION_STATEMENT', ACTION_STATEMENT)), JSON_ARRAY())\n` +
        `          FROM information_schema.TRIGGERS\n` +
        `          WHERE TRIGGER_SCHEMA = '${SCHEMA}' AND EVENT_OBJECT_TABLE = 'commerce_admin_audit');\n\n` +
        `GRANT EXECUTE ON FUNCTION ${q('commerce_audit_trigger_metadata_json')} TO ${acct(DEFINER)};\n\n` +
        `CREATE ALGORITHM=TEMPTABLE DEFINER=${acct(DEFINER)} SQL SECURITY DEFINER\n` +
        `VIEW ${q('commerce_audit_trigger_metadata')} AS\n` +
        `SELECT jt.TRIGGER_SCHEMA, jt.TRIGGER_NAME, jt.ACTION_TIMING, jt.EVENT_MANIPULATION,\n` +
        `       jt.EVENT_OBJECT_TABLE, jt.ACTION_ORIENTATION, jt.ACTION_STATEMENT\n` +
        `FROM JSON_TABLE(${q('commerce_audit_trigger_metadata_json')}(), '$[*]' COLUMNS(\n` +
        `  TRIGGER_SCHEMA VARCHAR(64) PATH '$.TRIGGER_SCHEMA', TRIGGER_NAME VARCHAR(64) PATH '$.TRIGGER_NAME',\n` +
        `  ACTION_TIMING VARCHAR(6) PATH '$.ACTION_TIMING', EVENT_MANIPULATION VARCHAR(6) PATH '$.EVENT_MANIPULATION',\n` +
        `  EVENT_OBJECT_TABLE VARCHAR(64) PATH '$.EVENT_OBJECT_TABLE', ACTION_ORIENTATION VARCHAR(3) PATH '$.ACTION_ORIENTATION',\n` +
        `  ACTION_STATEMENT LONGTEXT PATH '$.ACTION_STATEMENT')) AS jt;\n`
      : header('read-only trigger metadata view required by the commerce audit check (migration 027)', [
      'Lets the site account verify the append-only commerce_admin_audit triggers without the TRIGGER privilege.',
      'TEMPTABLE => not updatable. Runs as the locked definer, which holds SELECT, TRIGGER on commerce_admin_audit only.']) +
      `CREATE ALGORITHM=TEMPTABLE DEFINER=${acct(DEFINER)} SQL SECURITY DEFINER VIEW ${q('commerce_audit_trigger_metadata')} AS
` +
      `SELECT TRIGGER_SCHEMA, TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, EVENT_OBJECT_TABLE, ACTION_ORIENTATION, ACTION_STATEMENT
` +
      `FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='${SCHEMA}' AND EVENT_OBJECT_TABLE='commerce_admin_audit';
`,
    '040-application-accounts.sql': header('least-privilege application accounts; passwords are generated by MySQL and shown once', [
      MALL + ': POINTS_MALL_CHECKOUT_DB_USER (accepted checkout set + shipments).',
      SITE + ': DB_USER (reviewed site set; no DDL, TRIGGER, GRANT OPTION, no points_mall_* writes).',
      'Store the displayed random passwords in the server secret store; never in files, chat or logs.']) +
      `CREATE USER ${acct(MALL)} IDENTIFIED BY RANDOM PASSWORD;\nCREATE USER ${acct(SITE)} IDENTIFIED BY RANDOM PASSWORD;\n` +
      [...mallMap].sort(([a], [b]) => a.localeCompare(b)).map(([t, s]) => grant(fmt(s), t, MALL)).join('\n') + '\n' +
      [...siteMap].sort(([a], [b]) => a.localeCompare(b)).map(([t, s]) => grant(fmt(s), t, SITE)).join('\n') + '\n',
    '900-verify-readonly.sql': header('post-build verification; SELECT/SHOW only', [
      ...(ROUTINES ? [
        'Run as the DBA. Expected: tables 87, fk 179, checks 105, triggers 55, views 1, routines 1, crossFK 0, wrongDefiner 0,',
        'wrongRoutine 0, auditView 2. NOTE: auditView here is read by the DBA and is NOT proof for the site account;',
        'run 901-site-account-readonly.sql AS ' + SITE + ' (must return 2 audit rows and no TRIGGER/EXECUTE/DDL privilege).']
        : ['Expected: tables 87, fk 179, checks 105, triggers 55, views 1, routines 0, crossFK 0, wrongDefiner 0, auditView 2.']),
      'Compare trigger body hashes with the same query run on the accepted isolated schema.']) +
      `SET SESSION TRANSACTION READ ONLY;\nSELECT JSON_OBJECT(\n` +
      ` 'tables',(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='${SCHEMA}' AND TABLE_TYPE='BASE TABLE'),\n` +
      ` 'fk',(SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='${SCHEMA}' AND CONSTRAINT_TYPE='FOREIGN KEY'),\n` +
      ` 'checks',(SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='${SCHEMA}' AND CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES'),\n` +
      ` 'triggers',(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='${SCHEMA}'),\n` +
      ` 'views',(SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='${SCHEMA}'),\n` +
      ` 'auditView',(SELECT COUNT(*) FROM ${q('commerce_audit_trigger_metadata')}),
` +
      ` 'routines',(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='${SCHEMA}'),\n` +
      ` 'crossFK',(SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA='${SCHEMA}' AND REFERENCED_TABLE_SCHEMA IS NOT NULL AND REFERENCED_TABLE_SCHEMA<>'${SCHEMA}'),\n` +
      ` 'wrongDefiner',(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='${SCHEMA}' AND DEFINER<>'${DEFINER}@${HOST}'),\n` +
      (ROUTINES ? ` 'wrongRoutine',(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='${SCHEMA}' AND NOT (ROUTINE_NAME='commerce_audit_trigger_metadata_json' AND ROUTINE_TYPE='FUNCTION' AND DEFINER='${DEFINER}@${HOST}' AND SECURITY_TYPE='DEFINER' AND SQL_DATA_ACCESS='READS SQL DATA')),\n` +
        ` 'viewDefiner',(SELECT CONCAT(SECURITY_TYPE,' ',DEFINER) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='${SCHEMA}' AND TABLE_NAME='commerce_audit_trigger_metadata'),\n` : '') +
      ` 'rows',(SELECT COALESCE(SUM(TABLE_ROWS),0) FROM information_schema.TABLES WHERE TABLE_SCHEMA='${SCHEMA}')) AS summary;\n` +
      `SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,ACTION_TIMING,EVENT_MANIPULATION,SHA2(ACTION_STATEMENT,256) AS body_sha256\n` +
      ` FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='${SCHEMA}' ORDER BY TRIGGER_NAME;\n` +
      `SHOW GRANTS FOR ${acct(DEFINER)};\nSHOW GRANTS FOR ${acct(MALL)};\nSHOW GRANTS FOR ${acct(SITE)};\n`,
  };
  if (ROUTINES) {
    files['901-site-account-readonly.sql'] = header('run AS ' + SITE + ' (the site account), never as the DBA; SELECT/SHOW only', [
      'Expected auditRows 2 and auditRows text:',
      'commerce_audit_no_delete|BEFORE|DELETE|commerce_admin_audit|ROW;commerce_audit_no_update|BEFORE|UPDATE|commerce_admin_audit|ROW',
      'SHOW GRANTS must contain no TRIGGER, EXECUTE, ALTER, CREATE, DROP or GRANT OPTION privilege (check privilege words only, not table names).']) +
      `SET SESSION TRANSACTION READ ONLY;\nSELECT JSON_OBJECT('account',CURRENT_USER(),\n` +
      ` 'auditRows',(SELECT COUNT(*) FROM ${q('commerce_audit_trigger_metadata')}),\n` +
      ` 'auditRowsText',(SELECT GROUP_CONCAT(CONCAT_WS('|',TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_ORIENTATION) ORDER BY TRIGGER_NAME SEPARATOR ';') FROM ${q('commerce_audit_trigger_metadata')})) AS siteAccountCheck;\n` +
      `SHOW GRANTS;\n`;
  }
  if (TARGET_NAME === 'rehearsal' || TARGETS[TARGET_NAME].REHEARSAL) {
    if (TARGETS[TARGET_NAME].LOCK_GRANTS) {
      // Site-account locking-privilege probe that modifies no rows. A READ ONLY transaction rejects locking reads on
      // ordinary tables in MySQL 8.4, so each probe uses an ordinary read-write transaction (explicit READ WRITE, so a
      // session/global read-only default cannot turn it into a READ ONLY one), WHERE 1=0 (no row read, no row lock), ROLLBACK.
      // Run in its OWN mysql session, first, in batch mode without --force: the first error ends the client, the
      // connection closes and the server rolls the open transaction back (no lingering session or lock).
      // Each probe prints a marker only after its locking read succeeded; the caller requires all three markers.
      files['902-site-lock-probe.sql'] = header('run AS ' + SITE + ' in its own session; locking-privilege probe, modifies no rows', [
        'No INSERT/UPDATE/DELETE/DDL. Expected output: exactly the 3 lines probe902|<table>|ok; any ERROR (1142 = missing grant) stops the run.']) +
        'SET SESSION lock_wait_timeout = 5;\nSET SESSION innodb_lock_wait_timeout = 5;\n' +
        ['order_items', 'commerce_refund_items', 'service_schedule_resources'].map(t =>
          `START TRANSACTION READ WRITE;\nSELECT 1 FROM ${q(t)} WHERE 1=0 FOR UPDATE;\nROLLBACK;\nSELECT 'probe902|${t}|ok' AS probe;\n`).join('');
    }
    // One file for a single mysql batch run (stops on first error), plus a same-server comparison with the accepted schema.
    files['rehearsal-build.sql'] = ['010-database-and-definer.sql', '020-schema.sql', '030-definer-grants.sql', '035-audit-metadata-view.sql', '040-application-accounts.sql'].map(n => files[n]).join('\n');
    const A = ACCEPTED_SCHEMA, R = SCHEMA;
    const diff = (tbl, key, cols, extra = '') => `SELECT COUNT(*) FROM information_schema.${tbl} r LEFT JOIN information_schema.${tbl} a ON a.${key}='${A}' AND ${cols.map(c => 'BINARY a.' + c + '<=>BINARY r.' + c).join(' AND ')} WHERE r.${key}='${R}' AND a.${key} IS NULL${extra}`;
    files['910-compare-accepted-readonly.sql'] = header('same-server comparison with the accepted schema ' + A + '; SELECT only', [
      'Every *Body* count must be 0. definerOnly counts triggers whose body/timing/event/table are identical and only the DEFINER differs (environment name).']) +
      'SET SESSION TRANSACTION READ ONLY;\nSELECT JSON_OBJECT(\n' + [
      ` 'columnBody',(${diff('COLUMNS', 'TABLE_SCHEMA', ['TABLE_NAME', 'COLUMN_NAME', 'ORDINAL_POSITION', 'COLUMN_TYPE', 'IS_NULLABLE', 'COLUMN_DEFAULT', 'COLLATION_NAME', 'EXTRA', 'GENERATION_EXPRESSION'], " AND r.TABLE_NAME<>'commerce_audit_trigger_metadata'")})`,
      ` 'indexBody',(${diff('STATISTICS', 'TABLE_SCHEMA', ['TABLE_NAME', 'INDEX_NAME', 'SEQ_IN_INDEX', 'COLUMN_NAME', 'NON_UNIQUE', 'SUB_PART', 'EXPRESSION'])})`,
      ` 'checkBody',(${diff('CHECK_CONSTRAINTS', 'CONSTRAINT_SCHEMA', ['CONSTRAINT_NAME', 'CHECK_CLAUSE'])})`,
      ` 'fkBody',(${diff('REFERENTIAL_CONSTRAINTS', 'CONSTRAINT_SCHEMA', ['CONSTRAINT_NAME', 'TABLE_NAME', 'REFERENCED_TABLE_NAME', 'UPDATE_RULE', 'DELETE_RULE'])})`,
      ` 'triggerBody',(${diff('TRIGGERS', 'TRIGGER_SCHEMA', ['TRIGGER_NAME', 'EVENT_OBJECT_TABLE', 'ACTION_TIMING', 'EVENT_MANIPULATION', 'ACTION_STATEMENT', 'SQL_MODE', 'CHARACTER_SET_CLIENT'])})`,
      ` 'triggerDefinerOnly',(SELECT COUNT(*) FROM information_schema.TRIGGERS r JOIN information_schema.TRIGGERS a ON a.TRIGGER_SCHEMA='${A}' AND a.TRIGGER_NAME=r.TRIGGER_NAME AND BINARY a.ACTION_STATEMENT=BINARY r.ACTION_STATEMENT WHERE r.TRIGGER_SCHEMA='${R}' AND a.DEFINER='${ACCEPTED_DEFINER}' AND r.DEFINER='${DEFINER}@${HOST}')`,
      ` 'acceptedNotInRehearsal',(SELECT COUNT(*) FROM information_schema.TABLES a LEFT JOIN information_schema.TABLES r ON r.TABLE_SCHEMA='${R}' AND r.TABLE_NAME=a.TABLE_NAME WHERE a.TABLE_SCHEMA='${A}' AND r.TABLE_NAME IS NULL)`,
      ` 'acceptedTriggersNotInRehearsal',(SELECT COUNT(*) FROM information_schema.TRIGGERS a LEFT JOIN information_schema.TRIGGERS r ON r.TRIGGER_SCHEMA='${R}' AND r.TRIGGER_NAME=a.TRIGGER_NAME WHERE a.TRIGGER_SCHEMA='${A}' AND r.TRIGGER_NAME IS NULL)`,
      ].join(',\n') + ') AS comparison;\n';
  }
  if (TARGETS[TARGET_NAME].COMPARE_SCHEMA) {
    // Fresh baseline-4 build vs the live, patched first rehearsal (027 definer-function + 3 lock grants applied by hand).
    // Routine/view bodies embed the schema name, so the old schema name is replaced before comparing. SELECT only.
    const P = TARGETS[TARGET_NAME].COMPARE_SCHEMA, R = SCHEMA;
    const both = (tbl, key, cols) => `SELECT COUNT(*) FROM information_schema.${tbl} r LEFT JOIN information_schema.${tbl} a ON a.${key}='${P}' AND ${cols.map(c => 'BINARY a.' + c + '<=>BINARY r.' + c).join(' AND ')} WHERE r.${key}='${R}' AND a.${key} IS NULL`;
    const back = (tbl, key, name) => `SELECT COUNT(*) FROM information_schema.${tbl} a LEFT JOIN information_schema.${tbl} r ON r.${key}='${R}' AND r.${name}=a.${name} WHERE a.${key}='${P}' AND r.${name} IS NULL`;
    const rp = c => `REPLACE(a.${c},'${P}','${R}')`;
    files['911-compare-first-rehearsal-readonly.sql'] = header('same-server comparison with the patched first rehearsal ' + P + '; SELECT only, run as the DBA', [
      'Every value must be 0, except triggerDefinerOnly (expected 55: identical triggers, DEFINER name differs) and definerExpected (expected 57 = 55 triggers + 1 view + 1 function).']) +
      'SET SESSION TRANSACTION READ ONLY;\nSELECT JSON_OBJECT(\n' + [
      ` 'columnBody',(${both('COLUMNS', 'TABLE_SCHEMA', ['TABLE_NAME', 'COLUMN_NAME', 'ORDINAL_POSITION', 'COLUMN_TYPE', 'IS_NULLABLE', 'COLUMN_DEFAULT', 'COLLATION_NAME', 'EXTRA', 'GENERATION_EXPRESSION'])})`,
      ` 'indexBody',(${both('STATISTICS', 'TABLE_SCHEMA', ['TABLE_NAME', 'INDEX_NAME', 'SEQ_IN_INDEX', 'COLUMN_NAME', 'NON_UNIQUE', 'SUB_PART', 'EXPRESSION'])})`,
      ` 'checkBody',(${both('CHECK_CONSTRAINTS', 'CONSTRAINT_SCHEMA', ['CONSTRAINT_NAME', 'CHECK_CLAUSE'])})`,
      ` 'fkBody',(${both('REFERENTIAL_CONSTRAINTS', 'CONSTRAINT_SCHEMA', ['CONSTRAINT_NAME', 'TABLE_NAME', 'REFERENCED_TABLE_NAME', 'UPDATE_RULE', 'DELETE_RULE'])})`,
      ` 'triggerBody',(${both('TRIGGERS', 'TRIGGER_SCHEMA', ['TRIGGER_NAME', 'EVENT_OBJECT_TABLE', 'ACTION_TIMING', 'EVENT_MANIPULATION', 'ACTION_ORDER', 'ACTION_STATEMENT', 'SQL_MODE', 'CHARACTER_SET_CLIENT'])})`,
      ` 'triggerDefinerOnly',(SELECT COUNT(*) FROM information_schema.TRIGGERS r JOIN information_schema.TRIGGERS a ON a.TRIGGER_SCHEMA='${P}' AND a.TRIGGER_NAME=r.TRIGGER_NAME AND BINARY a.ACTION_STATEMENT=BINARY r.ACTION_STATEMENT AND BINARY a.DEFINER<>BINARY r.DEFINER WHERE r.TRIGGER_SCHEMA='${R}')`,
      ` 'routineBody',(SELECT COUNT(*) FROM information_schema.ROUTINES r LEFT JOIN information_schema.ROUTINES a ON a.ROUTINE_SCHEMA='${P}' AND a.ROUTINE_NAME=r.ROUTINE_NAME AND a.ROUTINE_TYPE=r.ROUTINE_TYPE AND BINARY ${rp('ROUTINE_DEFINITION')}=BINARY r.ROUTINE_DEFINITION AND a.SECURITY_TYPE=r.SECURITY_TYPE AND a.SQL_DATA_ACCESS=r.SQL_DATA_ACCESS AND a.IS_DETERMINISTIC=r.IS_DETERMINISTIC AND a.DTD_IDENTIFIER=r.DTD_IDENTIFIER AND a.SQL_MODE=r.SQL_MODE WHERE r.ROUTINE_SCHEMA='${R}' AND a.ROUTINE_NAME IS NULL)`,
      ` 'viewBody',(SELECT COUNT(*) FROM information_schema.VIEWS r LEFT JOIN information_schema.VIEWS a ON a.TABLE_SCHEMA='${P}' AND a.TABLE_NAME=r.TABLE_NAME AND BINARY ${rp('VIEW_DEFINITION')}=BINARY r.VIEW_DEFINITION AND a.SECURITY_TYPE=r.SECURITY_TYPE AND a.CHECK_OPTION=r.CHECK_OPTION AND a.IS_UPDATABLE=r.IS_UPDATABLE WHERE r.TABLE_SCHEMA='${R}' AND a.TABLE_NAME IS NULL)`,
      ` 'firstNotInFresh',(${back('TABLES', 'TABLE_SCHEMA', 'TABLE_NAME')})`,
      ` 'firstTriggersNotInFresh',(${back('TRIGGERS', 'TRIGGER_SCHEMA', 'TRIGGER_NAME')})`,
      ` 'firstRoutinesNotInFresh',(${back('ROUTINES', 'ROUTINE_SCHEMA', 'ROUTINE_NAME')})`,
      ` 'definerExpected',((SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='${R}' AND DEFINER='${DEFINER}@${HOST}')+(SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='${R}' AND DEFINER='${DEFINER}@${HOST}')+(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='${R}' AND DEFINER='${DEFINER}@${HOST}'))`,
      ` 'oldNameInFreshBodies',((SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='${R}' AND ROUTINE_DEFINITION LIKE '%cosmetic_e2e_v2_rehearsal%')+(SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='${R}' AND VIEW_DEFINITION LIKE '%cosmetic_e2e_v2_rehearsal%'))`
      ].join(',\n') + ') AS comparison;\n';
  }
  for (const [name, content] of Object.entries(files)) {
    // Scan executable SQL only (comment lines excluded); string literals blanked.
    const sql = content.split('\n').filter(l => !l.startsWith('--')).join('\n').replace(/'[^']*'/g, "''");
    const offending = sql.match(/\b(DROP|TRUNCATE|DELETE\s+FROM|INSERT\s+INTO|REPLACE\s+INTO|IF\s+NOT\s+EXISTS|WITH\s+GRANT\s+OPTION)\b|IDENTIFIED BY '/i);
    need(!offending, 'forbidden token in ' + name + ': ' + offending);
  }
  const manifest = { version: VERSION, schema: SCHEMA, host: HOST, ...(APP_HOST !== HOST ? { appHost: APP_HOST, hostNote: 'Final app host pending Ubuntu read-only check (skip_name_resolve, socket).' } : {}), source: { file: 'create-and-import.sql (accepted isolated Phase 4 structure)', sha256: SOURCE_SHA256 },
    expect: { ...EXPECT, views: VIEWS, routines: ROUTINES, crossForeignKeys: 0, dataRows: 0 }, accounts: { definer: DEFINER + ' (ACCOUNT LOCK)', mall: MALL, site: SITE },
    grants: { definer: definerGrants.length, mallTables: mallMap.size, siteTables: siteMap.size, siteWriteTables: Object.keys(SITE_WRITES).length, ...(TARGETS[TARGET_NAME].LOCK_GRANTS ? { siteLockGrants: SITE_LOCK_GRANTS } : {}) },
    order: Object.keys(files), excludedFromSite: TARGETS[TARGET_NAME].LOCK_GRANTS
      ? ['points_redemption_orders INSERT', 'points_mall_* writes', 'products DELETE (physical delete disabled: PRODUCT_DELETE_DISABLED)',
        'table-level UPDATE on order_items / commerce_refund_items (column-level only, for FOR UPDATE)', 'TRIGGER / EXECUTE / DDL / GRANT OPTION']
      : ['points_redemption_orders INSERT', 'points_mall_* writes', 'products DELETE (pending review)'],
    notes: ['Initial baseline; later changes ship as versioned migrations on top of this baseline.',
      '037 refund-case structures exist (accepted schema) but no 037 route is mounted.',
      'No data rows, synthetic members, orders, points, products, calendars or passwords are included.',
      ...(ROUTINES ? ['027 audit view uses the definer-function form (rehearsal-verified); the definer gains EXECUTE on that function only.',
        'Post-build: 900 as the DBA, then 901 as the site account (auditRows=2, no TRIGGER/EXECUTE/DDL).'] : [])],
    files: Object.fromEntries(Object.entries(files).map(([n, c]) => [n, sha(Buffer.from(c, 'utf8'))])) };
  fs.mkdirSync(OUT, { recursive: true });
  const write = (name, content) => {
    const f = path.join(OUT, name);
    if (fs.existsSync(f)) { need(fs.readFileSync(f, 'utf8') === content, name + ' exists with different content; not overwriting'); return; }
    fs.writeFileSync(f, content, { flag: 'wx' });
  };
  for (const [n, c] of Object.entries(files)) write(n, c);
  write('MANIFEST.json', JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify({ version: VERSION, files: manifest.files, manifest: sha(Buffer.from(JSON.stringify(manifest, null, 2) + '\n')) }, null, 2));
}
main();
