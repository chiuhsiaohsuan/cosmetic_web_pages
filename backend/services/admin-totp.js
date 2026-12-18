'use strict';
/**
 * 後台兩步驟驗證 (schema 075): an admin may turn on a time-based code (TOTP, RFC 6238: SHA-1, 6 digits, 30 s) from an
 * authenticator app. Once on, signing in to the admin account needs the password and the current code (or one of 8
 * single-use 備用碼). The secret is kept encrypted (AES-256-GCM, key derived from JWT_SECRET); a code is accepted once
 * (last_step) and one step either side of now. Lost phone and 備用碼: the DBA deletes the admin_totp row.
 * Before 075 the table does not exist: sign-in works as before and the page says the feature is not open.
 */
const crypto = require('node:crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30, DIGITS = 6, ISSUER = '承檍後台';
const RECOVERY = 8, RECOVERY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const fail = (code, message, status = 400) => { throw Object.assign(Error(message), { code, status }); };

function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s.replace(/=+$/, '')) {
    const i = B32.indexOf(ch);
    if (i < 0) throw Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
/** The code for one 30-second step. */
function code(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 10 ** DIGITS)).padStart(DIGITS, '0');
}
/** The step a typed code matches (now, or one step either side), later than lastStep; null if none. */
function match(secret, typed, nowMs, lastStep = 0) {
  if (typeof typed !== 'string' || !/^\d{6}$/.test(typed)) return null;
  const now = Math.floor(nowMs / 1000 / STEP);
  for (const step of [now, now - 1, now + 1]) {
    if (step <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(code(secret, step)), Buffer.from(typed))) return step;
  }
  return null;
}

function key(env) {
  if (!env.JWT_SECRET) fail('ADMIN_TOTP_KEY_MISSING', '兩步驟驗證金鑰尚未設定', 503);
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(env.JWT_SECRET), Buffer.from('cosmetic-admin-totp'), Buffer.from('v1'), 32));
}
function seal(env, userId, secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(env), iv);
  c.setAAD(Buffer.from('admin-totp:' + userId));
  const data = Buffer.concat([c.update(secret), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function open(env, userId, sealed) {
  const [iv, tag, data] = String(sealed).split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(env), iv);
  d.setAAD(Buffer.from('admin-totp:' + userId));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const normaliseRecovery = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/[\s-]/g, '') : '');
function recoveryCodes() {
  return Array.from({ length: RECOVERY }, () => {
    const raw = Array.from(crypto.randomBytes(8), (b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join('');
    return raw.slice(0, 4) + '-' + raw.slice(4);
  });
}
const hashes = (v) => { try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) ? a : []; } catch { return []; } };

async function row(pool, userId) {
  const [[r]] = await pool.query('SELECT secret_enc,enabled_at,last_step,recovery_hashes FROM admin_totp WHERE user_id=?', [userId]);
  return r || null;
}

async function status(pool, userId) {
  try {
    const r = await row(pool, userId);
    return { available: true, enabled: !!r?.enabled_at, recoveryLeft: r?.enabled_at ? hashes(r.recovery_hashes).length : 0 };
  } catch (e) {
    if (missing(e)) return { available: false, enabled: false, recoveryLeft: 0 };
    throw e;
  }
}

/** Starts (or restarts) setting it up: a new secret, kept until the first code confirms it. */
async function setup(pool, userId, email, env) {
  const r = await row(pool, userId).catch((e) => { if (missing(e)) fail('ADMIN_TOTP_NOT_READY', '資料庫尚未套用 075（兩步驟驗證）', 503); throw e; });
  if (r?.enabled_at) fail('ADMIN_TOTP_ALREADY_ON', '兩步驟驗證已開啟', 409);
  const secret = crypto.randomBytes(20), sealed = seal(env, userId, secret);
  await pool.query(`INSERT INTO admin_totp(user_id,secret_enc,enabled_at,last_step,recovery_hashes,created_at,updated_at) VALUES(?,?,NULL,0,NULL,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
ON DUPLICATE KEY UPDATE secret_enc=IF(enabled_at IS NULL,VALUES(secret_enc),secret_enc),updated_at=UTC_TIMESTAMP(3)`, [userId, sealed]);
  const b32 = base32(secret);
  const label = encodeURIComponent(`${ISSUER}:${email}`);
  return { secret: b32.match(/.{1,4}/g).join(' '), uri: `otpauth://totp/${label}?secret=${b32}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}` };
}

