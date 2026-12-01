'use strict';
// PRODUCTION READ-ONLY inventory for points mall checkout-v2 go-live.
//   node backend/tools/points-mall-prod-inventory.cjs --check
// Prompts for host/port/database/account and a hidden password (memory only; never read from .env).
// Run it with the PLANNED DEDICATED CHECKOUT ACCOUNT so the grant section reflects that account.
// Refuses root. READ ONLY session + READ ONLY transaction, verified before any query; always ROLLBACK.
// No DDL, DML, GRANT, migration or lock-taking statement is ever sent. Output JSON has no secrets.
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline/promises');
const mysql = require('mysql2/promise');
const Production = require('../services/points-mall-checkout-production');
const Read = require('../services/points-mall-mysql-read-store');
const Policy = require('../services/points-mall-policy');

const SHIPMENTS = ['id', 'order_id', 'carrier_name', 'carrier_code', 'tracking_number', 'tracking_url', 'logistics_status',
  'source', 'status_updated_at', 'status_updated_at_basis', 'shipped_at', 'shipped_at_basis'];
// Same least-privilege set the isolated runs used (cosmetic_p4_tx_app), plus shipments for fulfillment.
const GRANTS = (() => {
  const g = {};
  const add = (p, ts) => { for (const t of ts) (g[t] ??= new Set()).add(p); };
  add('SELECT', ['users', 'orders', 'order_items', 'payments', 'products', 'product_families', 'product_categories', 'product_category_groups',
    'business_divisions', 'product_media_assets', 'points_redemption_items', 'points_redemption_orders', 'points_accounts', 'points_lots',
    'points_transactions', 'points_allocations', 'points_rules', 'order_requests', 'sku_inventory_movements', 'commerce_order_terms',
    'commerce_refunds', 'commerce_admin_audit', 'points_mall_calendar_approvals', 'points_mall_calendar_selection_events',
    'points_mall_calendar_selections', 'points_mall_calendar_versions', 'points_mall_calendar_years', 'points_mall_cancellation_lots',
    'points_mall_cancellations', 'points_mall_debt_settlements', 'points_mall_fulfillment', 'points_mall_hold_release_events',
    'points_mall_payment_calendar_snapshots', 'points_mall_payment_events', 'points_mall_point_hold_lots', 'points_mall_point_holds',
    'points_mall_refund_case_resolutions', 'points_mall_refund_debt_parts', 'points_mall_refund_debt_sources', 'points_mall_refund_evaluations',
    'points_mall_refund_hold_corrections', 'points_mall_refund_hold_impacts', 'points_mall_refund_reconciliation_cases',
    'points_mall_refund_substitutes', 'points_mall_release_allocation_reversals', 'points_mall_release_expiries',
    'points_mall_release_reconciliation_cases', 'points_mall_shipping_receipts', 'points_mall_stock_holds', 'shipments']);
  add('INSERT', ['orders', 'order_items', 'payments', 'points_redemption_orders', 'points_accounts', 'points_transactions', 'points_allocations',
    'order_requests', 'sku_inventory_movements', 'commerce_admin_audit', 'points_mall_point_holds', 'points_mall_point_hold_lots',
    'points_mall_stock_holds', 'points_mall_hold_release_events', 'points_mall_release_expiries', 'points_mall_payment_calendar_snapshots',
    'points_mall_payment_events', 'shipments']);
  add('UPDATE', ['orders', 'payments', 'products', 'points_accounts', 'points_lots', 'points_redemption_orders', 'points_mall_point_holds',
    'points_mall_stock_holds', 'order_requests', 'shipments']);
  return g;
})();
// name:table from the accepted isolated schema (55). Visibility in information_schema.TRIGGERS requires the
// TRIGGER privilege on that table, which the least-privilege checkout account intentionally lacks.
const TRIGGERS = (
  "commerce_audit_no_update:commerce_admin_audit commerce_audit_no_delete:commerce_admin_audit trg_points_mall_payment_report_insert_guard:payments trg_points_mall_payment_report_pin:payments " +
  "trg_points_mall_payment_report_no_delete:payments trg_points_audit_no_update:points_admin_audit trg_points_audit_no_delete:points_admin_audit trg_points_alloc_no_update:points_allocations " +
  "trg_points_alloc_no_delete:points_allocations trg_points_lot_pin:points_lots trg_mall_calendar_approval_no_update:points_mall_calendar_approvals trg_mall_calendar_approval_no_delete:points_mall_calendar_approvals " +
  "trg_mall_calendar_event_no_update:points_mall_calendar_selection_events trg_mall_calendar_event_no_delete:points_mall_calendar_selection_events trg_mall_calendar_version_no_update:points_mall_calendar_versions trg_mall_calendar_version_no_delete:points_mall_calendar_versions " +
  "trg_mall_debt_settlement_no_update:points_mall_debt_settlements trg_mall_debt_settlement_no_delete:points_mall_debt_settlements trg_mall_release_event_no_update:points_mall_hold_release_events trg_mall_release_event_no_delete:points_mall_hold_release_events " +
  "trg_points_mall_calendar_snapshot_no_update:points_mall_payment_calendar_snapshots trg_points_mall_calendar_snapshot_no_delete:points_mall_payment_calendar_snapshots trg_points_mall_payment_event_no_update:points_mall_payment_events trg_points_mall_payment_event_no_delete:points_mall_payment_events " +
  "trg_mall_point_hold_lot_no_update:points_mall_point_hold_lots trg_mall_point_hold_lot_no_delete:points_mall_point_hold_lots trg_mall_point_hold_transition:points_mall_point_holds trg_mall_point_hold_no_delete:points_mall_point_holds " +
  "trg_mall_refund_case_resolution_no_update:points_mall_refund_case_resolutions trg_mall_refund_case_resolution_no_delete:points_mall_refund_case_resolutions trg_mall_debt_part_no_update:points_mall_refund_debt_parts trg_mall_debt_part_no_delete:points_mall_refund_debt_parts " +
  "trg_mall_refund_debt_source_no_update:points_mall_refund_debt_sources trg_mall_refund_debt_source_no_delete:points_mall_refund_debt_sources trg_mall_refund_evaluation_no_update:points_mall_refund_evaluations trg_mall_refund_evaluation_no_delete:points_mall_refund_evaluations " +
  "trg_mall_correction_no_update:points_mall_refund_hold_corrections trg_mall_correction_no_delete:points_mall_refund_hold_corrections trg_mall_refund_impact_no_update:points_mall_refund_hold_impacts trg_mall_refund_impact_no_delete:points_mall_refund_hold_impacts " +
  "trg_mall_refund_case_no_update:points_mall_refund_reconciliation_cases trg_mall_refund_case_no_delete:points_mall_refund_reconciliation_cases trg_mall_refund_substitute_no_update:points_mall_refund_substitutes trg_mall_refund_substitute_no_delete:points_mall_refund_substitutes " +
  "trg_mall_release_reversal_no_update:points_mall_release_allocation_reversals trg_mall_release_reversal_no_delete:points_mall_release_allocation_reversals trg_mall_release_expiry_no_update:points_mall_release_expiries trg_mall_release_expiry_no_delete:points_mall_release_expiries " +
  "trg_mall_release_case_no_update:points_mall_release_reconciliation_cases trg_mall_release_case_no_delete:points_mall_release_reconciliation_cases trg_mall_stock_hold_transition:points_mall_stock_holds trg_mall_stock_hold_no_delete:points_mall_stock_holds " +
  "trg_points_redemption_bind_debit:points_redemption_orders trg_points_txn_no_update:points_transactions trg_points_txn_no_delete:points_transactions ").trim().split(' ').map(x => { const [name, table] = x.split(':'); return { name, table }; });

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--check') throw Error('Explicit --check required; no connection attempted');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const host = (await rl.question('DB host: ')).trim(), port = Number((await rl.question('DB port [3306]: ')).trim() || 3306);
  const database = (await rl.question('DB name: ')).trim(), user = (await rl.question('Planned dedicated checkout account: ')).trim();
  rl.close();
  if (!host || !database || !user || /^root$/i.test(user)) throw Error('Host, database and a non-root account are required');
  let password = await require('../services/terminal-password')(`${user} password (hidden, memory only): `);
  const c = await mysql.createConnection({ host, port, database, user, password, multipleStatements: false, connectTimeout: 5000,
    supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, timezone: 'Z' });
  password = null;
  const out = { checkedAt: new Date().toISOString(), blockers: [], unverified: [] };
  const block = (area, detail) => out.blockers.push({ area, detail });
  try {
    await c.query('SET SESSION TRANSACTION READ ONLY'); await c.query('START TRANSACTION READ ONLY');
    const [[ro]] = await c.query('SELECT @@SESSION.transaction_read_only AS ro');
    if (Number(ro.ro) !== 1) throw Error('READ_ONLY_REQUIRED');
    const [[id]] = await c.query("SELECT DATABASE() AS db,CURRENT_USER() AS account,@@server_uuid AS uuid,@@version AS version,@@foreign_key_checks AS fk,DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%dT%H:%i:%s.%fZ') AS utcNow");
    if (/^root@/i.test(id.account)) throw Error('Refusing to inventory as root');
    out.identity = { db: id.db, account: id.account, serverUuid: id.uuid, version: id.version, foreignKeyChecks: Number(id.fk) };

    // 1. Schema (038 + 028 shipments columns) and triggers.
    const need = { ...Production.REQUIRED, shipments: SHIPMENTS };
    const [cols] = await c.query('SELECT TABLE_NAME AS t,COLUMN_NAME AS col FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()');
    const have = new Map(); for (const r of cols) (have.get(r.t) ?? have.set(r.t, new Set()).get(r.t)).add(r.col);
    out.schema = { missingTables: [], missingColumns: [] };
    for (const [t, list] of Object.entries(need)) {
      if (!have.has(t)) out.schema.missingTables.push(t); else for (const col of list) if (!have.get(t).has(col)) out.schema.missingColumns.push(t + '.' + col);
    }
    if (out.schema.missingTables.length || out.schema.missingColumns.length) block('migration', 'schema incomplete (032-036, 038; shipments needs 028)');

    // 2. Grants of THIS account (information_schema shows only the current account's own privileges).
    const grantee = "'" + String(id.account).split('@').join("'@'") + "'";
    const [sp] = await c.query('SELECT PRIVILEGE_TYPE AS p FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=? AND TABLE_SCHEMA=DATABASE()', [grantee]);
    const [tp] = await c.query('SELECT TABLE_NAME AS t,PRIVILEGE_TYPE AS p FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE=? AND TABLE_SCHEMA=DATABASE()', [grantee]);
    const schemaWide = new Set(sp.map(r => r.p));
    const holds = (t, p) => schemaWide.has(p) || tp.some(r => r.t === t && r.p === p);
    out.grants = { schemaWide: [...schemaWide].sort(),
      missing: Object.entries(GRANTS).flatMap(([t, ps]) => [...ps].filter(p => !holds(t, p)).map(p => `${p} ON ${t}`)),
      excessive: [...schemaWide].filter(p => !['SELECT'].includes(p)).concat(tp.filter(r => !GRANTS[r.t]?.has(r.p)).map(r => `${r.p} ON ${r.t}`)) };
    if (out.grants.missing.length) block('grants', out.grants.missing.length + ' required privileges missing');
    if (out.grants.excessive.length) block('grants', 'account has privileges beyond the least-privilege set: ' + out.grants.excessive.join(', '));

    // Triggers: 'missing' only where this account can see the table's triggers; otherwise 'unverified'.
    const [trg] = await c.query('SELECT TRIGGER_NAME AS n,EVENT_OBJECT_TABLE AS t FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()');
    const present = new Set(trg.map(r => r.n)), visible = t => holds(t, 'TRIGGER');
    out.schema.triggers = { expected: TRIGGERS.length, visibleRows: trg.length,
      present: TRIGGERS.filter(x => present.has(x.name)).length,
      missing: TRIGGERS.filter(x => !present.has(x.name) && visible(x.table)).map(x => x.name),
      unverified: TRIGGERS.filter(x => !present.has(x.name) && !visible(x.table)).map(x => x.name) };
    if (out.schema.triggers.missing.length) block('migration', out.schema.triggers.missing.length + ' integrity triggers missing');
    if (out.schema.triggers.unverified.length) {
      out.unverified.push({ area: 'triggers', detail: out.schema.triggers.unverified.length + ' triggers are not visible to this account (no TRIGGER privilege, by design); verify with an administrator read-only query' });
      out.adminTriggerQuery = "SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,ACTION_TIMING,EVENT_MANIPULATION,DEFINER,SHA2(ACTION_STATEMENT,256) AS body_sha256 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='" + id.db + "' ORDER BY TRIGGER_NAME;";
    }

    // 3. Unshipped legacy points orders (blocked from the legacy writer; unsupported by checkout-v2).
    const sidecar = have.get('points_redemption_orders');
    const stateCol = sidecar?.has('payment_state') ? 'p.payment_state' : "'(pre-038)'";
    const multiCol = sidecar ? 'IF(p.order_id IS NULL,\'no_sidecar\',IF(p.product_id IS NULL,\'checkout_v2\',\'single_sku\'))' : "'no_sidecar_table'";
    const [legacy] = await c.query(`SELECT o.order_status AS orderStatus,${stateCol} AS state,${multiCol} AS kind,COUNT(*) AS n,
      MIN(o.id) AS minId,MAX(o.id) AS maxId FROM orders o ${sidecar ? 'LEFT JOIN points_redemption_orders p ON p.order_id=o.id' : ''}
      WHERE o.payment_method='points' AND o.shipped_at IS NULL AND o.order_status NOT IN ('已取消','已完成','已出貨')
      GROUP BY o.order_status,state,kind ORDER BY n DESC`);
    out.unshippedPointsOrders = legacy;
    const stuck = legacy.filter(r => r.kind !== 'checkout_v2');
    if (stuck.length) block('legacy-orders', stuck.reduce((s, r) => s + Number(r.n), 0) + ' unshipped legacy points orders cannot be shipped by either flow');

    // 4. Approved review calendars for this year and next (submissions after ~December need next year).
    if (have.has('points_mall_calendar_selections')) {
      const year = Number(id.utcNow.slice(0, 4));
      const [cal] = await c.query(`SELECT s.calendar_year AS year,CAST(s.version_id AS CHAR) AS versionId,
        EXISTS(SELECT 1 FROM points_mall_calendar_approvals a WHERE a.version_id=s.version_id) AS approved
        FROM points_mall_calendar_selections s WHERE s.calendar_year IN (?,?) ORDER BY s.calendar_year`, [year, year + 1]);
      out.calendars = { year, rows: cal };
      for (const y of [year, year + 1]) if (!cal.some(r => Number(r.year) === y && Number(r.approved) === 1)) block('calendar', `no approved selected calendar for ${y}`);
    } else block('calendar', 'calendar tables absent');

    // 5. Active offers, classified with the same read model checkout uses (plain reads only).
    out.offers = { active: 0, ready: [], notReady: [] };
    if (have.has('points_redemption_items')) {
      const [ids] = await c.query("SELECT CAST(product_id AS CHAR) AS id FROM points_redemption_items WHERE status='active' ORDER BY product_id LIMIT 200");
      out.offers.active = ids.length;
      const reader = Read.repository(c, Policy.DELIVERY.map(d => d.code));
      for (const { id: sku } of ids) {
        try {
          const o = await reader.offer(sku), why = [];
          if (!o?.active) why.push('inactive'); if (o?.kind !== 'fixed_physical') why.push('kind:' + o?.kind);
          if (o?.policyVersion !== Policy.VERSION) why.push('policy'); if (o?.temperature !== 'ambient') why.push('temperature');
          if (!o?.deliveryCodes?.length) why.push('delivery'); if (o?.memberLimitScope !== 'sku_lifetime') why.push('memberLimitScope');
          if (!['unlimited', 'units', 'requests'].includes(o?.memberLimitUnit)) why.push('memberLimitUnit');
          (why.length ? out.offers.notReady : out.offers.ready).push(why.length ? { sku, why } : { sku, pointsEach: o.pointsEach, stock: o.stock });
        } catch (e) { out.offers.notReady.push({ sku, why: [e.code || 'READ_FAILED'] }); }
      }
      if (!out.offers.ready.length) block('offers', 'no active offer satisfies the checkout-v2 policy');
    }
    // Not ready while anything is blocked OR could not be verified by this account.
    out.ready = out.blockers.length === 0 && out.unverified.length === 0;
  } finally {
    try { await c.query('ROLLBACK'); } catch { /* read-only */ }
    await c.end();
  }
  const dir = path.join(__dirname, '../../.tmp'); fs.mkdirSync(dir, { recursive: true }); // git-ignored
  const file = path.join(dir, `points-mall-prod-inventory-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ ready: out.ready, blockers: out.blockers, unverified: out.unverified, adminTriggerQuery: out.adminTriggerQuery }, null, 2));
  console.log('Full read-only evidence (no secrets): ' + file);
}
main().catch(e => { console.error('STOP', e.code || e.name, e.message); process.exitCode = 1; });
