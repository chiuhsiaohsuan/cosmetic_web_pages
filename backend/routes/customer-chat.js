'use strict';
const express = require('express');
const S = require('../services/customer-chat');
const { limiter } = require('../services/guest-buyers');

// 線上客服 (schema 076). Before 076 is applied the storefront hides the 客服 button (settings.available=false) and
// 後台 says the feature is not open yet.
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); }
  catch (e) {
    if (e.status) {
      if (e.retryAfterSeconds) res.set('Retry-After', String(e.retryAfterSeconds));
      return res.status(e.status).json({ code: e.code, message: e.message });
    }
    console.error('customer chat failed:', e.code || e.message);
    res.status(503).json({ code: 'CHAT_UNAVAILABLE', message: '線上客服暫時無法使用，請稍後再試' });
  }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

/** Runs verifyToken when a session cookie is present; an invalid or expired session simply counts as a guest. */
function optionalUser(verifyToken) {
  return (req, res, next) => {
    if (!req.cookies?.token) return next();
    let done = false;
    const finish = () => { if (!done) { done = true; next(); } };
    const quiet = { status: () => quiet, set: () => quiet, json: () => { req.user = undefined; finish(); return quiet; } };
    verifyToken(req, quiet, finish);
  };
}

function createCustomerChatRouters({ pool, verifyToken, verifyAdmin, transaction, secret = () => process.env.JWT_SECRET, now = () => new Date() }) {
  const tx = transaction || (async (work) => {
    const c = await pool.getConnection();
    try { await c.beginTransaction(); const r = await work(c); await c.commit(); return r; }
    catch (e) { try { await c.rollback(); } catch { /* keep the first error */ } throw e; }
    finally { c.release(); }
  });
  // In-memory per-IP limits on top of the per-thread counts kept in the database.
  const reads = limiter(60, 60_000), writes = limiter(20, 60_000), starts = limiter(5, 600_000);
  const limit = (check, message) => (req, res, next) => {
    if (check(String(req.ip || 'unknown'))) return next();
    res.set('Retry-After', '60');
    res.status(429).json({ code: 'CHAT_RATE_LIMITED', message });
  };

  const site = express.Router();
  site.use(noStore);
  site.get('/settings', run(async () => {
    const s = await S.settings(pool);
    const faqs = s.available ? (await S.faqs(pool)).items.map((q) => ({ id: q.id, question: q.question, answer: q.answer })) : [];
    return { available: s.available, enabled: s.available && s.enabled, hours: s.hours, note: s.note, faqs };
  }));
  site.get('/thread', limit(reads, '請求太頻繁，請稍後再試'), optionalUser(verifyToken),
    run((req) => S.thread(pool, S.visitor(req), { after: req.query.after, read: req.query.read === '1' })));
  site.post('/start', limit(starts, '建立對話的次數太多，請稍後再試'),
    run((req) => S.start(pool, { ...(req.body || {}), ip: req.ip, secret: secret(), now: now() })));
  site.post('/messages', limit(writes, '訊息送出得太快，請稍候再試'), optionalUser(verifyToken),
    run((req) => S.send(pool, S.visitor(req), { body: req.body?.body, ip: req.ip, secret: secret(), now: now(), transaction: tx })));

  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/', run((req) => S.inbox(pool, { status: req.query.status || 'waiting', page: req.query.page, q: req.query.q })));
  admin.get('/settings', run(() => S.settings(pool)));
  admin.put('/settings', run((req) => S.saveSettings(pool, req.body || {}, now())));
  // 快速回覆範本 (077).
  admin.get('/templates', run(() => S.templates(pool)));
  admin.post('/templates', run((req) => S.createTemplate(pool, req.body || {}, now())));
  admin.put('/templates/:tid', run((req) => S.updateTemplate(pool, req.params.tid, req.body || {}, now())));
  admin.delete('/templates/:tid', run((req) => S.deleteTemplate(pool, req.params.tid)));
  // 常見問題 (078).
  admin.get('/faqs', run(() => S.faqs(pool)));
  admin.post('/faqs', run((req) => S.createFaq(pool, req.body || {}, now())));
  admin.put('/faqs/:fid', run((req) => S.updateFaq(pool, req.params.fid, req.body || {}, now())));
  admin.delete('/faqs/:fid', run((req) => S.deleteFaq(pool, req.params.fid)));
  admin.get('/:id', run((req) => S.conversation(pool, req.params.id, { after: req.query.after })));
  admin.post('/:id/messages', run((req) => S.reply(pool, req.params.id, req.user.id, { body: req.body?.body, now: now(), transaction: tx })));
  admin.post('/:id/status', run((req) => S.setStatus(pool, req.params.id, req.body?.status, now())));
  return { site, admin };
}
module.exports = { createCustomerChatRouters, optionalUser };
