// Production-mode startup gate checks with synthetic values only. Run as the service user.
// Each scenario writes an env file outside the release, starts backend/server.js with a clean
// environment, and records whether it listened (and what capabilities report) or refused.
const { spawn } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
const RELEASE = '/srv/release';
const CONF = '/home/app/cosmetic-conf';          // stands in for a root/service-owned /etc path
fs.mkdirSync(CONF, { recursive: true, mode: 0o700 });
fs.chmodSync(CONF, 0o700);

const jwt = crypto.randomBytes(48).toString('base64');
const quoteKey = crypto.randomBytes(32).toString('base64');
const future = new Date(Date.now() + 7 * 864e5).toISOString();
const past = new Date(Date.now() - 864e5).toISOString();
const base = {
  NODE_ENV: 'production', JWT_SECRET: jwt, DB_HOST: '127.0.0.1', DB_PORT: '3306',
  DB_NAME: 'cosmetic_v2', DB_USER: 'cosmetic_v2_app', DB_PASSWORD: 'synthetic-not-a-real-password',
  UPLOAD_ROOT: '/var/lib/cosmetic/uploads', MAIL_DISABLED: 'true',
};
const approval = (scopes, expiresAt = future, extra = {}) => JSON.stringify({
  version: 1, approvalId: 'SYNTHETIC-LINUX-CHECK', expiresAt,
  target: { host: '127.0.0.1', port: 3306, schema: 'cosmetic_v2' }, scopes,
  policy: { version: 'synthetic-v1', ttlSeconds: 300, maxQuantity: 10, shippingMode: 'fixed', shippingFee: '80.00',
    shippingRegions: ['臺北市|中正區'], paymentMethods: ['bank_transfer'] }, ...extra });
function file(name, content, mode = 0o600, dir = CONF) {
  const p = `${dir}/${name}`; fs.writeFileSync(p, content); fs.chmodSync(p, mode); return p;
}