/** Confirms the setup with a code from the app; returns the 備用碼 (shown once). */
async function enable(pool, userId, typed, env, now = Date.now()) {
  const r = await row(pool, userId);
  if (!r || r.enabled_at) fail('ADMIN_TOTP_NO_SETUP', '請重新開始設定', 409);
  const step = match(open(env, userId, r.secret_enc), String(typed ?? '').trim(), now);
  if (step === null) fail('ADMIN_TOTP_INVALID', '驗證碼不正確，請確認手機時間正確後再試');
  const codes = recoveryCodes();
  const [u] = await pool.query('UPDATE admin_totp SET enabled_at=UTC_TIMESTAMP(3),last_step=?,recovery_hashes=?,updated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND enabled_at IS NULL',
    [step, JSON.stringify(codes.map((c) => hash(c.replace('-', '')))), userId]);
  if (u.affectedRows !== 1) fail('ADMIN_TOTP_NO_SETUP', '請重新開始設定', 409);
  return { enabled: true, recoveryCodes: codes };
}

/**
 * Checks a code for an admin signing in: { required: false } when 2FA is off (or before 075); otherwise { required: true,
 * ok } where ok means the code (TOTP, or a 備用碼 used up now) was right.
 */
async function check(pool, userId, typed, env, now = Date.now()) {
  let r;
  try { r = await row(pool, userId); } catch (e) { if (missing(e)) return { required: false }; throw e; }
  if (!r?.enabled_at) return { required: false };
  const value = typeof typed === 'string' ? typed.trim() : '';
  if (!value) return { required: true, ok: false };
  if (/^\d{6}$/.test(value)) {
    const step = match(open(env, userId, r.secret_enc), value, now, Number(r.last_step));
    if (step === null) return { required: true, ok: false };
    const [u] = await pool.query('UPDATE admin_totp SET last_step=?,updated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND last_step<?', [step, userId, step]);
    return { required: true, ok: u.affectedRows === 1 };
  }
  const list = hashes(r.recovery_hashes), h = hash(normaliseRecovery(value));
  if (!list.includes(h)) return { required: true, ok: false };
  const left = list.filter((x) => x !== h);
  const [u] = await pool.query('UPDATE admin_totp SET recovery_hashes=?,updated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND recovery_hashes=CAST(? AS JSON)',
    [JSON.stringify(left), userId, JSON.stringify(list)]);
  return { required: true, ok: u.affectedRows === 1, recoveryUsed: true, recoveryLeft: left.length };
}

/** Turns it off; needs a current code (or a 備用碼). */
async function disable(pool, userId, typed, env, now = Date.now()) {
  const c = await check(pool, userId, typed, env, now);
  if (!c.required) fail('ADMIN_TOTP_OFF', '兩步驟驗證尚未開啟', 409);
  if (!c.ok) fail('ADMIN_TOTP_INVALID', '驗證碼不正確');
  await pool.query('DELETE FROM admin_totp WHERE user_id=?', [userId]);
  return { enabled: false };
}

/** New 備用碼 (the old ones stop working); needs a current code. */
async function newRecovery(pool, userId, typed, env, now = Date.now()) {
  const c = await check(pool, userId, typed, env, now);
  if (!c.required) fail('ADMIN_TOTP_OFF', '兩步驟驗證尚未開啟', 409);
  if (!c.ok) fail('ADMIN_TOTP_INVALID', '驗證碼不正確');
  const codes = recoveryCodes();
  await pool.query('UPDATE admin_totp SET recovery_hashes=?,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?', [JSON.stringify(codes.map((x) => hash(x.replace('-', '')))), userId]);
  return { recoveryCodes: codes };
}

module.exports = { status, setup, enable, check, disable, newRecovery, code, match, base32, unbase32, STEP };
