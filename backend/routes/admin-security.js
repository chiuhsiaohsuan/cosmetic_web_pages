'use strict';
// 後台 › 帳號安全 (schema 075): the signed-in admin's 兩步驟驗證. Codes tried here count toward a limit (10 / 15 min).
const express = require('express');
const T = require('../services/admin-totp');

function createAdminSecurityRouter({ pool, verifyToken, verifyAdmin, env = process.env }) {
  const r = express.Router();
  const tries = require('../services/guest-buyers').limiter(10, 15 * 60 * 1000);
  r.use(verifyToken, verifyAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const run = (work, limited = false) => async (req, res) => {
    if (limited && !tries(String(req.user.id))) return res.status(429).json({ code: 'OTP_RATE_LIMITED', message: '嘗試次數過多，請 15 分鐘後再試' });
    try { res.json(await work(req)); }
    catch (e) {
      if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
      console.error({ event: 'admin_security_failed', code: e.code || 'UNKNOWN' });
      res.status(503).json({ code: 'ADMIN_SECURITY_FAILED', message: '帳號安全設定暫時無法使用，請稍後再試' });
    }
  };
  r.get('/totp', run((req) => T.status(pool, req.user.id)));
  r.post('/totp/setup', run((req) => T.setup(pool, req.user.id, req.user.email || 'admin', env)));
  r.post('/totp/enable', run((req) => T.enable(pool, req.user.id, req.body?.code, env), true));
  r.post('/totp/disable', run((req) => T.disable(pool, req.user.id, req.body?.code, env), true));
  r.post('/totp/recovery', run((req) => T.newRecovery(pool, req.user.id, req.body?.code, env), true));
  return r;
}
module.exports = { createAdminSecurityRouter };
