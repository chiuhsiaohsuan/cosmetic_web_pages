const express = require('express');
const { service, settings, signatureValid } = require('../services/line');
const orders = require('../services/orders');
const getService = req => service({ pool: orders.pool, transaction: orders.transaction, ...(req.app.locals.lineTestDependencies || {}) });
const router = express.Router();
router.use(require('../middleware/verifyToken'));
router.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); next(); });
router.use((req,res,next)=>{
  const cfg=settings();
  if(cfg.enabled){
    const callback=new URL(cfg.callback),site=new URL(cfg.site);
    if(req.get('host')!==callback.host)return res.status(403).json({message:'LINE 入口不符'});
    if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.get('origin')!==site.origin)
      return res.status(403).json({message:'LINE 來源不符'});
  }
  next();
});
// Do not log raw SQL errors here: OAuth secrets/state may appear in SQL parameters.
const run = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status || 500).json({ message: e.status ? e.message : 'LINE 設定暫時無法更新，請稍後重試' }); } };
router.get('/status', run(req => getService(req).status(req.user.id)));
// returnTo 'liff': after binding, go back to the LINE member entrance (/liff/member) instead of /member.
const returnCookie = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax', path: '/api/line' };
const returnPath = req => (req.cookies?.line_return === 'liff' ? '/liff/member' : '/member');
router.post('/bind', (req, res, next) => {
  if (req.body?.returnTo === 'liff') res.cookie('line_return', 'liff', { ...returnCookie, maxAge: 15 * 60 * 1000 });
  else res.clearCookie('line_return', returnCookie);
  next();
}, run(req => getService(req).start(req.user.id, req.cookies.token, req.body.consent)));
router.delete('/binding', run(req => getService(req).change(req.user.id, false, true)));
router.put('/notifications', run(req => getService(req).change(req.user.id, req.body.enabled)));
router.get('/callback', async (req, res) => {
  try {
    await getService(req).complete(req.user.id, req.cookies.token, req.query.state, req.query.code);
    const url = new URL(returnPath(req), settings().site); res.clearCookie('line_return', returnCookie); url.searchParams.set('line', 'linked'); res.redirect(303, url.href);
  } catch (e) {
    // Return to the configured front-end origin, not /member on the API origin.
    // Only allowlisted static status codes cross this boundary; never echo provider data.
    if(settings().site){
      const url=new URL(returnPath(req),settings().site);res.clearCookie('line_return',returnCookie);
      url.searchParams.set('line',e.phase==='friendship'||(typeof e.code==='string'&&e.code.startsWith('friendship_'))?'friendship_failed':'failed');
      return res.redirect(303,url.href);
    }
    // Static, non-interpolated error page; no code, state or identity echoed.
    res.status(e.status || 500).type('html').send('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>LINE 綁定未完成</title><h1>LINE 綁定未完成</h1><p>要求可能已過期、已使用、登入工作階段不符，或帳號已有綁定。請回會員中心檢查或解除原綁定後重新操作。</p><a href="/member">回會員中心</a></html>');
  }
});
async function webhook(req, res) {
  res.set('Cache-Control', 'no-store');
  const reject = (status, reason, destination) => {
    req.app?.locals?.lineWebhookDiagnostic?.({ status, reason, destination });
    return res.sendStatus(status);
  };
  if (!process.env.LINE_MESSAGING_CHANNEL_SECRET) return res.sendStatus(503);
  if (!signatureValid(req.body, req.get('x-line-signature'), process.env.LINE_MESSAGING_CHANNEL_SECRET)) return res.sendStatus(401);
  if (!/^U[a-f0-9]{32}$/.test(process.env.LINE_BOT_USER_ID || '')) return res.sendStatus(503);
  let body; try { body = JSON.parse(req.body.toString('utf8')); } catch { return reject(400, 'invalid_json'); }
  if (!body || !Array.isArray(body.events) || body.events.length > 100) return reject(400, 'invalid_events');
  if (body.destination !== process.env.LINE_BOT_USER_ID) return reject(400, 'destination_mismatch', body.events.length === 0 && /^U[a-f0-9]{32}$/.test(body.destination || '') ? body.destination : undefined);
  // Explicit diagnostic mode when the isolated database is unavailable. Never acknowledge real events.
  if(req.app?.locals?.lineWebhookVerificationOnly===true) return res.sendStatus(body.events.length===0?200:503);
  try {
    // LINE 簽章和 destination 驗證成功後才記錄事件
    req.app?.locals?.lineWebhookEventDiagnostic?.(body.events);

    // 保留原本的 Webhook 處理
    await getService(req).webhook(body.events);

    res.sendStatus(200);
  } catch (e) {
    res.sendStatus(e.status || 500);
  }
}
module.exports = { router, webhook };
