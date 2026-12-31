'use strict';
// Production commerce worker (run under PM2 next to the API).
// Each cycle runs commerce maintenance: unpaid orders past their payment deadline are cancelled
// (stock restored), matured points activate, expired points lapse and expiry reminders are queued.
// LINE delivery of commerce notifications runs only when COMMERCE_LINE_SEND_APPROVED=true.
// 綠界物流 (ECPAY_LOGISTICS_ENABLED=true): every ECPAY_REFRESH_HOURS (default 6, 0 = off) parcels with no status
// notice for a while are asked about, in case a notice from ECPay was missed.
//
// Exit codes: 0 = disabled or stopped by signal; 3 = configuration error; 1 = crash (PM2 may restart);
//             2 = halted (unknown transaction outcome or wrong database). Do NOT auto-restart on 2:
//             an operator must check the last logged event before starting it again.
const P = require('../services/commerce-policy');
const { createWorker, createLineSender } = require('../services/commerce-worker');

const EXIT = Object.freeze({ STOPPED: 0, CONFIG: 3, HALTED: 2 });
const MAX_DISPATCH_PER_CYCLE = 20;

function settings(env) {
  const seconds = env.COMMERCE_WORKER_INTERVAL_SECONDS === undefined ? 60 : Number(env.COMMERCE_WORKER_INTERVAL_SECONDS);
  if (!Number.isInteger(seconds) || seconds < 15 || seconds > 600) throw configError('COMMERCE_WORKER_INTERVAL_SECONDS must be 15-600');
  if (!env.DB_NAME) throw configError('DB_NAME required');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(env.COMMERCE_WORKER_DB_UUID || ''))
    throw configError('COMMERCE_WORKER_DB_UUID must be the target @@server_uuid');
  const hours = env.ECPAY_REFRESH_HOURS === undefined || env.ECPAY_REFRESH_HOURS === '' ? 6 : Number(env.ECPAY_REFRESH_HOURS);
  if (!Number.isInteger(hours) || hours < 0 || hours > 48) throw configError('ECPAY_REFRESH_HOURS must be 0-48');
  return { intervalMs: seconds * 1000, lineApproved: env.COMMERCE_LINE_SEND_APPROVED === 'true',
    logisticsRefreshMs: env.ECPAY_LOGISTICS_ENABLED === 'true' ? hours * 3600000 : 0 };
}
function configError(message) { return Object.assign(Error(message), { code: 'WORKER_CONFIG' }); }

// Every connection the worker uses must be the configured schema on the configured server.
function targetVerifier(env) {
  return async (c) => {
    const [[row]] = await c.query('SELECT DATABASE() AS db, @@server_uuid AS uuid');
    if (!row || row.db !== env.DB_NAME || String(row.uuid).toLowerCase() !== env.COMMERCE_WORKER_DB_UUID.toLowerCase())
      throw Object.assign(Error('Worker database identity mismatch'), { code: 'WORKER_TARGET_MISMATCH' });
  };
}

