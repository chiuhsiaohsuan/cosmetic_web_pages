'use strict';
const express = require('express');
const repo = require('../services/points-repository');
const lifecycle = require('../services/points-lifecycle');
const redemption = require('../services/points-redemption');
const { validateRule, validateRedemptionItem } = require('../services/points-rules');

const flag = (env, name) => env[name] === 'true';

function sendError(res, e) {
  if (e && e.status && e.code) return res.status(e.status).json({ code: e.code, message: e.message,
    ...(e.outcome === 'unknown' ? { outcome: 'unknown', retryAllowed: false } : {}) });
  return res.status(503).json({ code: 'POINTS_UNAVAILABLE', message: '點數服務暫時無法使用，請稍後再試' });
}
const gate = (env, name, code) => (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return flag(env, name)
    ? next()
    : res.status(503).json({ code, enabled: false, message: '此功能尚未開放' });
};
const handler = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    sendError(res, e);
  }
};

// Public pages work without a session. Any auth failure simply means "visitor".
function optionalMember(verifyToken) {
  return (req, res, next) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        next();
      }
    };
    const shim = {
      set: () => shim,
      status: () => shim,
      json: finish,
      sendStatus: finish,
      send: finish,
      end: finish,
    };
    try {
      verifyToken(req, shim, finish);
    } catch {
      finish();
    }
  };
}

