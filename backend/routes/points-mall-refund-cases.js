'use strict';
const express = require('express');
const SV = require('../services/sku-validation');

function createPointsMallRefundCasesRouter({ application = null, verifyToken = null,
  verifyAdmin = null, csrf = null, readApproved = false, lookupApproved = false,
  writeApproved = false } = {}) {
  if (![readApproved, lookupApproved, writeApproved].every(value => typeof value === 'boolean'))
    throw Error('Approval values must be explicit booleans');
  if (writeApproved && (!readApproved || !lookupApproved))
    throw Error('Case resolution requires approved reads and request lookup');
  if ((readApproved || lookupApproved || writeApproved) && (!application ||
      (readApproved && typeof application.listOpen !== 'function') ||
      (lookupApproved && typeof application.lookup !== 'function') ||
      typeof verifyToken !== 'function' || typeof verifyAdmin !== 'function'))
    throw Error('Explicit application and administrator authentication required');
  if (writeApproved && (typeof application.resolve !== 'function' || typeof csrf !== 'function'))
    throw Error('Case resolution requires an application and CSRF middleware');

  const router = express.Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const closed = (_req, res) => res.status(503).json({
    code: 'POINTS_REFUND_CASES_NOT_OPEN',
    readEnabled: readApproved,
    lookupEnabled: lookupApproved,
    resolutionEnabled: writeApproved,
  });
  const readGate = (_req, res, next) => readApproved ? next() : closed(_req, res);
  const lookupGate = (_req, res, next) => lookupApproved ? next() : closed(_req, res);
  const writeGate = (_req, res, next) => writeApproved ? next() : closed(_req, res);
  const deny = (_req, res) => res.status(401).json({ code: 'SESSION_INVALID' });
  const actor = req => ({
    id: req.user.id,
    role: req.user.role,
    auth_version: req.user.auth_version || 0,
  });
  const run = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (error) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
        ? error.status : 503;
      res.status(status).json({
        code: status === 503 ? (error.status === 503 && error.code ? error.code : 'POINTS_REFUND_CASES_UNAVAILABLE')
          : error.code || 'POINTS_REFUND_CASES_REQUEST_INVALID',
        retryAllowed: false,
        ...(error.outcome === 'unknown' ? { outcome: 'unknown' } : {}),
      });
    }
  };
  router.get('/points/mall/refund-cases/capabilities', (_req, res) => res.json({
    readEnabled: readApproved, lookupEnabled: lookupApproved, resolutionEnabled: writeApproved,
  }));
  router.get('/admin/points/mall/refund-cases', readGate, verifyToken || deny,
    verifyAdmin || deny, run(req => {
      const rawLimit = req.query.limit;
      let limit = 50;
      if (rawLimit !== undefined) {
        if (typeof rawLimit !== 'string' || !/^[0-9]+$/.test(rawLimit))
          SV.fail('POINTS_REFUND_CASE_LIMIT_INVALID', '案件筆數限制不正確');
        limit = SV.integer(Number(rawLimit), 1, 100);
      }
      return application.listOpen(actor(req), { limit });
    }));
  router.get('/admin/points/mall/refund-cases/resolutions/by-request/:key',
    lookupGate, verifyToken || deny, verifyAdmin || deny,
    run(req => application.lookup(actor(req), req.params.key)));
  router.post('/admin/points/mall/refund-cases/:refundId/resolutions', writeGate,
    verifyToken || deny, verifyAdmin || deny, csrf || deny, run(req => {
      SV.fields(req.body, ['entries']);
      return application.resolve(actor(req), {
        refundId: req.params.refundId,
        entries: req.body.entries,
        idempotencyKey: SV.requestKey(req.get('Idempotency-Key')),
      });
    }));
  return router;
}

module.exports = { createPointsMallRefundCasesRouter };
