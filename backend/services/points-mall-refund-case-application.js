'use strict';
const P = require('./commerce-policy');
const S = require('./commerce-store');
const SV = require('./sku-validation');
const Cases = require('./points-mall-refund-case-store');

function create({ pool, verifyCaseSchema, now = () => new Date() } = {}) {
  if (!pool || typeof pool.getConnection !== 'function' ||
      typeof verifyCaseSchema !== 'function' || typeof now !== 'function')
    throw Error('Explicit refund case application composition required');

  function adminActor(actor) {
    if (!actor || actor.role !== 'admin') P.fail('ADMIN_REQUIRED', '需要管理員權限', 403);
    return { ...actor, id: SV.id(String(actor.id), 'actor') };
  }

  async function transaction(work) {
    return S.transaction(pool, async c => {
      const verified = await verifyCaseSchema(c);
      if (!verified || verified.verified !== true)
        P.fail('POINTS_REFUND_CASE_SCHEMA_NOT_READY', '退款案件資料結構尚未驗證', 503);
      return work(c);
    });
  }

  return Object.freeze({
    listOpen(actor, { limit = 50 } = {}) {
      const trustedActor = adminActor(actor);
      return transaction(c => Cases.listOpen(c, { actor: trustedActor, limit }));
    },

    lookup(actor, key) {
      const trustedActor = adminActor(actor);
      const requestKey = P.key(key);
      return transaction(async c => {
        const scope = `commerce:points-mall-refund-case-resolution:${trustedActor.id}`;
        const [rows] = await c.query(`SELECT result_json FROM order_requests
WHERE scope=? AND request_key=? LIMIT 2`, [scope, requestKey]);
        if (rows.length > 1)
          P.fail('REQUEST_SCOPE_AMBIGUOUS', '請求識別不唯一，請人工查核', 409);
        const row = rows[0];
        if (!row) return { status: 'not_found', retryAllowed: false };
        if (row.result_json == null)
          return { status: 'unresolved', retryAllowed: false };
        let result;
        try {
          result = typeof row.result_json === 'string' ? JSON.parse(row.result_json) : row.result_json;
        } catch {
          P.fail('COMMERCE_REQUEST_RESULT_INVALID', '原請求結果資料異常', 503);
        }
        return { status: 'committed', result, retryAllowed: false };
      });
    },

    resolve(actor, { refundId, entries, idempotencyKey } = {}) {
      const trustedActor = adminActor(actor);
      return transaction(c => S.idempotent(c, trustedActor, 'points-mall-refund-case-resolution',
        idempotencyKey, { refundId, entries }, async () => {
          const result = await Cases.resolve(c, {
            refundId, actor: trustedActor, entries, now: now(),
          });
          await S.audit(c, trustedActor, null, 'resolve_points_mall_refund_case', {
            refundId: result.refundId,
            classifiedPoints: result.classifiedPoints,
            remainingPoints: result.remainingPoints,
            status: result.status,
            balanceChanged: false,
          });
          return result;
        }));
    },
  });
}

module.exports = { create };
