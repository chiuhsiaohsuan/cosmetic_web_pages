'use strict';
// 前台錯誤回報: the storefront sends errors from the page (see src/app/shared/client-errors.ts); they are written to the
// server log (pm2) as event client_error. No database. Only the site's own origin, small bodies, and a few per visitor.
const express = require('express');
const { limiter } = require('../services/guest-buyers');

const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max) : '');

function createClientErrorsRouter({ env = process.env, log = (x) => console.warn(x) } = {}) {
  const r = express.Router();
  const perVisitor = limiter(20, 60 * 60 * 1000), overall = limiter(300, 60 * 60 * 1000);
  const origins = new Set(require('../services/cors-origins').allowedOrigins(env));
  r.post('/', express.text({ type: () => true, limit: '8kb' }), (req, res) => {
    if (!origins.has(req.get('origin') || '')) return res.status(403).end();
    if (!perVisitor(String(req.ip || 'unknown')) || !overall('all')) return res.status(429).end();
    let body;
    try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { return res.status(400).end(); }
    const message = clean(body?.message, 300);
    if (!message) return res.status(400).end();
    log({ event: 'client_error', page: clean(body.page, 200).replace(/[?#].*$/, ''), name: clean(body.name, 60), message,
      stack: clean(body.stack, 2000), ua: clean(req.get('user-agent'), 200) });
    res.status(204).end();
  });
  r.use((err, _req, res, _next) => res.status(err.status === 413 ? 413 : 400).end());
  return r;
}
module.exports = { createClientErrorsRouter };
