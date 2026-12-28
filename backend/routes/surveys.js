'use strict';
const express = require('express');
const S = require('../services/surveys');
const { limiter } = require('../services/guest-buyers');
const { optionalUser } = require('./customer-chat');

// 問卷 (schema 088): 填寫 (invitation link or 公開連結, no sign-in needed for an invitation), 會員中心 › 問卷,
// and 後台 › 問卷 (設計, 發送, 結果). Before 088 every call says the database is not updated.
function sendError(res, e) {
  if (e.status) return res.status(e.status).json({ code: e.code, message: e.message, ...(e.questionId ? { questionId: e.questionId } : {}) });
  if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR') return res.status(503).json({ code: 'SURVEY_SCHEMA_MISSING', message: '資料庫尚未套用 088（問卷）' });
  console.error('surveys failed:', e.code || e.message);
  res.status(503).json({ code: 'SURVEYS_UNAVAILABLE', message: '問卷暫時無法使用，請稍後再試' });
}
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (e) { sendError(res, e); }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

function createSurveyRouters({ pool, verifyToken, verifyAdmin, now = () => new Date() }) {
  // In-memory per-IP limits: reading a form, and answering (a 公開連結 can be answered without an account).
  const reads = limiter(120, 60_000), writes = limiter(10, 600_000);
  const limit = (check) => (req, res, next) => {
    if (check(String(req.ip || 'unknown'))) return next();
    res.set('Retry-After', '60');
    res.status(429).json({ code: 'SURVEY_RATE_LIMITED', message: '操作過於頻繁，請稍後再試' });
  };
  const ref = (req) => (req.params.token ? { by: 'invitation', token: req.params.token } : { by: 'link', code: req.params.code });

  const site = express.Router();
  site.use(noStore);
  site.get('/i/:token', limit(reads), optionalUser(verifyToken), run((req) => S.form(pool, ref(req), req.user, { now: now() })));
  site.post('/i/:token', limit(writes), optionalUser(verifyToken), run((req) => S.submit(pool, ref(req), req.user, req.body, { now: now() })));
  site.get('/p/:code', limit(reads), optionalUser(verifyToken), run((req) => S.form(pool, ref(req), req.user, { now: now() })));
  site.post('/p/:code', limit(writes), optionalUser(verifyToken), run((req) => S.submit(pool, ref(req), req.user, req.body, { now: now() })));

  const member = express.Router();
  member.use(verifyToken, noStore);
  member.get('/', run((req) => (req.user.role === 'member' ? S.memberList(pool, req.user.id, { now: now() }) : { available: true, pending: [], answered: 0 })));

  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/', run(() => S.adminList(pool)));
  admin.post('/', run((req) => S.create(pool, req.user.id, req.body)));
  admin.get('/:id', run((req) => S.adminGet(pool, req.params.id)));
  admin.put('/:id', run((req) => S.update(pool, req.user.id, req.params.id, req.body)));
  admin.put('/:id/status', run((req) => S.setStatus(pool, req.user.id, req.params.id, req.body)));
  admin.post('/:id/duplicate', run((req) => S.duplicate(pool, req.user.id, req.params.id)));
  admin.delete('/:id', run((req) => S.remove(pool, req.params.id)));
  admin.get('/:id/send-preview', run((req) => S.sendPreview(pool, req.params.id, req.query)));
  admin.post('/:id/send', run((req) => S.send(pool, req.params.id, req.body, { now: now() })));
  admin.get('/:id/report', run((req) => S.report(pool, req.params.id, req.query)));
  admin.get('/:id/responses', run((req) => S.responses(pool, req.params.id, req.query)));
  admin.get('/:id/export', async (req, res) => {
    try {
      const { title, csv } = await S.exportCsv(pool, req.params.id, req.query);
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="survey-${req.params.id}.csv"; filename*=UTF-8''${encodeURIComponent(title + '.csv')}`);
      res.send(csv);
    } catch (e) { sendError(res, e); }
  });
  return { site, member, admin };
}

module.exports = { createSurveyRouters };