function createDaemon({ env, pool, log = (e) => console.log(JSON.stringify(e)), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => new Date(), makeWorker = createWorker, makeSender = createLineSender, heartbeatMs = 15 * 60000,
  refreshLogistics = (p, e) => require('../services/ecpay-orders').refreshStale(p, { env: e }),
  writeStatus = (s) => require('../services/commerce-health').writeWorkerStatus(env, s) }) {
  let stopping = false;
  // The API shows this state on 工作總覽 and e-mails the admin when it goes stale or halts. Never fatal.
  let statusWarned = false;
  const report = (s) => {
    try { writeStatus({ ...s, at: now().toISOString() }); }
    catch (e) { if (!statusWarned) { statusWarned = true; log({ kind: 'commerce_worker', status: 'status_file_error', message: String(e?.message || e).slice(0, 200) }); } }
  };
  let lastLogisticsRefresh = -Infinity;
  const stop = () => { stopping = true; };

  async function run({ once = false } = {}) {
    if (env.COMMERCE_WORKER_ENABLED !== 'true') { log({ kind: 'commerce_worker', status: 'disabled', reason: 'COMMERCE_WORKER_ENABLED' }); report({ status: 'disabled' }); return EXIT.STOPPED; }
    if (!P.enabled(env)) { log({ kind: 'commerce_worker', status: 'disabled', reason: 'COMMERCE_RELEASE_ENABLED' }); report({ status: 'disabled' }); return EXIT.STOPPED; }
    let cfg;
    try { cfg = settings(env); } catch (e) { log({ kind: 'commerce_worker', status: 'config_error', message: e.message }); report({ status: 'config_error', detail: { message: e.message } }); return EXIT.CONFIG; }
    let sender = null;
    if (cfg.lineApproved) {
      try {
        sender = makeSender({ token: env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN, siteUrl: env.LINE_SITE_URL, approved: true });
      } catch {
        const message = 'LINE sender requires an access token and an https LINE_SITE_URL ending in /';
        log({ kind: 'commerce_worker', status: 'config_error', message }); report({ status: 'config_error', detail: { message } }); return EXIT.CONFIG;
      }
    }
    const worker = makeWorker({ pool, sender, verifyTarget: targetVerifier(env), env });
    const running = { status: 'running', intervalSeconds: cfg.intervalMs / 1000, lineDelivery: sender ? 'line' : 'disabled' };
    log({ kind: 'commerce_worker', status: 'started', intervalSeconds: running.intervalSeconds, lineDelivery: running.lineDelivery });
    report(running);
    let lastBeat = now().getTime();
    for (;;) {
      const outcome = await cycle(worker, sender, cfg);
      if (outcome.halted) { log({ kind: 'commerce_worker', status: 'halted', ...outcome.detail }); report({ status: 'halted', detail: outcome.detail }); return EXIT.HALTED; }
      report(running);
      // Log cycles that did something; otherwise a periodic heartbeat shows the worker is alive.
      if (outcome.report) { log({ kind: 'commerce_worker', status: 'cycle', ...outcome.report }); lastBeat = now().getTime(); }
      else if (now().getTime() - lastBeat >= heartbeatMs) { log({ kind: 'commerce_worker', status: 'heartbeat' }); lastBeat = now().getTime(); }
      if (once || stopping) break;
      await sleep(cfg.intervalMs);
      if (stopping) break;
    }
    log({ kind: 'commerce_worker', status: 'stopped' });
    report({ status: 'stopped' });
    return EXIT.STOPPED;
  }

  // One maintenance pass plus up to MAX_DISPATCH_PER_CYCLE deliveries.
  async function cycle(worker, sender, cfg = {}) {
    const report = {};
    // A missed ECPay notice must not hold up the rest: errors are reported and the next run tries again.
    if (cfg.logisticsRefreshMs && now().getTime() - lastLogisticsRefresh >= cfg.logisticsRefreshMs) {
      lastLogisticsRefresh = now().getTime();
      try {
        const r = await refreshLogistics(pool, env);
        if (r?.checked || r?.failed) report.logistics = { checked: r.checked, changed: r.changed, failed: r.failed };
      } catch (e) { report.logisticsError = errorSummary(e); }
    }
    try {
      const m = await worker.maintenance();
      if (m.status === 'halted') return halted('maintenance', m);
      const counts = { expiredOrders: m.expiredOrders?.length || 0, activatedLots: m.activated?.length || 0,
        expiredLots: m.expiredLots?.length || 0, reminders: m.reminders || 0 };
      if (Object.values(counts).some(Boolean)) report.maintenance = counts;
      // 會員等級 (084): changes made by the review, or why it failed (the rest of the run goes on).
      if (m.tiers) report.tiers = m.tiers;
      if (m.tierError) report.tierError = m.tierError; if (m.memberNumbers) report.memberNumbers = m.memberNumbers; if (m.memberNoError) report.memberNoError = m.memberNoError; if (m.followups) report.followups = m.followups; if (m.followupError) report.followupError = m.followupError; if (m.surveys) report.surveys = m.surveys; if (m.surveyError) report.surveyError = m.surveyError;
      // 評論邀請: invitations sent, or why the pass failed.
      if (m.reviewInvites) report.reviewInvites = m.reviewInvites; if (m.reviewInviteError) report.reviewInviteError = m.reviewInviteError;
      // 推薦好友: referrals rewarded (coupon and / or 094 points).
      if (m.referralRewards) report.referralRewards = m.referralRewards;
      // 綠界金流 sweep (066): payments asked about, how many turned out paid, failed queries.
      if (m.ecpay) report.ecpay = { checked: m.ecpay.checked, paid: m.ecpay.paid, errors: m.ecpay.errors };
      if (m.ecpayError) report.ecpay = { error: m.ecpayError };
    } catch (e) {
      if (fatal(e)) return halted('maintenance', e);
      report.maintenanceError = errorSummary(e);
    }
    if (sender) {
      const delivered = {};
      for (let i = 0; i < MAX_DISPATCH_PER_CYCLE && !stopping; i++) {
        let r;
        try { r = await worker.dispatchOne(); } catch (e) {
          if (fatal(e)) return halted('dispatch', e);
          report.dispatchError = errorSummary(e); break;
        }
        if (!r || r.status === 'idle') break;
        if (r.status === 'halted' || r.status === 'unknown') return halted('dispatch', r);
        delivered[r.status] = (delivered[r.status] || 0) + 1;
      }
      if (Object.keys(delivered).length) report.dispatch = delivered;
    }
    return { report: Object.keys(report).length ? report : null };
  }
  const fatal = (e) => e?.outcome === 'unknown' || e?.retryAllowed === false || e?.code === 'WORKER_TARGET_MISMATCH';
  const errorSummary = (e) => ({ code: e?.code || 'ERROR', message: String(e?.message || e).slice(0, 200) });
  const halted = (stage, e) => ({ halted: true, detail: { stage, code: e?.code || e?.status || 'HALTED', reason: e?.reason, message: e?.message ? String(e.message).slice(0, 200) : undefined } });

  return { run, stop, cycle };
}

