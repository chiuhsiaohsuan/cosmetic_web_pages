'use strict';
// 系統狀態: is the commerce worker running, and how much of the monthly LINE message quota is used.
// The worker (a separate PM2 process) writes its state to a small JSON file every cycle; the API reads it.
// It also counts ECPay payment notices the API could not accept (bad check code / could not be saved).
// When COMMERCE_ALERT_EMAIL is set, the API checks every 5 minutes and e-mails the admin once per problem.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const statusFile = (env) => env.COMMERCE_WORKER_STATUS_FILE
  || path.join(os.tmpdir(), 'cosmetic-commerce-worker-' + String(env.DB_NAME || 'db').replace(/[^\w-]/g, '') + '.json');

function writeWorkerStatus(env, state) {
  const file = statusFile(env), tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

/**
 * ok | stale (no news for 10 min or 3 cycles) | halted | stopped | config_error | missing (never reported).
 * A stop shorter than 2 minutes is a restart and still counts as ok.
 */
function readWorkerStatus(env, now = new Date()) {
  let s;
  try { s = JSON.parse(fs.readFileSync(statusFile(env), 'utf8')); } catch { return { state: 'missing' }; }
  const at = Date.parse(s.at), age = now.getTime() - at;
  if (!Number.isFinite(at)) return { state: 'missing' };
  const base = { at: new Date(at).toISOString(), lineDelivery: s.lineDelivery || null };
  if (s.status === 'halted' || s.status === 'config_error') return { ...base, state: s.status, detail: s.detail || null };
  if (s.status === 'stopped' || s.status === 'disabled') return { ...base, state: age > 2 * 60000 ? 'stopped' : 'ok' };
  const interval = Number(s.intervalSeconds) || 60;
  return { ...base, state: age > Math.max(10 * 60000, 3 * interval * 1000) ? 'stale' : 'ok' };
}

/**
 * The site watchdog (tools/site-watchdog.cjs, cron every 5 minutes) writes its state file on every run; it is what mails
 * when this API is down. off = never installed here (no file); stale = no run for 20 minutes (cron off, or the node
 * path in the cron file no longer exists), so a later API or database failure would go unannounced.
 */
const watchdogFile = (env) => env.WATCHDOG_STATE_FILE || path.join(os.homedir(), '.cosmetic-v2-watchdog.json');
const WATCHDOG_STALE_MS = 20 * 60000;
function readWatchdog(env, now = new Date()) {
  let s;
  try { s = JSON.parse(fs.readFileSync(watchdogFile(env), 'utf8')); } catch (e) { return { state: e?.code === 'ENOENT' ? 'off' : 'stale' }; }
  const at = Date.parse(s?.at);
  if (!Number.isFinite(at)) return { state: 'stale' };
  return { state: now.getTime() - at > WATCHDOG_STALE_MS ? 'stale' : 'ok', at: new Date(at).toISOString() };
}

function createHealth({ env, fetchImpl = globalThis.fetch, now = () => new Date(), mailer = null, log = console.error }) {
  let quotaCache = null;
  /** {enabled:false} | {enabled:true, used, limit (null = unlimited)} | {enabled:true, error:true}. Cached 5 minutes. */
  async function lineQuota() {
    if (env.COMMERCE_LINE_SEND_APPROVED !== 'true' || !env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN) return { enabled: false };
    if (quotaCache && now().getTime() - quotaCache.at < 5 * 60000) return quotaCache.value;
    const get = async (url) => {
      const r = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN } });
      if (!r.ok) throw Error('LINE quota HTTP ' + r.status);
      return r.json();
    };
    let value;
    try {
      const [quota, usage] = await Promise.all([get('https://api.line.me/v2/bot/message/quota'), get('https://api.line.me/v2/bot/message/quota/consumption')]);
      value = { enabled: true, used: Number(usage.totalUsage) || 0, limit: quota.type === 'limited' ? Number(quota.value) : null };
    } catch { value = { enabled: true, error: true }; }
    quotaCache = { at: now().getTime(), value };
    return value;
  }
  // Payment notices refused in the last 30 minutes. A burst ends after 30 quiet minutes; each burst is mailed once.
  let refused = [], burst = null;
  function noteCallbackFailure(kind) {
    const t = now().getTime();
    refused = refused.filter((r) => t - r.at < CALLBACK_WINDOW_MS);
    if (!refused.length) burst = new Date(t).toISOString();
    refused.push({ at: t, kind: kind === 'mac' ? 'mac' : 'apply' });
  }
  function payments() {
    const t = now().getTime();
    refused = refused.filter((r) => t - r.at < CALLBACK_WINDOW_MS);
    const mac = refused.filter((r) => r.kind === 'mac').length;
    return { mac, apply: refused.length - mac, since: refused.length ? burst : null };
  }
  async function status() {
    return { worker: readWorkerStatus(env, now()), line: await lineQuota(), payments: payments(), watchdog: readWatchdog(env, now()) };
  }

  // Problems worth an e-mail. Each key is mailed once; a worker problem may be mailed again after it recovers.
  function problems(s) {
    const list = [];
    if (s.worker.state !== 'ok') list.push({ key: 'worker:' + s.worker.state + ':' + (s.worker.at || ''), text: WORKER_TEXT[s.worker.state] });
    const { used, limit } = s.line;
    if (limit && used >= limit * 0.8) {
      const month = new Date(now().getTime() + 8 * 3600000).toISOString().slice(0, 7), full = used >= limit;
      list.push({ key: 'line:' + month + ':' + (full ? 100 : 80), text: `LINE 本月已用 ${used} / ${limit} 則` + (full ? '，額度已用完，之後的通知只會留在站內通知。' : '，即將用完。') });
    }
    const p = s.payments;
    if (p && p.mac + p.apply >= CALLBACK_ALERT_COUNT) list.push({ key: 'payment:' + p.since, text: paymentText(p) });
    if (s.watchdog?.state === 'stale') list.push({ key: 'watchdog:' + (s.watchdog.at || ''), text: WATCHDOG_TEXT });
    return list;
  }
  const sent = new Set();
  async function checkAndAlert() {
    const to = env.COMMERCE_ALERT_EMAIL;
    if (!to || !mailer) return [];
    const fresh = problems(await status()).filter((p) => !sent.has(p.key));
    if (!fresh.length) return [];
    await mailer.sendMail({ from: env.MAIL_FROM_NAME ? { name: env.MAIL_FROM_NAME, address: env.MAIL_FROM } : env.MAIL_FROM, to,
      subject: '【網站通知】系統狀態需要處理',
      text: fresh.map((p) => '・' + p.text).join('\n') + '\n\n請登入後台「工作總覽」查看。' });
    for (const p of fresh) sent.add(p.key);
    return fresh;
  }
  function startAlerts(intervalMs = 5 * 60000) {
    if (!env.COMMERCE_ALERT_EMAIL || !mailer) return null;
    const timer = setInterval(() => { checkAndAlert().catch((e) => log(JSON.stringify({ kind: 'commerce_alert', status: 'mail_failed', message: String(e?.message || e).slice(0, 200) }))); }, intervalMs);
    timer.unref?.();
    return timer;
  }
  return { status, lineQuota, problems, checkAndAlert, startAlerts, noteCallbackFailure };
}