function createPointsRouters({ pool, verifyToken, verifyAdmin, env = process.env, now = () => new Date() }) {
  const member = express.Router();
  member.use(verifyToken, gate(env, 'POINTS_ENABLED', 'POINTS_DISABLED'));
  member.post('/redemptions/quote', handler(req => repo.readSnapshot(pool, c => redemption.quote(c, req.user.id, req.body, { now: now() }))));
  // Deliberately sealed even when a deployment accidentally sets the flag. No HTTP write
  // adapter is installed in P3 core; only tests/internal callers can invoke redeem(c,...).
  member.post('/redemptions', (req, res) => res.status(503).json({ code: 'REDEMPTION_NOT_OPEN', enabled: false, message: '點數兌換尚未開放' }));
  member.get('/redemptions/by-request/:key', handler(req => repo.readSnapshot(pool, c => redemption.byRequest(c, req.user.id, req.params.key))));
  member.get('/redemptions', handler(req => repo.readSnapshot(pool, c => redemption.history(c, req.user.id, req.query.before))));
  member.get(
    '/summary',
    handler((req) => repo.readSnapshot(pool, (c) => repo.getSummary(c, req.user.id, { now: now() }))),
  );
  member.get('/pending',handler(req=>repo.readSnapshot(pool,c=>repo.listPending(c,req.user.id,{now:now()}))));
  member.get(
    '/transactions',
    handler((req) =>
      repo.readSnapshot(pool, (c) => repo.listTransactions(c, req.user.id, { before: req.query.before })),
    ),
  );
  member.get(
    '/expiring',
    handler((req) => {
      const raw = req.query.days;
      const days = raw === undefined ? 30 : /^[0-9]{1,3}$/.test(String(raw)) ? Number(raw) : NaN;
      return repo.readSnapshot(pool, (c) => repo.listExpiring(c, req.user.id, { now: now(), days }));
    }),
  );

  // ---- Public mall ----
  const mall = express.Router();
  const mallGate = (req, res, next) =>
    flag(env, 'POINTS_MALL_ENABLED')
      ? next()
      : res
          .set('Cache-Control', 'no-store')
          .status(503)
          .json({ code: 'POINTS_MALL_DISABLED', enabled: false, message: '點數商城尚未開放' });
  mall.use(mallGate, optionalMember(verifyToken));

  const ITEM_SQL = `SELECT CAST(p.id AS CHAR) AS productId,p.name AS name,p.image AS image,p.category AS category,
i.points_cost AS pointsCost,i.per_order_limit AS perOrderLimit,i.shipping_mode AS shippingMode,
i.shipping_fee AS shippingFee,i.free_shipping_min_points AS freeShippingMinPoints,
(COALESCE(p.stock,0) >= 1) AS inStock,p.fulfillment_type AS fulfillmentType
FROM points_redemption_items i JOIN products p ON p.id=i.product_id
WHERE i.status='active' AND p.status='active' AND p.catalog_visibility='points_only' AND (i.starts_at IS NULL OR i.starts_at<=?)
AND (i.ends_at IS NULL OR i.ends_at>?)`;

  async function memberStanding(userId) {
    if (!flag(env, 'POINTS_ENABLED')) return { loggedIn: true, status: 'disabled' };
    try {
      const s = await repo.readSnapshot(pool, (c) => repo.getSummary(c, userId, { now: now() }));
      return { loggedIn: true, status: 'ok', available: s.available, debt: s.debt };
    } catch {
      return { loggedIn: true, status: 'unavailable' };
    }
  }
  function present(row, standing) {
    const restricted = row.shippingMode === 'restricted' || (row.fulfillmentType??'physical')!=='physical';
    const cost = Number(row.pointsCost);
    const inStock = Boolean(Number(row.inStock));
    const reason = !standing.loggedIn ? 'LOGIN_REQUIRED' : 'REDEMPTION_NOT_OPEN';
    return {
      productId: row.productId,
      name: row.name,
      image: row.image ?? null,
      category: row.category ?? null,
      pointsCost: cost,
      perOrderLimit: Number(row.perOrderLimit),
      inStock,
      stockIsAdvisory: true,
      fulfillmentType:row.fulfillmentType??'physical',
      shipping: {
        mode: (row.fulfillmentType??'physical')!=='physical'?'restricted':redemption.modeOf(row.shippingMode),
        fee: row.shippingFee == null ? null : Number(row.shippingFee),
        freeShippingMinPoints:
          row.freeShippingMinPoints == null ? null : Number(row.freeShippingMinPoints),
        redeemable: !restricted,
      },
      eligibility: { canRedeem: reason === null, reason },
    };
  }
  const caching = (req, res) =>
    res.set(
      'Cache-Control',
      req.user ? 'private, no-store' : 'public, max-age=60',
    ).vary('Cookie');

  mall.get(
    '/items',
    handler(async (req, res) => {
      const after = req.query.after === undefined ? null : repo.parseId(req.query.after, 'POINTS_CURSOR_INVALID');
      const at = repo.sqlUtc(now());
      const [rows] = await pool.query(`${ITEM_SQL}${after ? ' AND p.id>?' : ''} ORDER BY p.id ASC LIMIT 51`, [
        at,
        at,
        ...(after ? [after] : []),
      ]);
      const standing = req.user ? await memberStanding(req.user.id) : { loggedIn: false, status: 'anonymous' };
      caching(req, res);
      const items = rows.slice(0, 50).map((r) => present(r, standing));
      return {
        items,
        nextCursor: rows.length > 50 ? items[49].productId : null,
        member: standing,
      redemptionOpen: false,
      };
    }),
  );
  mall.get(
    '/items/:productId',
    handler(async (req, res) => {
      const productId = repo.parseId(req.params.productId);
      const at = repo.sqlUtc(now());
      const [[row]] = await pool.query(`${ITEM_SQL} AND p.id=?`, [at, at, productId]);
      if (!row) throw Object.assign(new Error('找不到兌換商品'), { status: 404, code: 'POINTS_ITEM_NOT_FOUND' });
      const standing = req.user ? await memberStanding(req.user.id) : { loggedIn: false, status: 'anonymous' };
      caching(req, res);
      return { item: present(row, standing), member: standing };
    }),
  );

  // ---- Admin (rules + redeemable item settings). Rules are only ever saved as drafts. ----
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, gate(env, 'POINTS_ENABLED', 'POINTS_DISABLED'));
  const RULE_COLUMNS = `CAST(id AS CHAR) AS id,name,status,earn_points AS earnPoints,per_amount AS perAmount,
min_order_amount AS minOrderAmount,grant_event AS grantEvent,maturity_days AS maturityDays`;
  const audit = (c, actor, action, type, ref, before, after) =>
    c.query(
      'INSERT INTO points_admin_audit(actor_user_id,action,target_type,target_ref,before_hash,after_hash,created_at) VALUES(?,?,?,?,?,?,UTC_TIMESTAMP(3))',
      [
        actor,
        action,
        type,
        String(ref),
        before ? repo.sha256(JSON.stringify(before)) : null,
        repo.sha256(JSON.stringify(after)),
      ],
    );
  admin.get(
    '/rules',
    handler(async () => {
      const [rows] = await pool.query(`SELECT ${RULE_COLUMNS} FROM points_rules ORDER BY (status='active') DESC,id DESC LIMIT 50`);
      return { items: rows, activationEnabled: flag(env, 'POINTS_RULE_ACTIVATION_ENABLED') };
    }),
  );
  admin.post(
    '/rules',
    handler(async (req) => {
      const rule = validateRule(req.body);
      const actor = repo.parseIntId(req.user.id);
      const { value } = await repo.runTransaction(pool, async (c) => {
        await c.query(
          "INSERT INTO points_rules(name,status,earn_points,per_amount,min_order_amount,grant_event,maturity_days,created_by,created_at) VALUES(?,'draft',?,?,?,?,?,?,UTC_TIMESTAMP(3))",
          [rule.name, rule.earnPoints, rule.perAmount, rule.minOrderAmount, rule.grantEvent, rule.maturityDays, actor],
        );
        const [[row]] = await c.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
        await audit(c, actor, 'rule_create_draft', 'rule', row.id, null, rule);
        return { id: row.id, status: 'draft', ...rule };
      });
      return { rule: value };
    }),
  );
  if (flag(env, 'POINTS_RULE_ACTIVATION_ENABLED')) {
    const store = require('../services/commerce-store');
    const policy = require('../services/commerce-policy');
    const validation = require('../services/member-validation');
    const activation = require('../services/points-rule-activation');
    admin.post('/rules/approved-drafts', handler(async req => {
      validation.fields(req.body, ['name']);
      const actorId = repo.parseIntId(req.user.id);
      const rule = validateRule({ name: req.body.name, earnPoints: 1, perAmount: 1,
        minOrderAmount: 0, grantEvent: 'order_completed', maturityDays: 8 });
      return store.transaction(pool, c => store.idempotent(c, { id: actorId }, 'points-rule-draft',
        req.get('Idempotency-Key'), rule, async () => {
          await c.query("INSERT INTO points_rules(name,status,earn_points,per_amount,min_order_amount,grant_event,maturity_days,created_by,created_at) VALUES(?,'draft',?,?,?,?,?,?,UTC_TIMESTAMP(3))",
            [rule.name, rule.earnPoints, rule.perAmount, rule.minOrderAmount, rule.grantEvent, rule.maturityDays, actorId]);
          const [[row]] = await c.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
          const id = repo.parseId(row?.id);
          await audit(c, actorId, 'rule_create_approved_draft', 'rule', id, null, rule);
          await store.audit(c, { id: actorId }, null, 'points_rule_create_draft', { ruleId: id });
          return { ruleId: id, status: 'draft' };
        }));
    }));
    admin.post('/rules/:id/activate', handler(async req => {
      validation.fields(req.body, ['expectedActiveId']);
      const actorId = repo.parseIntId(req.user.id), ruleId = repo.parseId(req.params.id);
      const expectedActiveId = repo.parseId(req.body.expectedActiveId);
      return store.transaction(pool, c => store.idempotent(c, { id: actorId }, 'points-rule-replace',
        req.get('Idempotency-Key'), { ruleId, expectedActiveId },
        () => activation.replace(c, actorId, ruleId, expectedActiveId, audit)));
    }));
    const lookupRuleRequest = action => handler(async req => {
      const actorId = repo.parseIntId(req.user.id), key = policy.key(req.params.key);
      return store.transaction(pool, async c => {
        const [[row]] = await c.query('SELECT result_json FROM order_requests WHERE scope=? AND request_key=?',
          [`commerce:${action}:${actorId}`, key]);
        if (!row) return { status: 'not_found', retryAllowed: false };
        if (!row.result_json) return { status: 'unresolved', retryAllowed: false };
        return { status: 'committed', result: typeof row.result_json === 'string' ? JSON.parse(row.result_json) : row.result_json, retryAllowed: false };
      });
    });
    admin.get('/rules/activation-requests/:key', lookupRuleRequest('points-rule-replace'));
    admin.get('/rules/draft-requests/:key', lookupRuleRequest('points-rule-draft'));
  }
  admin.get(
    '/items',
    handler(async (req) => {
      const productId=req.query.product_id===undefined?null:repo.parseIntId(req.query.product_id);
      const [rows] = await pool.query(
        `SELECT CAST(p.id AS CHAR) AS productId,p.name AS name,p.image AS image,p.specification AS description,p.stock AS stock,p.status AS productStatus,p.catalog_visibility AS catalogVisibility,p.fulfillment_type AS fulfillmentType,
i.points_cost AS pointsCost,i.status AS status,i.per_order_limit AS perOrderLimit,i.shipping_mode AS shippingMode,
i.shipping_fee AS shippingFee,i.free_shipping_min_points AS freeShippingMinPoints,
DATE_FORMAT(i.starts_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS startsAt,DATE_FORMAT(i.ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS endsAt
FROM points_redemption_items i JOIN products p ON p.id=i.product_id WHERE p.catalog_visibility='points_only' ${productId===null?'':'AND p.id=?'} ORDER BY p.id ASC LIMIT 200`,
        productId===null?[]:[productId],
      );
      return { items: rows };
    }),
  );
  admin.get('/legacy-items',handler(async()=>{const[items]=await pool.query("SELECT CAST(p.id AS CHAR) AS productId,p.name,i.status FROM points_redemption_items i JOIN products p ON p.id=i.product_id WHERE p.catalog_visibility='public' ORDER BY p.id LIMIT 200");return {items};}));
  const catalogFiles = require('../services/uploads');
  const parseCatalogImage = catalogFiles.uploader('products', 'image');
  const catalogUpload = (req, res, next) => req.is('multipart/form-data') ? parseCatalogImage(req, res, next) : next();
  const saveCatalog = (editing) => async (req, res) => {
    try {
      let body = req.body;
      if (req.is('multipart/form-data')) {
        if (Object.keys(req.body || {}).some(key => key !== 'data') || typeof req.body?.data !== 'string')
          repo.fail(400, 'POINTS_CATALOG_INVALID', '商品表單格式錯誤');
        try { body = JSON.parse(req.body.data); }
        catch { repo.fail(400, 'POINTS_CATALOG_INVALID', '商品表單格式錯誤'); }
      }
      const { value } = await repo.runTransaction(pool, c => require('../services/points-catalog').save(c, body, {
        id: editing ? repo.parseIntId(req.params.productId) : null,
        actor: repo.parseIntId(req.user.id), imagePath: req.file?.storedPath || null,
      }));
      req.uploadsCommitted = true;
      res.json({ item: value });
    } catch (e) {
      // A COMMIT acknowledgement may be lost after success. Keep the asset for reconciliation.
      // Handled rollbacks are cleaned by the uploader's finish hook. Never retry the write.
      if (e.code === 'POINTS_COMMIT_UNKNOWN') req.uploadsCommitted = true;
      sendError(res, e);
    }
  };
  admin.post('/catalog', catalogUpload, saveCatalog(false));
  admin.put('/catalog/:productId', catalogUpload, saveCatalog(true));
  admin.put(
    '/items/:productId',
    handler(async (req) => {
      const productId = repo.parseIntId(req.params.productId);
      const item = validateRedemptionItem(req.body);
      const actor = repo.parseIntId(req.user.id);
      const { value } = await repo.runTransaction(pool, async (c) => {
        // Plain read: a locking read would need UPDATE on products, and the FK rejects a vanished product.
        const [[product]] = await c.query('SELECT * FROM products WHERE id=?', [productId]);
        if (!product) throw Object.assign(new Error('找不到商品'), { status: 404, code: 'POINTS_PRODUCT_NOT_FOUND' });
        require('../services/sku-legacy-guard').product(product);
        if(product.catalog_visibility!=='points_only')throw Object.assign(new Error('請從獨立商城商品管理建立商品，不可共用一般商品庫存'),{status:409,code:'POINTS_CATALOG_SEPARATION_REQUIRED'});
        const [[before]] = await c.query(
          'SELECT points_cost AS pointsCost,status,per_order_limit AS perOrderLimit,shipping_mode AS shippingMode,shipping_fee AS shippingFee,free_shipping_min_points AS freeShippingMinPoints FROM points_redemption_items WHERE product_id=? FOR UPDATE',
          [productId],
        );
        await c.query(
          `INSERT INTO points_redemption_items(product_id,points_cost,status,per_order_limit,shipping_mode,shipping_fee,free_shipping_min_points,starts_at,ends_at,updated_by,updated_at)
VALUES(?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))
ON DUPLICATE KEY UPDATE points_cost=VALUES(points_cost),status=VALUES(status),per_order_limit=VALUES(per_order_limit),shipping_mode=VALUES(shipping_mode),shipping_fee=VALUES(shipping_fee),free_shipping_min_points=VALUES(free_shipping_min_points),starts_at=VALUES(starts_at),ends_at=VALUES(ends_at),updated_by=VALUES(updated_by),updated_at=VALUES(updated_at)`,
          [
            productId,
            item.pointsCost,
            item.status,
            item.perOrderLimit,
            item.shippingMode === 'free_over_points' ? 'threshold_free' : item.shippingMode,
            item.shippingFee,
            item.freeShippingMinPoints,
            item.startsAt === null ? null : repo.sqlUtc(item.startsAt),
            item.endsAt === null ? null : repo.sqlUtc(item.endsAt),
            actor,
          ],
        );
        await audit(c, actor, 'item_upsert', 'item', productId, before ?? null, item);
        return { productId: String(productId), ...item };
      });
      return { item: value };
    }),
  );
  admin.get(
    '/members/:userId/reconciliation',
    handler((req) => {
      return (async () => {
        // 會員編號 (085, e.g. CY260001) or the internal id.
        let userId = req.params.userId;
        if (/^cy\d{6,}$/i.test(userId)) {
          userId = await require('../services/member-numbers').idOf(pool, userId);
          if (!userId) throw Object.assign(new Error('找不到這個會員編號'), { status: 404, code: 'MEMBER_NOT_FOUND' });
        }
        userId = repo.parseIntId(userId);
        return repo.readSnapshot(pool, (c) => repo.reconcileMember(c, userId, { now: now() }));
      })();
    }),
  );
  // Manual, admin-triggered lifecycle runs. No scheduler is started; a second flag keeps them off.
  const lifecycleGate = (req, res, next) =>
    flag(env, 'POINTS_LIFECYCLE_ENABLED')
      ? next()
      : res.status(503).json({ code: 'POINTS_LIFECYCLE_DISABLED', enabled: false, message: '點數排程作業尚未開放' });
  admin.get(
    '/lifecycle/status',
    lifecycleGate,
    handler(() => lifecycle.lifecycleStatus(pool, { env, now: now() })),
  );
  admin.post(
    '/lifecycle/:task',
    lifecycleGate,
    handler((req) => {
      const runners = {
        activate: lifecycle.activateDueLots,
        expire: lifecycle.expireDueLots,
        remind: lifecycle.remindExpiring,
      };
      const run = runners[req.params.task];
      if (!run) throw Object.assign(new Error('不支援的作業'), { status: 404, code: 'POINTS_TASK_UNKNOWN' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      return run(pool, { env, now: now(), limit: body.limit, after: body.after });
    }),
  );
  return { member, mall, admin };
}

module.exports = { createPointsRouters, optionalMember };
