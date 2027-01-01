#!/usr/bin/env node
'use strict';
// Laptop rehearsal of the production cutover: cosmetic_v2 on MySQL 8.4.13, the backend under PM2 with
// NODE_ENV=production on Ubuntu 26.04, Mailpit as the SMTP sink, and the release front end served same-origin.
// Nothing here touches the existing UAT containers, the production server or any real LINE/mail account.
//
//   node tools/rehearsal/rehearsal.cjs up [--skip-web]      build everything from the current git HEAD
//   node tools/rehearsal/rehearsal.cjs promote-admin <email>  DBA step: verified member -> admin
//   node tools/rehearsal/rehearsal.cjs calendar <admin-email> DBA step: import/approve/select 2026 and 2027
//   node tools/rehearsal/rehearsal.cjs mall-on                enable points mall checkout and restart the API
//   node tools/rehearsal/rehearsal.cjs ecpay-on               綠界物流 on ECPay's public stage merchant (applies 061 if missing)
//   node tools/rehearsal/rehearsal.cjs ecpay-pay              綠界金流 on ECPay's public stage merchant (applies 066–095 if missing)
//   node tools/rehearsal/rehearsal.cjs grant-points <email> <n> rehearsal only: give a member effective points
//   node tools/rehearsal/rehearsal.cjs expire-order <id>      move an unpaid order's payment deadline into the past
//   node tools/rehearsal/rehearsal.cjs app [--worktree]       redeploy backend code from git HEAD (keeps the database);
//                                                            --worktree deploys uncommitted and new files too
//   node tools/rehearsal/rehearsal.cjs start                  start the stopped containers and PM2 again (after a reboot)
//   node tools/rehearsal/rehearsal.cjs db-restart-check       empty MySQL's login cache (= a MySQL restart) and restart PM2;
//                                                            PASS when both processes stay up. Run after every dependency upgrade.
//   node tools/rehearsal/rehearsal.cjs restore-drill [<set-dir>] 還原演練: restore a backup set (cosmetic-v2-backup) into a
//                                                            throwaway MySQL and run its restore-check. No dir: back up the
//                                                            rehearsal DB first. A production set copied here: secrets.tar.gz
//                                                            is never copied in. The throwaway container is always removed.
//   node tools/rehearsal/rehearsal.cjs status | logs | web | down
const { spawnSync, spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');
const STATE = path.join(ROOT, '.tmp', 'rehearsal');
const NAME = { db: 'cosmetic-rh-db', mail: 'cosmetic-rh-mail', app: 'cosmetic-rh-app' };
const IMAGE = { node: 'cosmetic-rh-node:24.18.0', mysql: 'mysql:8.4.13', mail: 'axllent/mailpit:latest' };
const PORT = { api: 3390, mailUi: 8125, web: 4300 };
const API = `http://127.0.0.1:${PORT.api}`;
const SCHEMA_DIR = path.join(ROOT, 'backend', 'schema', 'cosmetic_v2');
const ENV_FILE = '/etc/cosmetic/cosmetic.env';
const RELEASE = '/srv/release';

// ---------- process helpers (no shell; secrets travel only through stdin) ----------
function run(cmd, args, { input, allowFail = false, quiet = false } = {}) {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0 && !allowFail) {
    const detail = quiet ? '' : `\n${(r.stderr || r.stdout || '').trim().split('\n').slice(-8).join('\n')}`;
    throw Error(`${cmd} ${args.slice(0, 3).join(' ')} … failed (exit ${r.status})${detail}`);
  }
  return r;
}
const docker = (args, opts) => run('docker', args, opts);
const exec = (container, script, { user, input, allowFail, quiet } = {}) =>
  docker(['exec', '-i', ...(user ? ['-u', user] : []), container, 'bash', '-c', script], { input, allowFail, quiet });
const asApp = (script, opts = {}) => exec(NAME.app, script, { user: 'cosmetic', ...opts });
const rootSql = (sql, { db = '', allowFail } = {}) =>
  exec(NAME.db, `mysql --default-character-set=utf8mb4 -N -B ${db}`,
    { input: sql, allowFail }).stdout.trim();
