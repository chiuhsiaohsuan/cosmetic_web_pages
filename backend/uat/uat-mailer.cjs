'use strict';
// UAT-only mail guard (C2-B2c-C1 design; staged here, NOT installed into backend/).
// Intended location after approval: backend/uat/uat-mailer.cjs, selected by backend/middleware/mailer.js only when
// UAT_RUN_MODE=uat-local and MAIL_DISABLED is not 'true'. Production mail behaviour is untouched.
//
// Fail-closed rules:
//  1. Construction refuses unless the environment is exactly the launcher's locked UAT mail setting
//     (127.0.0.1:1026, empty credentials, fixed sender) and no SMTP override variable is present.
//  2. The transport is built here from literals only. No auth object (Mailpit sink has no SMTP AUTH),
//     no pool, no proxy, no service/url, no file/url access. Callers cannot pass transport options.
//  3. Every send: env re-checked; only from/to/cc/bcc/subject/html/text accepted; every recipient in
//     To/Cc/Bcc must be a bare address on the approved allowlist; the envelope is built here.
//  4. Final check in nodemailer's 'stream' step on mail.message.getEnvelope() — the exact list the SMTP
//     client will RCPT TO — so nothing added by compilation can slip through.
//  5. Errors carry a fixed message and code only: never the recipient, the body (verification code),
//     credentials or the SMTP server response. No queue and no retry: a rejected send leaves nothing behind.
const APPROVED_HOST = '127.0.0.1';
const APPROVED_PORT = 1026;
const FROM_ADDRESS = 'uat-noreply@example.invalid';
const RECIPIENT_RE = /^uat-reg-[0-9a-f]{16}-[a-z0-9]{1,24}@example\.invalid$/;
const MAX_ALLOWLIST = 20;
const MAX_RECIPIENTS = 3;
const ALLOWED_KEYS = Object.freeze(['from', 'to', 'cc', 'bcc', 'subject', 'html', 'text']);
// Any of these present and non-empty means something tried to point mail elsewhere.
const FORBIDDEN_ENV = Object.freeze(['MAIL_SERVICE', 'MAIL_URL', 'MAIL_SECURE', 'MAIL_PROXY', 'SMTP_URL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_SERVICE']);

function fail(code, message = 'UAT mail refused') {
  const e = new Error(message);
  e.code = code;
  return e;
}

function parseAllowlist(raw) {
  if (typeof raw !== 'string' || !raw) throw fail('UAT_MAIL_ALLOWLIST_INVALID');
  const list = raw.split(',');
  if (list.length > MAX_ALLOWLIST || list.some((a) => !RECIPIENT_RE.test(a)) || new Set(list).size !== list.length) throw fail('UAT_MAIL_ALLOWLIST_INVALID');
  return Object.freeze(new Set(list));
}

function checkEnv(env) {
  if (!env || env.UAT_RUN_MODE !== 'uat-local') throw fail('UAT_MAIL_MODE_REQUIRED');
  if (env.MAIL_DISABLED === 'true') throw fail('UAT_MAIL_DISABLED');
  if (env.MAIL_HOST !== APPROVED_HOST || env.MAIL_PORT !== String(APPROVED_PORT)) throw fail('UAT_MAIL_TARGET_REJECTED');
  if (env.MAIL_USER !== '' || env.MAIL_PASS !== '') throw fail('UAT_MAIL_CREDENTIALS_REJECTED');
  if (env.MAIL_FROM !== FROM_ADDRESS) throw fail('UAT_MAIL_SENDER_REJECTED');
  if (FORBIDDEN_ENV.some((k) => env[k] !== undefined && env[k] !== '')) throw fail('UAT_MAIL_OVERRIDE_REJECTED');
  return parseAllowlist(env.UAT_MAIL_ALLOWLIST);
}

const TRANSPORT_OPTIONS = Object.freeze({
  host: APPROVED_HOST,
  port: APPROVED_PORT,
  secure: false,
  ignoreTLS: true, // loopback sink; never negotiates STARTTLS or AUTH
  name: 'uat-backend.invalid',
  connectionTimeout: 5000,
  greetingTimeout: 5000,
  socketTimeout: 10000,
  disableFileAccess: true,
  disableUrlAccess: true,
  logger: false,
  debug: false,
});