// Same wording as 工作總覽 (src/app/admin/commerce/commerce-health.ts).
const WORKER_TEXT = Object.freeze({
  stale: '背景排程超過 10 分鐘沒有運作：逾期未付款取消、點數生效、LINE 推播都已暫停。',
  halted: '背景排程已停止：有一筆作業無法確認結果，需要人工確認後再啟動。',
  stopped: '背景排程已停止：逾期未付款取消、點數生效、LINE 推播都已暫停。',
  config_error: '背景排程設定錯誤，無法啟動。',
  missing: '背景排程沒有回報狀態，可能沒有在執行。',
});

// Same wording as 工作總覽 (src/app/admin/commerce/commerce-health.ts).
const WATCHDOG_TEXT = '網站監控程式超過 20 分鐘沒有執行：網站或資料庫停止時將無法寄出警示。請在主機執行 tail /home/chengyi/cosmetic-v2-watchdog.log 查看原因。';

const CALLBACK_WINDOW_MS = 30 * 60000, CALLBACK_ALERT_COUNT = 3;
// Same wording as 工作總覽 (paymentProblem in src/app/admin/commerce/commerce-health.ts).
function paymentText({ mac, apply }) {
  const parts = [];
  if (apply) parts.push(`${apply} 次無法寫入訂單（綠界會再重送幾次）`);
  if (mac) parts.push(`${mac} 次驗證失敗（可能是綠界金鑰設定錯誤，或有人偽造付款通知）`);
  return `最近 30 分鐘有 ${mac + apply} 則綠界付款通知沒有成功處理：${parts.join('、')}。付款結果可能沒有更新到訂單，請到後台「付款核對」或綠界廠商後台核對。`;
}

module.exports = { createHealth, paymentText, CALLBACK_ALERT_COUNT, writeWorkerStatus, readWorkerStatus, statusFile, WORKER_TEXT, readWatchdog, WATCHDOG_TEXT };