const exists = (name) => docker(['container', 'inspect', name], { allowFail: true, quiet: true }).status === 0;
const step = (msg) => console.log(`\n== ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ensureImage(tag, build) {
  if (docker(['image', 'inspect', tag], { allowFail: true, quiet: true }).status === 0) return;
  if (build) { step(`build ${tag} (first time only)`); docker(['build', '-t', tag, '-f', build, path.dirname(build)]); }
  else { step(`pull ${tag}`); docker(['pull', tag]); }
}

// ---------- up ----------
async function up(flags) {
  const present = Object.values(NAME).filter(exists);
  if (present.length) throw Error(`Rehearsal containers already exist (${present.join(', ')}). Run "down" first.`);
  fs.mkdirSync(STATE, { recursive: true });
  const dirty = run('git', ['-C', ROOT, 'status', '--porcelain']).stdout.trim();
  const head = run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD']).stdout.trim();
  if (dirty) console.log(`! Working tree has uncommitted changes; the rehearsal uses committed HEAD ${head} only.`);

  ensureImage(IMAGE.node, path.join(__dirname, 'node.Dockerfile'));
  ensureImage(IMAGE.mysql);
  ensureImage(IMAGE.mail);

  step('MySQL 8.4.13 (cosmetic-rh-db)');
  verifyManifest();
  const rootPassword = crypto.randomBytes(24).toString('base64url');
  docker(['run', '-d', '--name', NAME.db, '-e', `MYSQL_ROOT_PASSWORD=${rootPassword}`,
    '-p', `127.0.0.1:${PORT.api}:${PORT.api}`, '-p', `127.0.0.1:${PORT.mailUi}:8025`, IMAGE.mysql]);
  await waitFor('MySQL ready', 180, () => /ready for connections.*port: 3306/s.test(docker(['logs', NAME.db], { allowFail: true }).stderr));
  exec(NAME.db, 'umask 077; printf "[client]\nuser=root\npassword=%s\n" "$MYSQL_ROOT_PASSWORD" > /root/.my.cnf');
  const [version, logBin, trust, uuid] = rootSql('SELECT VERSION(), @@log_bin, @@log_bin_trust_function_creators, @@server_uuid').split('\t');
  if (version !== '8.4.13' || logBin !== '1' || trust !== '0') throw Error(`Unexpected MySQL: ${version} log_bin=${logBin} trust=${trust}`);
  console.log(`MySQL ${version}, log_bin=ON, trust_function_creators=OFF, server_uuid=${uuid}`);

  step('cosmetic_v2 in MANIFEST order, then 900');
  docker(['cp', SCHEMA_DIR, `${NAME.db}:/tmp/cosmetic_v2`]);
  for (const f of ['010-database-and-definer.sql', '020-schema.sql', '030-definer-grants.sql', '035-audit-metadata-view.sql'])
    exec(NAME.db, `mysql --default-character-set=utf8mb4 < /tmp/cosmetic_v2/${f}`);
  exec(NAME.db, 'umask 077; mysql --default-character-set=utf8mb4 --raw < /tmp/cosmetic_v2/040-application-accounts.sql > /root/accounts.out 2>/dev/null');
  // Later numbered files (e.g. 050) run in MANIFEST order after the accounts exist; 9xx are verification only.
  for (const f of JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, 'MANIFEST.json'), 'utf8')).order.filter((x) => /^0[5-9][0-9]-/.test(x)))
    exec(NAME.db, `mysql --default-character-set=utf8mb4 < /tmp/cosmetic_v2/${f}`);
  const verify = exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/cosmetic_v2/900-verify-readonly.sql | head -1').stdout.trim();
  const expect = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, 'MANIFEST.json'), 'utf8')).expect;
  const got = JSON.parse(verify);
  for (const [k, v] of Object.entries({ tables: expect.tables, fk: expect.foreignKeys, checks: expect.checks, triggers: expect.triggers, rows: 0 }))
    if (got[k] !== v) throw Error(`900 mismatch: ${k}=${got[k]} expected ${v}`);
  console.log(`900 OK: tables ${got.tables}, fk ${got.fk}, checks ${got.checks}, triggers ${got.triggers}, rows ${got.rows}`);

  step('Mailpit (SMTP sink)');
  docker(['run', '-d', '--name', NAME.mail, '--network', `container:${NAME.db}`,
    '-e', 'MP_SMTP_AUTH_ACCEPT_ANY=1', '-e', 'MP_SMTP_AUTH_ALLOW_INSECURE=1', IMAGE.mail]);

  step(`App container: release from git HEAD ${head}`);
  docker(['run', '-d', '--name', NAME.app, '--network', `container:${NAME.db}`, IMAGE.node]);
  const tar = path.join(STATE, 'release.tar');
  run('git', ['-C', ROOT, 'archive', '--format=tar', '-o', tar, 'HEAD']);
  docker(['cp', tar, `${NAME.app}:/tmp/release.tar`]);
  exec(NAME.app, `chmod 644 /tmp/release.tar && su cosmetic -c "tar -xf /tmp/release.tar -C ${RELEASE}"`);
  console.log('npm ci (backend, --omit=dev) …');
  asApp(`cd ${RELEASE}/backend && npm ci --omit=dev --include=optional --no-audit --no-fund >/tmp/npm-ci.log 2>&1`);

  step('Production configuration (synthetic secrets, files 0600 outside the release)');
  writeConfig(uuid);

  step('PM2: cosmetic-api + cosmetic-commerce-worker');
  asApp(`cd ${RELEASE}/backend && COSMETIC_ENV_FILE=${ENV_FILE} pm2 start ecosystem.config.cjs >/dev/null && pm2 save >/dev/null`);
  await waitFor('API listening', 60, async () => (await get('/api/commerce/capabilities').catch(() => null))?.status === 200);
  const cap = await (await get('/api/commerce/capabilities')).json();
  if (cap.enabled !== true) throw Error('COMMERCE capabilities not enabled: ' + JSON.stringify(cap));
  console.log('API OK: /api/commerce/capabilities enabled=true');
  console.log(asApp(`cd ${RELEASE}/backend && COSMETIC_ENV_FILE=${ENV_FILE} NODE_ENV=production node workers/commerce.cjs --check 2>&1 | grep commerce_worker`).stdout.trim());

  if (!flags.includes('--skip-web')) await web();
  printNext();
}

function verifyManifest() {
  const m = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, 'MANIFEST.json'), 'utf8'));
  for (const [file, hash] of Object.entries(m.files)) {
    const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(SCHEMA_DIR, file))).digest('hex');
    if (actual !== hash) throw Error(`MANIFEST hash mismatch: ${file}`);
  }
  console.log(`MANIFEST ${m.version}: ${Object.keys(m.files).length} files OK`);
}

function accountPassword(account) {
  const out = exec(NAME.db, `awk -F'\\t' '$1=="${account}"{print $3}' /root/accounts.out`).stdout.trim();
  if (!out) throw Error(`No generated password for ${account}`);
  return out;
}

function writeConfig(uuid) {
  const areas = require(path.join(ROOT, 'backend/services/data/taiwan-postal-areas.json')).areas;
  const approval = {
    version: 1, approvalId: 'REHEARSAL-' + new Date().toISOString().slice(0, 10),
    expiresAt: new Date(Date.now() + 30 * 864e5).toISOString(),
    target: { host: '127.0.0.1', port: 3306, schema: 'cosmetic_v2' },
    scopes: ['publicRead', 'adminRead', 'adminWrite', 'stock', 'activation', 'cart', 'quote', 'checkout', 'orderLookup', 'orderCancel'],
    policy: { version: 'rehearsal-v1', ttlSeconds: 300, maxQuantity: 10, shippingMode: 'methods',
      shippingRegions: areas.map((a) => `${a.county}|${a.district}`), paymentMethods: ['bank_transfer'] },
  };
  const values = {
    PORT: String(PORT.api), FRONTEND_URL: `http://localhost:${PORT.web}`, UPLOAD_ROOT: '/var/lib/cosmetic/uploads',
    DB_PASSWORD: accountPassword('cosmetic_v2_app'),
    JWT_SECRET: crypto.randomBytes(48).toString('base64'),
    MEMBER_EMAIL_HMAC_KEY: crypto.randomBytes(32).toString('base64'),
    MEMBER_MAIL_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
    MAIL_HOST: '127.0.0.1', MAIL_PORT: '1025', MAIL_USER: 'rehearsal', MAIL_PASS: 'rehearsal',
    MAIL_FROM: 'no-reply@rehearsal.invalid', MAIL_FROM_NAME: '承檍演練站',
    COMMERCE_BANK_TRANSFER_INSTRUCTIONS: '【演練站】請勿實際匯款。銀行：演練銀行（000） 帳號：0000-0000-0000',
    LINE_BOOKING_URL: 'https://lin.ee/rehearsal', TRUSTED_CARRIER_HOSTS: 'www.t-cat.com.tw,www.e-can.com.tw,postserv.post.gov.tw',
    SKU_PROD_APPROVAL_FILE: '/etc/cosmetic/sku-approval.json', SKU_PROD_QUOTE_KEY_FILE: '/etc/cosmetic/sku-quote.key',
    POINTS_MALL_CHECKOUT_ENABLED: 'false', POINTS_MALL_CHECKOUT_DB_PASSWORD: accountPassword('cosmetic_v2_mall'),
    DB_SERVER_UUID: uuid, LINE_BINDING_ENABLED: 'false',
    // LINE stays closed in the rehearsal (no real channel); LIFF/LINE are accepted on the real domain later.
    ...Object.fromEntries(['LINE_LOGIN_CHANNEL_ID', 'LINE_LOGIN_CHANNEL_SECRET', 'LINE_CALLBACK_URL', 'LINE_SITE_URL',
      'LINE_MESSAGING_CHANNEL_SECRET', 'LINE_BOT_USER_ID', 'LINE_LIFF_ID', 'LINE_LIFF_CHANNEL_ID', 'LINE_LIFF_LOGIN_ENABLED', 'LINE_LIFF_MEMBER_ID'].map((k) => [k, ''])),
  };
  const missing = new Set();
  let env = fs.readFileSync(path.join(ROOT, 'backend/deploy/production.env.template'), 'utf8')
    .replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, k) => { if (!(k in values)) missing.add(k); return values[k] ?? ''; });
  if (missing.size) throw Error('Template placeholders without a value: ' + [...missing].join(', '));
  const write = (file, content) => asApp(`umask 077; cat > ${file}; chmod 600 ${file}`, { input: content });
  write(ENV_FILE, env);
  write('/etc/cosmetic/sku-approval.json', JSON.stringify(approval, null, 2));
  write('/etc/cosmetic/sku-quote.key', crypto.randomBytes(32).toString('base64'));
  env = null; values.DB_PASSWORD = values.POINTS_MALL_CHECKOUT_DB_PASSWORD = values.JWT_SECRET = null;
  console.log(asApp('stat -c "%a %U %n" /etc/cosmetic /etc/cosmetic/*').stdout.trim());
}