async function main(argv = process.argv.slice(2)) {
  const mode = argv[0];
  if (argv.length !== 1 || !['--check', '--once', '--run'].includes(mode)) {
    console.error('Usage: node workers/commerce.cjs --check | --once | --run');
    return EXIT.CONFIG;
  }
  const db = require('../db'); // loads COSMETIC_ENV_FILE
  const env = process.env;
  if (env.NODE_ENV !== 'production') { console.error(JSON.stringify({ kind: 'commerce_worker', status: 'config_error', message: 'NODE_ENV=production required' })); db.end(); return EXIT.CONFIG; }
  const pool = db.promise();
  try {
    if (mode === '--check') {
      const cfg = settings(env);
      const c = await pool.getConnection();
      try { await targetVerifier(env)(c); } finally { c.release(); }
      console.log(JSON.stringify({ kind: 'commerce_worker', status: 'check_ok', enabled: env.COMMERCE_WORKER_ENABLED === 'true' && P.enabled(env),
        intervalSeconds: cfg.intervalMs / 1000, lineDelivery: cfg.lineApproved ? 'line' : 'disabled', logisticsRefreshHours: cfg.logisticsRefreshMs / 3600000,
        lineKinds: (() => { const k = require('../services/commerce-line-kinds').lineKinds(env); return k ? [...k] : 'all'; })(),
        statusFile: require('../services/commerce-health').statusFile(env) }));
      return EXIT.STOPPED;
    }
    const daemon = createDaemon({ env, pool });
    process.once('SIGINT', daemon.stop);
    process.once('SIGTERM', daemon.stop);
    return await daemon.run({ once: mode === '--once' });
  } catch (e) {
    console.error(JSON.stringify({ kind: 'commerce_worker', status: e.code === 'WORKER_TARGET_MISMATCH' ? 'halted' : 'config_error', code: e.code || 'ERROR', message: String(e.message).slice(0, 200) }));
    return e.code === 'WORKER_TARGET_MISMATCH' ? EXIT.HALTED : EXIT.CONFIG;
  } finally {
    await pool.end().catch(() => {});
  }
}

if (require.main === module) main().then((code) => { process.exitCode = code; });
module.exports = { createDaemon, targetVerifier, settings, main, EXIT };
