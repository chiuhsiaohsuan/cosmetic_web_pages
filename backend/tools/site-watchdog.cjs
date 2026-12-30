#!/usr/bin/env node
'use strict';
// Site watchdog, run by cron every 5 minutes (deploy/cosmetic-v2-watchdog.cron), independent of the API and PM2:
// the API's own alerts (services/commerce-health.js) cannot mail while the API itself is down.
// Checks: the API answers on 127.0.0.1, the database accepts a login (same account and options as the API),
// and the disk has room. A problem is mailed to COMMERCE_ALERT_EMAIL after it fails two runs in a row,
// again every 6 hours while it lasts, and once more when it clears. State lives in a small JSON file.
// Prints nothing unless something changed, so the cron log stays short.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const FAILS_BEFORE_ALERT = 2;
const REMIND_MS = 6 * 3600000;
const MIN_FREE_BYTES = 2 * 1024 ** 3;

const TEXT = Object.freeze({
  api: '網站 API 沒有回應：前台與後台目前都無法使用。',
  db: '資料庫無法登入：網站無法讀寫訂單與會員資料。',
  disk: '主機硬碟空間不足 2 GB：備份與上傳圖片可能失敗。',
});
const NAME = Object.freeze({ api: '網站 API', db: '資料庫', disk: '硬碟空間' });
const FIX = '可以先在主機執行 pm2 ls 與 pm2 logs cosmetic-api --lines 30 --nostream --err 查看原因。';

/** Pure: next state and the mails to send, given this run's results ({api:true|false|null(skipped), db, disk}). */
function evaluate(prev, results, nowMs) {
  const state = { checks: {} }, mails = [];
  for (const [key, ok] of Object.entries(results)) {
    if (ok === null) { if (prev?.checks?.[key]) state.checks[key] = prev.checks[key]; continue; }
    const before = prev?.checks?.[key] || { fails: 0, alertedAt: null, since: null };
    if (ok) {
      if (before.alertedAt) mails.push({ key, kind: 'recovered', since: before.since });
      state.checks[key] = { fails: 0, alertedAt: null, since: null };
      continue;
    }
    const cur = { fails: before.fails + 1, alertedAt: before.alertedAt, since: before.since || new Date(nowMs).toISOString() };
    if (cur.fails >= FAILS_BEFORE_ALERT && (!cur.alertedAt || nowMs - Date.parse(cur.alertedAt) >= REMIND_MS)) {
      mails.push({ key, kind: cur.alertedAt ? 'still' : 'down', since: cur.since });
      cur.alertedAt = new Date(nowMs).toISOString();
    }
    state.checks[key] = cur;
  }
  return { state, mails };
}

const taipei = (iso) => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');

/** Pure: one e-mail for all of this run's changes. */
function composeMail(mails, host) {
  const down = mails.filter((m) => m.kind !== 'recovered'), up = mails.filter((m) => m.kind === 'recovered');
  const lines = [];
  for (const m of down) lines.push(`・${TEXT[m.key]}（從 ${taipei(m.since)} 開始${m.kind === 'still' ? '，仍未恢復' : ''}）`);
  for (const m of up) lines.push(`・已恢復：${NAME[m.key]}（${taipei(m.since)} 開始的問題已排除）`);
  const subject = down.length ? '【網站警示】網站目前有問題需要處理' : '【網站通知】網站已恢復正常';
  const text = lines.join('\n') + (down.length ? '\n\n' + FIX : '') + `\n\n（主機 ${host} 每 5 分鐘自動檢查）`;
  return { subject, text };
}

async function checkApi(env, fetchImpl = globalThis.fetch) {
  try {
    const r = await fetchImpl(`http://127.0.0.1:${Number(env.PORT || 3000)}/api/commerce/capabilities`, { signal: AbortSignal.timeout(10000) });
    return r.ok;
  } catch { return false; }
}

async function checkDb(env) {
  let c;
  try {
    c = await require('mysql2/promise').createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER,
      password: env.DB_PASSWORD, database: env.DB_NAME, connectTimeout: 5000,
      ...require('../services/mysql-loopback-auth').loopbackAuthOptions(env.DB_HOST) });
    await c.query('SELECT 1');
    return true;
  } catch { return false; } finally { if (c) c.destroy(); }
}

function checkDisk(dir = '/') {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize >= MIN_FREE_BYTES; } catch { return null; }
}

async function main() {
  const envFile = process.env.COSMETIC_ENV_FILE;
  if (!envFile) { console.error('Set COSMETIC_ENV_FILE'); process.exitCode = 3; return; }
  require('dotenv').config({ path: envFile, quiet: true });
  const env = process.env;
  const stateFile = env.WATCHDOG_STATE_FILE || path.join(os.homedir(), '.cosmetic-v2-watchdog.json');
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first run */ }
  const results = { api: await checkApi(env), db: await checkDb(env), disk: checkDisk() };
  const nowMs = Date.now(), { state, mails } = evaluate(prev, results, nowMs);
  state.at = new Date(nowMs).toISOString();
  if (mails.length) {
    const stamp = new Date(nowMs).toISOString();
    if (!env.COMMERCE_ALERT_EMAIL) console.error(stamp, 'COMMERCE_ALERT_EMAIL not set; not mailed:', mails.map((m) => m.kind + ':' + m.key).join(' '));
    else {
      try {
        const { subject, text } = composeMail(mails, os.hostname());
        await require('../middleware/mailer').sendMail({ from: env.MAIL_FROM_NAME ? { name: env.MAIL_FROM_NAME, address: env.MAIL_FROM } : env.MAIL_FROM,
          to: env.COMMERCE_ALERT_EMAIL, subject, text });
        console.log(stamp, 'mailed', mails.map((m) => m.kind + ':' + m.key).join(' '));
      } catch (e) {
        // Not sent: keep the previous alert state so the next run tries again (down, reminder or recovery).
        for (const m of mails) {
          if (m.kind === 'recovered') state.checks[m.key] = { ...prev.checks[m.key], fails: 0 };
          else state.checks[m.key].alertedAt = prev?.checks?.[m.key]?.alertedAt || null;
        }
        console.error(stamp, 'mail failed:', String(e?.message || e).slice(0, 200));
      }
    }
  }
  const tmp = stateFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(tmp, stateFile);
}

if (require.main === module) main().catch((e) => { console.error(String(e?.stack || e)); process.exitCode = 1; });
module.exports = { evaluate, composeMail, checkApi, checkDisk, TEXT, FAILS_BEFORE_ALERT, REMIND_MS };