// ---------- DBA steps ----------
function adminRow(email) {
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email || '')) throw Error('A valid email is required');
  const row = rootSql(`SELECT id, role, auth_version, email_verified_at IS NOT NULL FROM users WHERE email_canonical=LOWER(TRIM('${email}')) AND is_deleted=0`, { db: 'cosmetic_v2' });
  if (!row) throw Error(`No member with email ${email} (register on the site first)`);
  const [id, role, authVersion, verified] = row.split('\t');
  return { id, role, authVersion, verified: verified === '1' };
}
function promoteAdmin(email) {
  // Registration itself requires the emailed code, so every registered account has proven its address
  // (the register route does not fill users.email_verified_at).
  const u = adminRow(email);
  if (u.role === 'admin') { console.log(`Already admin: id=${u.id}`); return; }
  rootSql(`UPDATE users SET role='admin', auth_version=auth_version+1 WHERE id=${Number(u.id)} AND role='${u.role}' AND auth_version=${Number(u.authVersion)}`, { db: 'cosmetic_v2' });
  const after = adminRow(email);
  if (after.role !== 'admin') throw Error('Promotion was not applied');
  console.log(`Promoted id=${after.id} to admin (auth_version ${u.authVersion} → ${after.authVersion}). Log in again to get an admin session.`);
}
function calendarTool(op, args) {
  const pw = exec(NAME.db, 'printf %s "$MYSQL_ROOT_PASSWORD"').stdout;
  const cmd = `node tools/points-mall-calendar-init.cjs ${op} ${args}`;
  // script(1) gives the tool the interactive terminal it insists on. Answers (host, port, operator account,
  // password) are typed one prompt at a time; the password sits in a 0600 file only for this call.
  const r = asApp(`set -e; f=$(mktemp); trap 'rm -f "$f"' EXIT; cat > "$f"; cd ${RELEASE}/backend
    { sleep 1; echo 127.0.0.1; sleep 0.5; echo 3306; sleep 0.5; echo root; sleep 1; cat "$f"; echo; sleep 6; } | script -qec ${JSON.stringify(cmd)} /dev/null`,
    { input: pw, allowFail: true });
  const text = (r.stdout || '').replace(/\r/g, '');
  const start = text.search(/^\{$/m);
  if (r.status !== 0 || start < 0) throw Error(`calendar ${op} failed: ${(text.split('\n').filter((l) => !l.includes(pw)).slice(-3).join(' | '))}`);
  return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1));
}
function calendar(email) {
  const u = adminRow(email);
  if (u.role !== 'admin') throw Error('Promote the account to admin first');
  const uuid = rootSql('SELECT @@server_uuid');
  const target = `--target cosmetic_v2@${uuid} --actor-id ${u.id} --actor-auth-version ${u.authVersion}`;
  for (const year of [2026, 2027]) {
    const imported = calendarTool('import', `--year ${year} ${target}`).result;
    calendarTool('approve', `--version-id ${imported.versionId} --source-confirmed ${target}`);
    const selected = calendarTool('select', `--version-id ${imported.versionId} --expected-revision 0 ${target}`).result;
    console.log(`${year}: version ${imported.versionId} imported → approved → selected (revision ${selected.revision})`);
  }
}

