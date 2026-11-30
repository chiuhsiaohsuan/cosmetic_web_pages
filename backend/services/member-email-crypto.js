'use strict';
const crypto = require('node:crypto');
function createEmailCrypto(hmacKey, encryptionKey) {
  if (
    !Buffer.isBuffer(hmacKey) ||
    hmacKey.length !== 32 ||
    !Buffer.isBuffer(encryptionKey) ||
    encryptionKey.length !== 32 ||
    hmacKey.equals(encryptionKey)
  )
    throw Object.assign(new Error('會員安全金鑰設定未完成'), {
      status: 503,
      code: 'MEMBER_KEYS_UNAVAILABLE',
    });
  const mac = (...parts) =>
    crypto.createHmac('sha256', hmacKey).update(JSON.stringify(parts)).digest('hex');
  return {
    mac,
    code: () => crypto.randomInt(0, 100000000).toString().padStart(8, '0'),
    matches: (a, b) =>
      typeof a === 'string' &&
      /^[0-9a-f]{64}$/.test(a) &&
      crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')),
    seal(id, payload) {
      const iv = crypto.randomBytes(12),
        c = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
      c.setAAD(Buffer.from(id));
      const data = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
      return JSON.stringify({
        v: 1,
        iv: iv.toString('base64'),
        tag: { data: data.toString('base64'), auth: c.getAuthTag().toString('base64') },
      });
    },
    open(id, value) {
      const p = JSON.parse(value);
      if (p.v !== 1) throw Error('Unsupported encrypted job');
      const d = crypto.createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(p.iv, 'base64'));
      d.setAAD(Buffer.from(id));
      d.setAuthTag(Buffer.from(p.tag.auth, 'base64'));
      return JSON.parse(
        Buffer.concat([d.update(Buffer.from(p.tag.data, 'base64')), d.final()]).toString('utf8'),
      );
    },
  };
}
module.exports = { createEmailCrypto };