let port = 39100;
function run(name, env, expect, probe) {
  return new Promise(resolve => {
    const envFile = file(`env-${port}`, Object.entries({ ...env, PORT: String(port) }).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n'));
    const p = port++;
    const child = spawn(process.execPath, ['server.js'], { cwd: RELEASE + '/backend',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, COSMETIC_ENV_FILE: envFile } });
    let out = '', settled = false;
    const finish = async (outcome) => {
      if (settled) return; settled = true;
      let detail = '';
      if (outcome === 'listening' && probe) { try { detail = await probe(p); } catch (e) { detail = 'probe error ' + e.message; } }
      child.kill('SIGTERM');
      const ok = outcome === expect && !/SECRET|synthetic-not-a-real-password|BEGIN/.test(out.replace(/JWT_SECRET/g, ''));
      const leaked = out.includes(jwt) || out.includes(quoteKey) || out.includes('synthetic-not-a-real-password');
      console.log(`${ok && !leaked ? 'PASS' : 'FAIL'} ${name}: expected ${expect}, got ${outcome}${detail ? ' — ' + detail : ''}${leaked ? ' — SECRET LEAKED IN OUTPUT' : ''}`);
      if (!(ok && !leaked)) console.log('   output: ' + out.trim().split('\n').slice(-3).join(' | ').slice(0, 300));
      resolve({ name, expect, outcome, ok: ok && !leaked, detail });
    };
    child.stdout.on('data', d => { out += d; if (/Server running/.test(out)) finish('listening'); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => finish(code === 0 ? 'exited-0' : 'refused'));
    setTimeout(() => finish('timeout'), 8000);
  });
}
const get = async (p, path) => { const r = await fetch(`http://127.0.0.1:${p}${path}`); return `${path} ${r.status} ${(await r.text()).slice(0, 120)}`; };
const probeClosed = async p => [await get(p, '/api/v2/catalog/capabilities'), await get(p, '/api/commerce/capabilities'), await get(p, '/api/v2/catalog/families')].join(' ; ');

(async () => {
  const outsideRelease = file('approval-public.json', approval(['publicRead', 'adminRead']));
  const results = [
    await run('S1 all flags off starts; features report closed', base, 'listening', probeClosed),
    await run('S2 non-empty SKU_TEST_* in production refuses', { ...base, SKU_TEST_CATALOG_READ_APPROVED: 'true' }, 'refused'),
    await run('S3 flag on without approval file refuses', { ...base, SKU_PROD_PUBLIC_READ_ENABLED: 'true' }, 'refused'),
    await run('S4 approval file mode 0644 refuses', { ...base, SKU_PROD_PUBLIC_READ_ENABLED: 'true', SKU_PROD_APPROVAL_FILE: file('approval-644.json', approval(['publicRead']), 0o644) }, 'refused'),
    await run('S5 approval file inside release dir refuses', { ...base, SKU_PROD_PUBLIC_READ_ENABLED: 'true', SKU_PROD_APPROVAL_FILE: file('approval-in-release.json', approval(['publicRead']), 0o600, RELEASE + '/backend') }, 'refused'),
    await run('S6 valid approval (publicRead+adminRead) starts', { ...base, SKU_PROD_PUBLIC_READ_ENABLED: 'true', SKU_PROD_ADMIN_READ_ENABLED: 'true', SKU_PROD_APPROVAL_FILE: outsideRelease }, 'listening', p => get(p, '/api/v2/catalog/capabilities')),
    await run('S7 expired approval refuses', { ...base, SKU_PROD_PUBLIC_READ_ENABLED: 'true', SKU_PROD_APPROVAL_FILE: file('approval-expired.json', approval(['publicRead'], past)) }, 'refused'),
    await run('S8 scope not in approval refuses', { ...base, SKU_PROD_PUBLIC_READ_ENABLED: 'true', SKU_PROD_ADMIN_READ_ENABLED: 'true', SKU_PROD_ADMIN_WRITE_ENABLED: 'true', SKU_PROD_APPROVAL_FILE: outsideRelease }, 'refused'),
    await run('S9 dependency violation (cart without publicRead) refuses', { ...base, SKU_PROD_CART_ENABLED: 'true', SKU_PROD_APPROVAL_FILE: file('approval-cart.json', approval(['cart'])) }, 'refused'),
  ];
  const quoteApproval = file('approval-quote.json', approval(['publicRead', 'cart', 'quote']));
  const quoteEnv = { ...base, SKU_PROD_PUBLIC_READ_ENABLED: 'true', SKU_PROD_CART_ENABLED: 'true', SKU_PROD_QUOTE_ENABLED: 'true', SKU_PROD_APPROVAL_FILE: quoteApproval };
  results.push(
    await run('S10 quote key reused as JWT_SECRET refuses', { ...quoteEnv, JWT_SECRET: quoteKey, SKU_PROD_QUOTE_KEY_FILE: file('quote-same.key', quoteKey) }, 'refused'),
    await run('S11 quote key wrong length refuses', { ...quoteEnv, SKU_PROD_QUOTE_KEY_FILE: file('quote-short.key', crypto.randomBytes(16).toString('base64')) }, 'refused'),
    await run('S12 valid quote key starts', { ...quoteEnv, SKU_PROD_QUOTE_KEY_FILE: file('quote-ok.key', quoteKey) }, 'listening', p => get(p, '/api/v2/catalog/capabilities')),
    await run('S13 SKU_PROD flag under NODE_ENV=test refuses', { ...base, NODE_ENV: 'test', DB_NAME: 'cosmetic_e2e_linux', SKU_PROD_PUBLIC_READ_ENABLED: 'true' }, 'refused'),
    await run('S14 COMMERCE_RELEASE_ENABLED with incomplete config refuses (no listener)', { ...base, COMMERCE_RELEASE_ENABLED: 'true' }, 'refused'),
  );
  fs.writeFileSync('/tmp/startup-check.json', JSON.stringify(results, null, 2));
  console.log(`\n${results.filter(r => r.ok).length}/${results.length} PASS`);
  process.exitCode = results.every(r => r.ok) ? 0 : 1;
})();
