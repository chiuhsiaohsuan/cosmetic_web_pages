'use strict';
const express = require('express');
const { createMemberService } = require('../services/member-profile');
const { createMemberRepository } = require('../services/member-repository');
const { createEmailCrypto } = require('../services/member-email-crypto');
const { fields, fail, email } = require('../services/member-validation');
function createMemberRouter({ pool, verifyToken, env = process.env, service, mailer: suppliedMailer, emailCrypto: suppliedCrypto } = {}) {
  const router = express.Router();
  let instance = service;
  function getService() {
    let mailer;
    if (!instance && env.MEMBER_EMAIL_CHANGE_ENABLED === 'true') {
      if (!env.MAIL_FROM) fail('MEMBER_MAIL_UNAVAILABLE', '會員寄信設定未完成', 503);
      const from = email(env.MAIL_FROM),
        transport = suppliedMailer || require('../middleware/mailer');
      mailer = {
        sendMail: (options) =>
          transport.sendMail({
            ...options,
            from: { name: env.MAIL_FROM_NAME || '', address: from },
          }),
      };
    }
    if (!instance)
      instance = createMemberService({
        repository: createMemberRepository(pool),
        comparePassword: require('bcrypt').compare,
        mailer,
        emailCrypto:
          env.MEMBER_EMAIL_CHANGE_ENABLED === 'true'
            ? suppliedCrypto || createEmailCrypto(
                Buffer.from(env.MEMBER_EMAIL_HMAC_KEY || '', 'base64'),
                Buffer.from(env.MEMBER_MAIL_ENCRYPTION_KEY || '', 'base64'),
              )
            : undefined,
      });
    return instance;
  }
  const context = (req) => ({
    userId: req.user.id,
    authVersion: req.user.auth_version,
    ip: req.ip,
  });
  function handle(feature, work) {
    return async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        if (feature === 'legacy' && Object.hasOwn(req.body || {}, 'email'))
          fail('EMAIL_CHANGE_REQUIRED', 'Email 必須使用專用驗證流程；本次資料未更新', 400);
        const flag = feature === 'legacy' ? 'MEMBER_PROFILE_ENABLED' : feature;
        if (env[flag] !== 'true' || env.MEMBER_SECURITY_ENABLED !== 'true')
          fail('MEMBER_NOT_AVAILABLE', '新版會員服務尚未開放', 503);
        const result = await work(getService(), context(req), req);
        if (result?.sessionInvalidated)
          res.clearCookie('token', {
            httpOnly: true,
            secure: env.NODE_ENV === 'production',
            sameSite: env.NODE_ENV === 'production' ? 'none' : 'lax',
            path: '/',
          });
        res.json(result);
      } catch (e) {
        const schema = ['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE'].includes(e.code);
        const status = e.status || (schema ? 503 : 500);
        res
          .status(status)
          .json({
            code: e.status
              ? e.code
              : schema
                ? 'MEMBER_SCHEMA_UNAVAILABLE'
                : 'MEMBER_OPERATION_FAILED',
            message: e.status
              ? e.message
              : schema
                ? '會員資料結構尚未準備完成'
                : '操作未確認完成，請先查詢結果，不會自動重試',
          });
      }
    };
  }
  router.use(verifyToken);
  router.get(
    '/profile',
    handle('MEMBER_PROFILE_ENABLED', (s, c) => s.getProfile(c)),
  );
  router.patch(
    '/profile',
    handle('MEMBER_PROFILE_ENABLED', (s, c, req) => s.updateProfile(c, req.body)),
  );
  router.get(
    '/addresses/by-request/:key',
    handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) => s.addressRequest(c, req.params.key)),
  );
  router.get(
    '/addresses',
    handle('MEMBER_ADDRESSES_ENABLED', (s, c) => s.listAddresses(c)),
  );
  router.post(
    '/addresses',
    handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) =>
      s.createAddress(c, req.body, req.get('Idempotency-Key')),
    ),
  );
  router.put(
    '/addresses/:id',
    handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) => s.updateAddress(c, req.params.id, req.body)),
  );
  router.delete(
    '/addresses/:id',
    handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) => s.deleteAddress(c, req.params.id, req.body)),
  );
  router.put(
    '/addresses/:id/default',
    handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) => s.setDefault(c, req.params.id, req.body)),
  );
  // 常用超商取貨門市 (schema 073), under the same switch as the home addresses.
  const Stores = require('../services/member-stores');
  router.get('/store-addresses', handle('MEMBER_ADDRESSES_ENABLED', (s, c) => Stores.list(pool, c.userId)));
  router.post('/store-addresses', handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) => Stores.create(pool, c.userId, req.body)));
  router.put('/store-addresses/:id', handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) => Stores.update(pool, c.userId, req.params.id, req.body)));
  router.delete('/store-addresses/:id', handle('MEMBER_ADDRESSES_ENABLED', (s, c, req) => Stores.remove(pool, c.userId, req.params.id, req.body)));
  router.post(
    '/email-change',
    handle('MEMBER_EMAIL_CHANGE_ENABLED', (s, c, req) => s.startEmail(c, req.body)),
  );
  router.post(
    '/email-change/:id/resend',
    handle('MEMBER_EMAIL_CHANGE_ENABLED', (s, c, req) => {
      fields(req.body, []);
      return s.resendEmail(c, req.params.id);
    }),
  );
  router.post(
    '/email-change/:id/verify',
    handle('MEMBER_EMAIL_CHANGE_ENABLED', (s, c, req) => s.verifyEmail(c, req.params.id, req.body)),
  );
  return { router, legacyProfile: handle('legacy', (s, c, req) => s.updateProfile(c, req.body)) };
}
module.exports = { createMemberRouter };
