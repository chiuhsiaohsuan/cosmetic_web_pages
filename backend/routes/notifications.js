'use strict';
const express = require('express');
const {
  createNotificationRepository,
  snapshot,
  id,
  error,
} = require('../services/in-app-notifications');
function createNotificationRouter({ pool, verifyToken, env = process.env }) {
  const router = express.Router(),
    repo = createNotificationRepository(pool);
  router.use(verifyToken, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    return env.IN_APP_NOTIFICATIONS_ENABLED === 'true'
      ? next()
      : res.status(503).json({ code: 'NOTIFICATIONS_DISABLED', message: '站內通知尚未開放' });
  });
  const run = (fn) => async (req, res) => {
    try {
      res.json(await repo.transaction((c) => fn(req, c)));
    } catch (e) {
      res
        .status(e.status || 503)
        .json({ message: e.status ? e.message : '通知暫時無法使用，請重新查詢' });
    }
  };
  router.get(
    '/',
    run((req, c) =>
      snapshot(c, req.user.id, { before: req.query.before, category: req.query.category }),
    ),
  );
  router.post(
    '/read-all',
    run(async (req, c) => {
      const through = id(req.body?.throughId);
      await c.query(
        'UPDATE member_notifications SET read_at=UTC_TIMESTAMP(3) WHERE user_id=? AND id<=? AND read_at IS NULL',
        [req.user.id, through],
      );
      return snapshot(c, req.user.id);
    }),
  );
  router.post(
    '/:id/read',
    run(async (req, c) => {
      const target = id(req.params.id);
      const [[own]] = await c.query(
        'SELECT id FROM member_notifications WHERE user_id=? AND id=? FOR UPDATE',
        [req.user.id, target],
      );
      if (!own) throw error(404, '找不到通知');
      await c.query(
        'UPDATE member_notifications SET read_at=COALESCE(read_at,UTC_TIMESTAMP(3)) WHERE user_id=? AND id=?',
        [req.user.id, target],
      );
      return snapshot(c, req.user.id);
    }),
  );
  return router;
}
module.exports = { createNotificationRouter };
