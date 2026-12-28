'use strict';
const express = require('express');
const S = require('../services/coupons');

// 優惠券 (schema 063). Checkout applies coupons through the quote (sku-quote); these routes are the member's
// 我的優惠券 and 後台 › 優惠券. Before 063 is applied the member sees no coupons and 後台 says the database is not updated.
const missing = (e) => e.code === 'ER_NO_SUCH_TABLE' && /coupon/.test(e.message || '');
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
    if (missing(e)) return res.status(503).json({ code: 'COUPON_SCHEMA_MISSING', message: '資料庫尚未套用 063（優惠券）' });
    // 075 adds the two 推薦好友 kinds, 082 the 'code' source; before them the value is refused as truncated.
    if (e.code === 'WARN_DATA_TRUNCATED' && /auto_issue|source|audience/.test(e.message || '')) return res.status(503).json({ code: 'COUPON_SCHEMA_MISSING', message: req.path === '/claim' ? '資料庫尚未套用 082（會員新增優惠碼）' : /"(?:blue|red|tier_blue|tier_red)"/.test(JSON.stringify(req.body || {})) ? '資料庫尚未套用 084（會員等級）' : '資料庫尚未套用 075（推薦好友券）' });
    console.error('coupons failed:', e.code || e.message);
    res.status(503).json({ code: 'COUPONS_UNAVAILABLE', message: '優惠券暫時無法使用，請稍後再試' });
  }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

function createCouponRouters({ pool, verifyToken, verifyAdmin }) {
  // 我的優惠券 (members; a guest buyer has none). Opening it also gives a 生日券 / 首購券 that is due.
  const member = express.Router();
  member.use(verifyToken, noStore);
  member.get('/', run((req) => (['admin', 'guest'].includes(req.user.role) ? { available: [], others: [] } : S.wallet(pool, req.user.id))));
  // 新增優惠碼 (082): the member keeps a typed 優惠代碼 with their coupons.
  member.post('/claim', run((req) => {
    if (['admin', 'guest'].includes(req.user.role)) { const e = new Error('請以會員帳號新增優惠碼'); e.status = 403; e.code = 'COUPON_CLAIM_NOT_ALLOWED'; throw e; }
    return S.claim(pool, req.user.id, req.body);
  }));

  // 後台 › 優惠券.
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/', run(() => S.adminList(pool)));
  admin.post('/', run((req) => S.create(pool, req.body)));
  admin.put('/:id', run((req) => S.update(pool, req.params.id, req.body)));
  admin.delete('/:id', run((req) => S.remove(pool, req.params.id, req.query.version)));
  admin.post('/:id/issue', run((req) => S.issue(pool, req.user.id, req.params.id, req.body)));
  admin.get('/:id/usage', run((req) => S.usage(pool, req.params.id, req.query.page)));
  return { member, admin };
}

module.exports = { createCouponRouters };