// ---------- points mall ----------
async function mallOn() {
  asApp(`sed -i 's/^POINTS_MALL_CHECKOUT_ENABLED=.*/POINTS_MALL_CHECKOUT_ENABLED=true/' ${ENV_FILE} && pm2 restart cosmetic-api >/dev/null`);
  await waitFor('API restarted', 60, async () => (await get('/api/points-mall/checkout-capabilities').catch(() => null))?.status === 200);
  await sleep(3000); // the checkout preflight runs right after start-up
  const cap = await (await get('/api/points-mall/checkout-capabilities')).json();
  console.log('checkout-capabilities:', JSON.stringify(cap).slice(0, 120) + '…');
  if (cap.enabled !== true) {
    // Configuration reasons are not logged by the server; evaluate them with the same env file.
    const reasons = asApp(`cd ${RELEASE}/backend && node -e 'require("dotenv").config({path:"${ENV_FILE}",quiet:true});console.log(require("./services/points-mall-checkout-production").config(process.env).reasons.join(","))'`, { allowFail: true }).stdout.trim();
    const preflight = asApp('grep -h "points mall checkout stays closed" ~/.pm2/logs/cosmetic-api-*.log 2>/dev/null | tail -1', { allowFail: true }).stdout.trim();
    throw Error(`Points mall checkout is still closed. Config reasons: ${reasons || 'none'}. ${preflight}`);
  }
  console.log('Points mall redemption checkout is OPEN.');
}
// ---------- 綠界物流 (ECPay's public stage merchant; nothing is shipped) ----------
async function ecpayOn() {
  const has = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='order_logistics'\"").stdout.trim();
  if (has !== '1') {
    step('Apply 061-ecpay-logistics.sql');
    docker(['cp', path.join(SCHEMA_DIR, '061-ecpay-logistics.sql'), `${NAME.db}:/tmp/061-ecpay-logistics.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/061-ecpay-logistics.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  // ECPay's published test merchant for C2C and home delivery (developers.ecpay.com.tw); not a secret.
  const values = { ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_LOGISTICS_ENV: 'stage', ECPAY_LOGISTICS_MERCHANT_ID: '2000933',
    ECPAY_LOGISTICS_HASH_KEY: 'XBERn1YOvpM9nfZc', ECPAY_LOGISTICS_HASH_IV: 'h1ONHk4P4yqbl5LK', ECPAY_LOGISTICS_API_BASE: 'http://localhost:' + PORT.web,
    ECPAY_SENDER_NAME: '演練寄件', ECPAY_SENDER_CELLPHONE: '0912345678', ECPAY_SENDER_ZIP: '100', ECPAY_SENDER_ADDRESS: '臺北市中正區演練路一段一號',
    TRUSTED_CARRIER_HOSTS: 'www.t-cat.com.tw,www.e-can.com.tw,postserv.post.gov.tw,eservice.7-11.com.tw,fmec.famiport.com.tw,www.hilife.com.tw' };
  const current = asApp('cat ' + ENV_FILE).stdout.split('\n').filter((l) => l && !Object.keys(values).some((k) => l.startsWith(k + '=')));
  asApp('cat > ' + ENV_FILE + '.new && chmod 600 ' + ENV_FILE + '.new && mv ' + ENV_FILE + '.new ' + ENV_FILE,
    { input: [...current, ...Object.entries(values).map(([k, v]) => k + '=' + v)].join('\n') + '\n' });
  asApp('cd ' + RELEASE + '/backend && COSMETIC_ENV_FILE=' + ENV_FILE + ' pm2 restart ecosystem.config.cjs --update-env >/dev/null');
  await sleep(2000);
  await waitFor('API restarted', 60, async () => (await get('/api/commerce/capabilities').catch(() => null))?.status === 200);
  const state = asApp('cd ' + RELEASE + '/backend && node -e \'require("dotenv").config({path:"' + ENV_FILE + '",quiet:true});const c=require("./services/ecpay-logistics").config(process.env);console.log(c.enabled?"enabled "+c.mode:c.reason)\'', { allowFail: true }).stdout.trim();
  console.log('綠界物流:', state);
}
// ---------- 綠界金流 (ECPay's public stage merchant; test cards only, no money moves) ----------
// ECPay cannot reach this laptop, so its server notices never arrive here: the buyer's return (OrderResultURL /
// ClientRedirectURL, posted by the browser) and the API's own query settle each payment instead.
async function ecpayPayOn() {
  const has = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='ecpay_payments'\"").stdout.trim();
  if (has !== '1') {
    step('Apply 066-ecpay-payments.sql');
    docker(['cp', path.join(SCHEMA_DIR, '066-ecpay-payments.sql'), `${NAME.db}:/tmp/066-ecpay-payments.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/066-ecpay-payments.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const mall = exec(NAME.db, "mysql -N -B -e \"SELECT COLUMN_TYPE LIKE '%paid_online%' FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='points_redemption_orders' AND column_name='payment_state'\"").stdout.trim();
  if (mall !== '1') {
    step('Apply 067-ecpay-mall-shipping.sql');
    docker(['cp', path.join(SCHEMA_DIR, '067-ecpay-mall-shipping.sql'), `${NAME.db}:/tmp/067-ecpay-mall-shipping.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/067-ecpay-mall-shipping.sql');
  }
  const settings = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='payment_method_settings'\"").stdout.trim();
  if (settings !== '1') {
    step('Apply 068-payment-settings.sql');
    docker(['cp', path.join(SCHEMA_DIR, '068-payment-settings.sql'), `${NAME.db}:/tmp/068-payment-settings.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/068-payment-settings.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const cardRefunds = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='ecpay_card_refunds'\"").stdout.trim();
  if (cardRefunds !== '1') {
    step('Apply 069-ecpay-card-refunds.sql');
    docker(['cp', path.join(SCHEMA_DIR, '069-ecpay-card-refunds.sql'), `${NAME.db}:/tmp/069-ecpay-card-refunds.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/069-ecpay-card-refunds.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const followups = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='commerce_refund_accounts'\"").stdout.trim();
  if (followups !== '1') {
    step('Apply 070-manual-followups.sql');
    docker(['cp', path.join(SCHEMA_DIR, '070-manual-followups.sql'), `${NAME.db}:/tmp/070-manual-followups.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/070-manual-followups.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const orderNos = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='orders' AND column_name='order_no'\"").stdout.trim();
  if (orderNos !== '1') {
    step('Apply 071-order-numbers.sql');
    docker(['cp', path.join(SCHEMA_DIR, '071-order-numbers.sql'), `${NAME.db}:/tmp/071-order-numbers.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/071-order-numbers.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const restock = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='restock_requests'\"").stdout.trim();
  if (restock !== '1') {
    step('Apply 072-restock-and-stock-alerts.sql');
    docker(['cp', path.join(SCHEMA_DIR, '072-restock-and-stock-alerts.sql'), `${NAME.db}:/tmp/072-restock-and-stock-alerts.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/072-restock-and-stock-alerts.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const storeBook = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='member_store_addresses'\"").stdout.trim();
  if (storeBook !== '1') {
    step('Apply 073-member-store-addresses.sql');
    docker(['cp', path.join(SCHEMA_DIR, '073-member-store-addresses.sql'), `${NAME.db}:/tmp/073-member-store-addresses.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/073-member-store-addresses.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const extras = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='member_favorites'\"").stdout.trim();
  if (extras !== '1') {
    step('Apply 074-member-extras.sql');
    docker(['cp', path.join(SCHEMA_DIR, '074-member-extras.sql'), `${NAME.db}:/tmp/074-member-extras.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/074-member-extras.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const s075 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='login_events'\"").stdout.trim();
  if (s075 !== '1') {
    step('Apply 075-gifts-referrals-security.sql');
    docker(['cp', path.join(SCHEMA_DIR, '075-gifts-referrals-security.sql'), `${NAME.db}:/tmp/075-gifts-referrals-security.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/075-gifts-referrals-security.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const s076 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='chat_conversations'\"").stdout.trim();
  if (s076 !== '1') {
    step('Apply 076-customer-chat.sql');
    docker(['cp', path.join(SCHEMA_DIR, '076-customer-chat.sql'), `${NAME.db}:/tmp/076-customer-chat.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/076-customer-chat.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const s077 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='chat_quick_replies'\"").stdout.trim();
  if (s077 !== '1') {
    step('Apply 077-chat-replies-price-drops.sql');
    docker(['cp', path.join(SCHEMA_DIR, '077-chat-replies-price-drops.sql'), `${NAME.db}:/tmp/077-chat-replies-price-drops.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/077-chat-replies-price-drops.sql');
    docker(['cp', path.join(SCHEMA_DIR, '900-verify-readonly.sql'), `${NAME.db}:/tmp/900-verify-readonly.sql`]);
    console.log('900:', exec(NAME.db, 'mysql --default-character-set=utf8mb4 -N -B < /tmp/900-verify-readonly.sql | head -1').stdout.trim().slice(0, 160));
  }
  const s078 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='chat_conversations' AND column_name='guest_mailed_at'\"").stdout.trim();
  if (s078 !== '1') {
    step('Apply 078-chat-guest-mail-faqs.sql');
    docker(['cp', path.join(SCHEMA_DIR, '078-chat-guest-mail-faqs.sql'), `${NAME.db}:/tmp/078-chat-guest-mail-faqs.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/078-chat-guest-mail-faqs.sql');
  }
  const s079 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='service_schedule_resources' AND column_name='removed_at'\"").stdout.trim();
  if (s079 !== '1') {
    step('Apply 079-staff-removal-faq-defaults.sql');
    docker(['cp', path.join(SCHEMA_DIR, '079-staff-removal-faq-defaults.sql'), `${NAME.db}:/tmp/079-staff-removal-faq-defaults.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/079-staff-removal-faq-defaults.sql');
  }
  const s080 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='service_packages'\"").stdout.trim();
  if (s080 !== '1') {
    step('Apply 080-service-packages.sql');
    docker(['cp', path.join(SCHEMA_DIR, '080-service-packages.sql'), `${NAME.db}:/tmp/080-service-packages.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/080-service-packages.sql');
  }
  const s081 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='review_masked_terms'\"").stdout.trim();
  if (s081 !== '1') {
    step('Apply 081-review-masking.sql');
    docker(['cp', path.join(SCHEMA_DIR, '081-review-masking.sql'), `${NAME.db}:/tmp/081-review-masking.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/081-review-masking.sql');
  }
  const s082 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='member_coupons' AND column_name='source' AND column_type LIKE '%''code''%'\"").stdout.trim();
  if (s082 !== '1') {
    step('Apply 082-coupon-code-wallet.sql');
    docker(['cp', path.join(SCHEMA_DIR, '082-coupon-code-wallet.sql'), `${NAME.db}:/tmp/082-coupon-code-wallet.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/082-coupon-code-wallet.sql');
  }
  const s083 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='users' AND column_name IN ('terms_accepted_at','terms_version')\"").stdout.trim();
  if (s083 !== '2') {
    step('Apply 083-member-terms-consent.sql');
    docker(['cp', path.join(SCHEMA_DIR, '083-member-terms-consent.sql'), `${NAME.db}:/tmp/083-member-terms-consent.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/083-member-terms-consent.sql');
  }
  const s084 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='member_tier_events'\"").stdout.trim();
  if (s084 !== '1') {
    step('Apply 084-member-tiers.sql');
    docker(['cp', path.join(SCHEMA_DIR, '084-member-tiers.sql'), `${NAME.db}:/tmp/084-member-tiers.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/084-member-tiers.sql');
  }
  const s085 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='users' AND column_name='member_no'\"").stdout.trim();
  if (s085 !== '1') {
    step('Apply 085-member-numbers.sql');
    docker(['cp', path.join(SCHEMA_DIR, '085-member-numbers.sql'), `${NAME.db}:/tmp/085-member-numbers.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/085-member-numbers.sql');
  }
  const s086 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='users' AND column_name='signup_source'\"").stdout.trim();
  if (s086 !== '1') {
    step('Apply 086-member-signup-survey.sql');
    docker(['cp', path.join(SCHEMA_DIR, '086-member-signup-survey.sql'), `${NAME.db}:/tmp/086-member-signup-survey.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/086-member-signup-survey.sql');
  }
  const s087 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='coupons' AND column_name='scope'\"").stdout.trim();
  if (s087 !== '1') {
    step('Apply 087-treatment-gifts-and-trial-coupons.sql');
    docker(['cp', path.join(SCHEMA_DIR, '087-treatment-gifts-and-trial-coupons.sql'), `${NAME.db}:/tmp/087-treatment-gifts-and-trial-coupons.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/087-treatment-gifts-and-trial-coupons.sql');
  }
  const s088 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='surveys'\"").stdout.trim();
  if (s088 !== '1') {
    step('Apply 088-service-followups-and-surveys.sql');
    docker(['cp', path.join(SCHEMA_DIR, '088-service-followups-and-surveys.sql'), `${NAME.db}:/tmp/088-service-followups-and-surveys.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/088-service-followups-and-surveys.sql');
  }
  const s089 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='survey_responses' AND column_name='low_score'\"").stdout.trim();
  if (s089 !== '1') {
    step('Apply 089-survey-low-scores.sql');
    docker(['cp', path.join(SCHEMA_DIR, '089-survey-low-scores.sql'), `${NAME.db}:/tmp/089-survey-low-scores.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/089-survey-low-scores.sql');
  }
  const s090 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='service_booking_settings'\"").stdout.trim();
  if (s090 !== '1') {
    step('Apply 090-member-booking-changes.sql');
    docker(['cp', path.join(SCHEMA_DIR, '090-member-booking-changes.sql'), `${NAME.db}:/tmp/090-member-booking-changes.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/090-member-booking-changes.sql');
  }
  const s091 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='stored_value_accounts'\"").stdout.trim();
  if (s091 !== '1') {
    step('Apply 091-stored-value.sql');
    docker(['cp', path.join(SCHEMA_DIR, '091-stored-value.sql'), `${NAME.db}:/tmp/091-stored-value.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/091-stored-value.sql');
  }
  const s092 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='survey_responses' AND column_name='follow_up_note'\"").stdout.trim();
  if (s092 !== '1') {
    step('Apply 092-follow-up-notes-and-plan-periods.sql');
    docker(['cp', path.join(SCHEMA_DIR, '092-follow-up-notes-and-plan-periods.sql'), `${NAME.db}:/tmp/092-follow-up-notes-and-plan-periods.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/092-follow-up-notes-and-plan-periods.sql');
  }
  const s093 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='service_no_shows'\"").stdout.trim();
  if (s093 !== '1') {
    step('Apply 093-service-no-shows.sql');
    docker(['cp', path.join(SCHEMA_DIR, '093-service-no-shows.sql'), `${NAME.db}:/tmp/093-service-no-shows.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/093-service-no-shows.sql');
  }
  const s094 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='cosmetic_v2' AND table_name='point_campaigns'\"").stdout.trim();
  if (s094 !== '1') {
    step('Apply 094-reward-points.sql');
    docker(['cp', path.join(SCHEMA_DIR, '094-reward-points.sql'), `${NAME.db}:/tmp/094-reward-points.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/094-reward-points.sql');
  }
  const s095 = exec(NAME.db, "mysql -N -B -e \"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='product_reviews' AND column_name='text_submitted_at'\"").stdout.trim();
  if (s095 !== '1') {
    step('Apply 095-review-points.sql');
    docker(['cp', path.join(SCHEMA_DIR, '095-review-points.sql'), `${NAME.db}:/tmp/095-review-points.sql`]);
    exec(NAME.db, 'mysql --default-character-set=utf8mb4 < /tmp/095-review-points.sql');
  }
  // ECPay's published 金流 test merchant (developers.ecpay.com.tw 測試介接資訊); not a secret.
  const values = { ECPAY_PAYMENT_ENABLED: 'true', ECPAY_PAYMENT_ENV: 'stage', ECPAY_PAYMENT_MERCHANT_ID: '3002607',
    ECPAY_PAYMENT_HASH_KEY: 'pwFHCqoQZGmho4w6', ECPAY_PAYMENT_HASH_IV: 'EkRm7iFT261dpevs', ECPAY_PAYMENT_API_BASE: 'http://localhost:' + PORT.web,
    // 線上刷退 shows in 退款審核 and is sent to ECPay's stage server (test-card payments only).
    ECPAY_CARD_REFUND_ENABLED: 'true' };
  const current = asApp('cat ' + ENV_FILE).stdout.split('\n').filter((l) => l && !Object.keys(values).some((k) => l.startsWith(k + '=')));
  asApp('cat > ' + ENV_FILE + '.new && chmod 600 ' + ENV_FILE + '.new && mv ' + ENV_FILE + '.new ' + ENV_FILE,
    { input: [...current, ...Object.entries(values).map(([k, v]) => k + '=' + v)].join('\n') + '\n' });
  asApp('cd ' + RELEASE + '/backend && COSMETIC_ENV_FILE=' + ENV_FILE + ' pm2 restart ecosystem.config.cjs --update-env >/dev/null');
  await sleep(2000);
  await waitFor('API restarted', 60, async () => (await get('/api/commerce/capabilities').catch(() => null))?.status === 200);
  const state = asApp('cd ' + RELEASE + '/backend && node -e \'require("dotenv").config({path:"' + ENV_FILE + '",quiet:true});const c=require("./services/ecpay-payments").config(process.env);console.log(c.enabled?"enabled "+c.mode+" "+c.methods.join(","):c.reason)\'', { allowFail: true }).stdout.trim();
  console.log('綠界金流:', state);
}
// Rehearsal shortcut only: real points come from completed orders and mature after 8 days, and the schema pins
// matures_at. This writes one already-effective admin_grant lot with its balance and ledger row in one transaction.
function grantPoints(email, points) {
  const n = Number(points);
  if (!Number.isSafeInteger(n) || n < 1 || n > 100000) throw Error('Points must be 1-100000');
  const u = adminRow(email);
  const ref = 'rehearsal:' + crypto.randomUUID();
  const key = crypto.createHash('sha256').update('rehearsal-grant:' + ref).digest('hex');
  rootSql(`START TRANSACTION;
INSERT INTO points_accounts(user_id,pending_points,available_points,debt_points,version,updated_at) VALUES(${Number(u.id)},0,0,0,0,UTC_TIMESTAMP(3))
  ON DUPLICATE KEY UPDATE user_id=user_id;
INSERT INTO points_lots(user_id,source_type,source_ref,points,matures_at,effective_at,expires_at,created_at)
  VALUES(${Number(u.id)},'admin_grant','${ref}',${n},UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)+INTERVAL 365 DAY,UTC_TIMESTAMP(3));
INSERT INTO points_transactions(user_id,type,pending_delta,available_delta,debt_delta,lot_id,idem_key,request_hash,reason,created_at)
  VALUES(${Number(u.id)},'adjust',0,${n},0,LAST_INSERT_ID(),'${key}','${key}','Rehearsal grant (not a production feature)',UTC_TIMESTAMP(3));
UPDATE points_accounts SET available_points=available_points+${n},version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=${Number(u.id)};
COMMIT;`, { db: 'cosmetic_v2' });
  console.log(`Granted ${n} effective points to ${email} (user ${u.id}): ` +
    rootSql(`SELECT CONCAT('available=',available_points,' pending=',pending_points) FROM points_accounts WHERE user_id=${Number(u.id)}`, { db: 'cosmetic_v2' }));
}
function expireOrder(id) {
  if (!/^[1-9]\d*$/.test(id || '')) throw Error('Order id required');
  const n = rootSql(`UPDATE commerce_order_terms SET payment_due_at=UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE WHERE order_id=${Number(id)} AND reported_at IS NULL; SELECT ROW_COUNT();`, { db: 'cosmetic_v2' });
  console.log(n.trim().endsWith('1') ? `Order ${id}: payment deadline moved into the past; the worker cancels it within 60 s.` : `Order ${id}: no unpaid commerce order changed.`);
}

// ---------- web front end ----------
async function web() {
  step(`Front end (release-local build) on http://localhost:${PORT.web}`);
  const out = path.join(STATE, 'web');
  const ng = path.join(ROOT, 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
  const b = spawnSync(process.execPath, [ng, 'build', '--configuration', 'release-local', '--output-path', out], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (b.status !== 0) throw Error('Front-end build failed:\n' + (b.stdout + b.stderr).split('\n').slice(-15).join('\n'));
  stopWeb();
  const log = fs.openSync(path.join(STATE, 'web.log'), 'a');
  const child = spawn(process.execPath, [path.join(__dirname, 'web-server.cjs'), path.join(out, 'browser'), String(PORT.web), API],
    { detached: true, stdio: ['ignore', log, log], windowsHide: true });
  fs.writeFileSync(path.join(STATE, 'web.pid'), String(child.pid));
  child.unref();
  await waitFor('web server', 20, async () => (await fetch(`http://127.0.0.1:${PORT.web}/`).catch(() => null))?.ok);
}
function stopWeb() {
  const pidFile = path.join(STATE, 'web.pid');
  if (!fs.existsSync(pidFile)) return;
  try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch { /* already stopped */ }
  fs.rmSync(pidFile, { force: true });
}

// ---------- status / logs / down ----------
async function status() {
  for (const n of Object.values(NAME)) console.log(`${n}: ${exists(n) ? docker(['inspect', '-f', '{{.State.Status}}', n]).stdout.trim() : 'absent'}`);
  if (!exists(NAME.app)) return;
  const apps = JSON.parse(asApp('pm2 jlist').stdout || '[]');
  for (const p of apps) console.log(`${p.name}: ${p.pm2_env.status} (restarts ${p.pm2_env.restart_time})`);
  for (const p of ['/api/commerce/capabilities', '/api/points-mall/checkout-capabilities']) {
    const r = await get(p).catch((e) => ({ status: e.message }));
    console.log(`${p}: ${r.status} ${r.json ? JSON.stringify(await r.json()).slice(0, 160) : ''}`);
  }
}
function logs() { console.log(asApp('pm2 logs --nostream --lines 40 2>&1 | tail -80').stdout); }
function down() {
  stopWeb();
  for (const n of [NAME.app, NAME.mail, NAME.db]) if (exists(n)) { docker(['rm', '-f', n]); console.log(`removed ${n}`); }
}

function printNext() {
  console.log(`
Rehearsal is up.
  Site        http://localhost:${PORT.web}
  Mailpit     http://localhost:${PORT.mailUi}   (all outgoing mail lands here)
Next (maintenance-window step 5):
  1. Register on the site, verify the email from Mailpit.
  2. node tools/rehearsal/rehearsal.cjs promote-admin <email>
  3. node tools/rehearsal/rehearsal.cjs calendar <email>
  4. node tools/rehearsal/rehearsal.cjs mall-on`);
}

// Code-only redeploy: replace the release with git HEAD and restart PM2. The database and config stay;
// schema changes still need a fresh "down" + "up".
async function app(flags = []) {
  if (!exists(NAME.app)) throw Error('Rehearsal is not running. Run "up" first.');
  const head = run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD']).stdout.trim();
  const dirty = !!run('git', ['-C', ROOT, 'status', '--porcelain']).stdout.trim();
  // --worktree: snapshot the working tree (tracked changes + new, non-ignored files) into a tree object through a
  // throw-away index file, so the real index, stash and branches are never touched.
  let ref = 'HEAD';
  if (flags.includes('--worktree') && dirty) {
    const index = path.join(STATE, 'worktree.index');
    try { fs.rmSync(index, { force: true }); } catch { /* fresh index */ }
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const git = (args) => {
      const r = spawnSync('git', ['-C', ROOT, ...args], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
      if (r.status !== 0) throw Error('git ' + args.join(' ') + ' failed: ' + (r.stderr || '').trim());
      return r.stdout.trim();
    };
    git(['read-tree', 'HEAD']);
    git(['add', '-A']);
    ref = git(['write-tree']);
    fs.rmSync(index, { force: true });
  }
  else if (dirty) console.log(`! Working tree has uncommitted changes; deploying committed HEAD ${head} only (use --worktree to include them).`);
  step(ref === 'HEAD' ? `Backend: redeploy release from git HEAD ${head}` : `Backend: redeploy release from working tree (HEAD ${head} + uncommitted changes)`);
  const tar = path.join(STATE, 'release.tar');
  run('git', ['-C', ROOT, 'archive', '--format=tar', '-o', tar, ref]);
  docker(['cp', tar, `${NAME.app}:/tmp/release.tar`]);
  exec(NAME.app, `chmod 644 /tmp/release.tar && su cosmetic -c "tar -xf /tmp/release.tar -C ${RELEASE}"`);
  asApp(`cd ${RELEASE}/backend && npm ci --omit=dev --include=optional --no-audit --no-fund >/tmp/npm-ci.log 2>&1`);
  asApp(`cd ${RELEASE}/backend && COSMETIC_ENV_FILE=${ENV_FILE} pm2 restart ecosystem.config.cjs --update-env >/dev/null`);
  await sleep(2000);
  await waitFor('API restarted', 60, async () => (await get('/api/commerce/capabilities').catch(() => null))?.status === 200);
  console.log('API OK after redeploy.');
}
// ---------- start (after the laptop or Docker restarted) ----------
async function start() {
  for (const n of Object.values(NAME)) if (!exists(n)) throw Error(`${n} is missing. Run "up" first.`);
  step('Containers');
  docker(['start', NAME.db]);
  await waitFor('MySQL ready', 90, async () => exec(NAME.db, 'mysqladmin ping --silent', { allowFail: true, quiet: true }).status === 0);
  // The app and mail containers share the database container's network, so they start after it.
  docker(['start', NAME.mail, NAME.app]);
  step('PM2');
  asApp('pm2 ping >/dev/null 2>&1', { allowFail: true }); // starts the PM2 daemon, which prints a banner first
  const apps = JSON.parse(asApp('pm2 jlist 2>/dev/null', { allowFail: true }).stdout.trim().split('\n').pop() || '[]');
  if (!apps.length) asApp(`pm2 resurrect >/dev/null 2>&1 || (cd ${RELEASE}/backend && COSMETIC_ENV_FILE=${ENV_FILE} pm2 start ecosystem.config.cjs >/dev/null && pm2 save >/dev/null)`);
  await waitFor('API listening', 90, async () => (await get('/api/commerce/capabilities').catch(() => null))?.status === 200);
  await status();
  console.log('\nStarted. The front end is not served yet: run "web" for http://localhost:' + PORT.web);
}

// ---------- db-restart-check ----------
// mysql2 >= 3.25 needs the loopback public-key option for MySQL 8.4's caching_sha2_password after a MySQL
// restart (the fast-auth cache is empty); a plain API restart never shows that. FLUSH PRIVILEGES empties
// the same cache without restarting the container (the app shares its network).
async function dbRestartCheck() {
  if (!exists(NAME.app)) throw Error('Rehearsal is not running. Run "up" or "start" first.');
  const pattern = 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED|preflight failed|ER_ACCESS_DENIED|ECONNREFUSED';
  const errorCount = () => Number(asApp(`cat ~/.pm2/logs/*-error*.log 2>/dev/null | grep -cE '${pattern}' || true`).stdout.trim() || 0);
  const procs = () => JSON.parse(asApp('pm2 jlist').stdout || '[]').map((p) => ({ name: p.name, status: p.pm2_env.status, restarts: p.pm2_env.restart_time }));
  step('Empty MySQL login cache (FLUSH PRIVILEGES) and restart PM2');
  const before = errorCount();
  rootSql('FLUSH PRIVILEGES');
  asApp('pm2 restart all >/dev/null');
  let ok = true;
  try { await waitFor('API listening', 60, async () => (await get('/api/commerce/capabilities').catch(() => null))?.status === 200); }
  catch (e) { ok = false; console.log('FAIL: ' + e.message); }
  await sleep(20000); // a crash loop shows up as a growing restart count
  const first = procs(); await sleep(15000); const second = procs();
  for (const p of second) {
    const grew = p.restarts !== first.find((q) => q.name === p.name)?.restarts;
    console.log(`${p.name}: ${p.status} (restarts ${p.restarts}${grew ? ', still restarting' : ''})`);
    if (p.status !== 'online' || grew) ok = false;
  }
  const mall = await get('/api/points-mall/checkout-capabilities').then((r) => r.json()).catch(() => null);
  console.log('points mall checkout: ' + JSON.stringify(mall).slice(0, 160));
  if (JSON.stringify(mall || {}).includes('PUBLIC_KEY')) ok = false;
  const added = errorCount() - before;
  console.log(`database login errors in the PM2 logs since the restart: ${added}`);
  if (added > 0) { ok = false; console.log(asApp(`cat ~/.pm2/logs/*-error*.log | grep -E '${pattern}' | tail -4`).stdout.trim()); }
  console.log(ok ? '\nPASS: the backend starts after a MySQL restart.' : '\nFAIL: the backend does not come back after a MySQL restart.');
  if (!ok) process.exitCode = 1;
}

async function get(p) { return fetch(API + p, { signal: AbortSignal.timeout(5000) }); }
// ---------- restore-drill (還原演練) ----------
const RESTORE = 'cosmetic-rh-restore';
const BACKUP_SH = path.join(ROOT, 'backend', 'deploy', 'cosmetic-v2-backup.sh');
const DRILL_TOOLS = 'command -v tar >/dev/null && command -v cmp >/dev/null && command -v gzip >/dev/null && command -v flock >/dev/null || microdnf install -y tar gzip diffutils findutils util-linux procps-ng >/dev/null 2>&1';
async function restoreDrill([setDir]) {
  const drill = path.join(STATE, 'restore-drill');
  fs.mkdirSync(drill, { recursive: true });
  let set;
  if (setDir) {
    set = path.resolve(setDir);
    for (const want of ['meta.txt', 'SHA256SUMS', 'db.sql.gz', 'uploads.tar.gz', 'grants.sql', 'counts-before.tsv', 'counts-after.tsv'])
      if (!fs.existsSync(path.join(set, want))) throw Error('Not a complete backup set (missing ' + want + '): ' + set);
  } else {
    if (!exists(NAME.db)) throw Error('Rehearsal is not running. Run "up" or "start" first, or give a backup set directory.');
    step('Back up the rehearsal database with backend/deploy/cosmetic-v2-backup.sh (synthetic uploads / secrets)');
    exec(NAME.db, DRILL_TOOLS);
    docker(['cp', BACKUP_SH, NAME.db + ':/tmp/cosmetic-v2-backup.sh']);
    // Stand-in upload and secrets folders: empty files with the names restore-check looks for, nothing secret.
    exec(NAME.db, 'rm -rf /tmp/drill-app /tmp/drill-backups && mkdir -p /tmp/drill-app/cosmetic-uploads/products /tmp/drill-app/cosmetic-secrets'
      + ' && echo drill > /tmp/drill-app/cosmetic-uploads/products/drill.txt && cd /tmp/drill-app/cosmetic-secrets && touch cosmetic-v2.env sku-approval.json sku-quote.key');
    console.log(exec(NAME.db, 'APP_HOME=/tmp/drill-app BACKUP_ROOT=/tmp/drill-backups MIN_FREE_MB=100 bash /tmp/cosmetic-v2-backup.sh').stdout.trim());
    const name = exec(NAME.db, 'ls -1 /tmp/drill-backups | grep -E "^20" | tail -n 1').stdout.trim();
    set = path.join(drill, name);
    fs.rmSync(set, { recursive: true, force: true });
    docker(['cp', NAME.db + ':/tmp/drill-backups/' + name, set]);
    exec(NAME.db, 'rm -rf /tmp/drill-app /tmp/drill-backups /tmp/cosmetic-v2-backup.sh');
  }
  if (exists(RESTORE)) docker(['rm', '-f', RESTORE], { quiet: true });
  let passed = false;
  try {
    step('Throwaway MySQL (' + RESTORE + ') and restore-check');
    ensureImage(IMAGE.mysql);
    docker(['run', '-d', '--name', RESTORE, '-e', 'MYSQL_ROOT_PASSWORD=' + crypto.randomBytes(24).toString('base64url'), IMAGE.mysql]);
    await waitFor('MySQL ready', 180, () => /ready for connections.*port: 3306/s.test(docker(['logs', RESTORE], { allowFail: true }).stderr));
    exec(RESTORE, 'umask 077; printf "[client]\nuser=root\npassword=%s\n" "$MYSQL_ROOT_PASSWORD" > /root/.my.cnf');
    exec(RESTORE, DRILL_TOOLS);
    exec(RESTORE, 'mkdir -p /tmp/set');
    // Every file of the set except secrets.tar.gz (restore-check then says the secrets stay on the server).
    for (const f of fs.readdirSync(set)) if (f !== 'secrets.tar.gz' || !setDir) docker(['cp', path.join(set, f), RESTORE + ':/tmp/set/' + f]);
    docker(['cp', BACKUP_SH, RESTORE + ':/tmp/cosmetic-v2-backup.sh']);
    const r = exec(RESTORE, 'bash /tmp/cosmetic-v2-backup.sh restore-check /tmp/set 2>&1', { allowFail: true });
    console.log(r.stdout.trim());
    passed = r.status === 0 && /RESTORE_CHECK PASS/.test(r.stdout);
  } finally {
    docker(['rm', '-f', RESTORE], { allowFail: true, quiet: true });
  }
  console.log(passed ? '\nPASS: the backup set restores (structure, grants, row counts and uploads match).' : '\nFAIL: see the restore-check lines above.');
  if (!passed) process.exitCode = 1;
}

async function waitFor(label, seconds, check) {
  for (let i = 0; i < seconds; i++) { if (await check()) return; await sleep(1000); }
  throw Error(`Timed out waiting for ${label}`);
}

async function main([cmd, ...rest]) {
  const commands = { up: () => up(rest), 'promote-admin': () => promoteAdmin(rest[0]), calendar: () => calendar(rest[0]),
    'mall-on': mallOn, 'ecpay-on': ecpayOn, 'ecpay-pay': ecpayPayOn, 'grant-points': () => grantPoints(rest[0], rest[1]), 'expire-order': () => expireOrder(rest[0]), app: () => app(rest), start, 'db-restart-check': dbRestartCheck, 'restore-drill': () => restoreDrill(rest), status, logs, web, down };
  if (!commands[cmd]) { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(5, 24).join('\n')); process.exitCode = 1; return; }
  await commands[cmd]();
}
main(process.argv.slice(2)).catch((e) => { console.error('\nERROR: ' + e.message); process.exitCode = 1; });