function recipients(value, allow) {
  if (value === undefined || value === null || value === '') return [];
  const parts = typeof value === 'string' ? value.split(',').map((s) => s.trim()) : Array.isArray(value) ? value : null;
  if (!parts || parts.some((a) => typeof a !== 'string' || /[\r\n\0<>"]/.test(a) || !allow.has(a))) throw fail('UAT_MAIL_RECIPIENT_REJECTED');
  return parts;
}
function senderOk(from) {
  if (from === undefined) return true;
  if (typeof from === 'string') return from === FROM_ADDRESS || /^"[^"\r\n<>]{0,40}"\s*<uat-noreply@example\.invalid>$/.test(from);
  return !!from && typeof from === 'object' && Object.keys(from).every((k) => k === 'name' || k === 'address') && from.address === FROM_ADDRESS && (from.name === undefined || (typeof from.name === 'string' && !/[\r\n<>"]/.test(from.name)));
}

function createUatMailer({ env, nodemailer = require('nodemailer'), transportOptionsHook } = {}) {
  const allow = checkEnv(env);
  let transporter;
  try {
    // transportOptionsHook exists for offline tests only (injects an in-memory socket). The backend
    // integration in middleware/mailer.js passes { env } and nothing else (enforced by a static test).
    transporter = nodemailer.createTransport(transportOptionsHook ? transportOptionsHook({ ...TRANSPORT_OPTIONS }) : { ...TRANSPORT_OPTIONS });
  } catch {
    throw fail('UAT_MAIL_TRANSPORT_INIT_FAILED');
  }
  const t = transporter && transporter.transporter;
  if (!t || t.name !== 'SMTP' || t.options.host !== APPROVED_HOST || t.options.port !== APPROVED_PORT || t.options.secure || t.auth || t.options.auth || t.options.service || t.options.proxy || t.options.url || t.options.pool)
    throw fail('UAT_MAIL_TRANSPORT_REJECTED');
  let approvedEnvelope = null;
  transporter.use('stream', (mail, next) => {
    try {
      const envl = mail.message.getEnvelope();
      const to = envl.to || [];
      const want = approvedEnvelope;
      const ok = want && envl.from === FROM_ADDRESS && to.length === want.length && to.every((a, i) => a === want[i] && allow.has(a));
      next(ok ? null : fail('UAT_MAIL_ENVELOPE_REJECTED'));
    } catch {
      next(fail('UAT_MAIL_ENVELOPE_REJECTED'));
    }
  });

  let busy = false;
  async function send(options) {
    checkEnv(env); // refuses if the live environment was changed after start
    if (!options || typeof options !== 'object' || Object.keys(options).some((k) => !ALLOWED_KEYS.includes(k))) throw fail('UAT_MAIL_OPTION_REJECTED');
    if (!senderOk(options.from)) throw fail('UAT_MAIL_SENDER_REJECTED');
    for (const k of ['subject', 'html', 'text']) if (options[k] !== undefined && typeof options[k] !== 'string') throw fail('UAT_MAIL_OPTION_REJECTED');
    const to = recipients(options.to, allow), cc = recipients(options.cc, allow), bcc = recipients(options.bcc, allow);
    const all = [...to, ...cc, ...bcc];
    if (!to.length || all.length > MAX_RECIPIENTS || new Set(all).size !== all.length) throw fail('UAT_MAIL_RECIPIENT_REJECTED');
    if (busy) throw fail('UAT_MAIL_BUSY'); // one message at a time keeps the envelope binding unambiguous
    busy = true;
    approvedEnvelope = all;
    try {
      const info = await transporter.sendMail({ from: { name: 'UAT', address: FROM_ADDRESS }, to, ...(cc.length && { cc }), ...(bcc.length && { bcc }), subject: options.subject, html: options.html, text: options.text, envelope: { from: FROM_ADDRESS, to: all }, disableFileAccess: true, disableUrlAccess: true });
      return { accepted: info.accepted.length, rejected: info.rejected.length };
    } catch (e) {
      if (e && /^UAT_MAIL_/.test(e.code)) throw fail(e.code);
      throw fail('UAT_MAIL_SEND_FAILED', `UAT mail send failed (${e && /^[A-Z][A-Z_]{1,30}$/.test(e.code) ? e.code : 'ERROR'})`);
    } finally {
      approvedEnvelope = null;
      busy = false;
    }
  }
  return Object.freeze({
    sendMail(options, callback) {
      const p = send(options);
      if (typeof callback === 'function') {
        p.then((info) => callback(null, info), (err) => callback(err));
        return undefined;
      }
      return p;
    },
  });
}

module.exports = { createUatMailer, checkEnv, parseAllowlist, RECIPIENT_RE, FROM_ADDRESS, APPROVED_HOST, APPROVED_PORT, TRANSPORT_OPTIONS, FORBIDDEN_ENV, MAX_RECIPIENTS };
