// Offline configuration review only: no environment mutation, database or HTTP calls.
const fs = require('node:fs');
const path = require('node:path');
function inspect(e) {
  const errors = [];
  const need = key => { if (!e[key]?.trim()) errors.push(`${key}: missing`); };
  for (const key of ['TEST_DB_USER','TEST_DB_PASSWORD','JWT_SECRET','LINE_LOGIN_CHANNEL_SECRET','LINE_MESSAGING_CHANNEL_SECRET']) need(key);
  if (!['127.0.0.1','localhost','::1'].includes(e.TEST_DB_HOST)) errors.push('TEST_DB_HOST: local loopback required');
  if (e.TEST_DB_PORT !== '33306') errors.push('TEST_DB_PORT: expected isolated local port 33306');
  if (!/^cosmetic_(copy|test)_[a-z0-9_]+$/.test(e.TEST_DB_NAME || '')) errors.push('TEST_DB_NAME: isolated test name required');
  if (!/^\d+$/.test(e.LINE_LOGIN_CHANNEL_ID || '')) errors.push('LINE_LOGIN_CHANNEL_ID: numeric ID required');
  if (!/^U[a-f0-9]{32}$/.test(e.LINE_BOT_USER_ID || '')) errors.push('LINE_BOT_USER_ID: bot user ID required');
  if (e.LINE_BINDING_ENABLED !== 'true') errors.push('LINE_BINDING_ENABLED: binding remains unavailable');
  if ((e.LINE_SENDER_MODE || 'mock') !== 'mock') errors.push('LINE_SENDER_MODE: mock required');
  let site, callback;
  for (const key of ['LINE_SITE_URL','LINE_CALLBACK_URL']) {
    try {
      const u = new URL(e[key]);
      if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || ['localhost','127.0.0.1','[::1]'].includes(u.hostname)) throw Error();
      if (key === 'LINE_SITE_URL') site = u; else callback = u;
    } catch { errors.push(`${key}: clean public HTTPS URL required`); }
  }
  if (site && site.pathname !== '/') errors.push('LINE_SITE_URL: root path required');
  if (callback && callback.pathname !== '/api/line/callback') errors.push('LINE_CALLBACK_URL: exact callback path required');
  if (site && callback && site.origin !== callback.origin) errors.push('LINE_CALLBACK_URL: same origin as site required for test plan');
  return {configuration_complete: errors.length === 0, errors, real_send_enabled: false,
    unverified: ['Provider/channel ownership and linkage','DNS/TLS/proxy and Cookie flags','channel credentials and test users','database migrations','real OAuth/webhook','friendship and delivery eligibility']};
}
function readExplicit(file) {
  const resolved = fs.realpathSync(file);
  // Refuse all .env files by that basename, including production symlinks.
  if (path.basename(resolved).toLowerCase() === '.env' || path.basename(file).toLowerCase() === '.env') throw Error('Use a separate named test settings file');
  return require('dotenv').parse(fs.readFileSync(resolved));
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 || args[0] !== '--env') throw Error('Explicit --env required');
    const report = inspect(readExplicit(args[1]));
    console.log(JSON.stringify(report, null, 2));
    if (!report.configuration_complete) process.exitCode = 2;
  } catch { console.error('Unable to review settings: supply a readable separate test file using --env; .env is forbidden. No settings values were printed.'); process.exitCode = 1; }
}
module.exports = {inspect, readExplicit};
