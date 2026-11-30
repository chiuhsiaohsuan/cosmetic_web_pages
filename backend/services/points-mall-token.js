'use strict';
const crypto = require('node:crypto');
const S = require('./points-mall-snapshot');
const PURPOSE = 'points-mall-shipping-confirmation-v1';
function invalid() { throw Object.assign(Error('報價無效或已過期，請重新報價'), { code: 'POINTS_MALL_TOKEN_INVALID', status: 409 }); }
function codec(secret, clock = Date.now) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32 || typeof clock !== 'function')
    throw Error('Independent 32-byte points mall key and clock required');
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, PURPOSE, 'aes-256-gcm', 32));
  function now() { const n = clock(); if (!Number.isSafeInteger(n) || n < 0) invalid(); return n; }
  return Object.freeze({
    issue(envelope, ttlSeconds = 300) {
      if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 3600) invalid();
      const at = now(), exp = at + ttlSeconds * 1000;
      if (!Number.isSafeInteger(exp)) invalid();
      const payload = { purpose: PURPOSE, v: 1, iat: at, exp, envelope: S.canonicalEnvelope(envelope) };
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(PURPOSE));
      const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
    },
    read(token, actor) {
      try {
        if (typeof token !== 'string' || token.length < 60 || token.length > 16000 || !/^[\w-]+$/.test(token)) invalid();
        const raw = Buffer.from(token, 'base64url');
        if (raw.toString('base64url') !== token) invalid();
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        decipher.setAAD(Buffer.from(PURPOSE)); decipher.setAuthTag(raw.subarray(12, 28));
        const value = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
        const at = now();
        if (value.purpose !== PURPOSE || value.v !== 1 || !Number.isSafeInteger(value.iat) ||
            !Number.isSafeInteger(value.exp) || value.iat < 0 || value.iat > at || value.exp <= at ||
            value.exp <= value.iat || value.exp - value.iat > 3600000) invalid();
        const envelope = S.canonicalEnvelope(value.envelope);
        if (!actor || envelope.ownerId !== actor.ownerId || envelope.authVersion !== actor.authVersion) invalid();
        return envelope;
      } catch { invalid(); }
    },
  });
}
module.exports = { codec };
