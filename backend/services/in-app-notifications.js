'use strict';
const crypto = require('node:crypto');
const templates = {
  order_created: ['order', '訂單已成立', '已收到您的訂單，請至我的訂單查看付款與處理狀態。'],
  order_cancelled: ['order', '訂單已取消', '訂單已取消；取消不代表退款完成。'],
  payment_confirmed: ['payment', '付款已確認', '公司已確認收款，請至我的訂單查看。'],
  shipment_dispatched: ['shipment', '訂單已出貨', '公司已確認交寄，可查看訂單配送資料。'],
  shipment_updated: ['shipment', '配送資訊已更新', '公司已更新配送紀錄，非物流即時追蹤。'],
  redemption_dispatched: ['shipment', '兌換商品已出貨', '兌換商品已交寄，可至兌換紀錄查看配送資料。'],
  redemption_updated: ['shipment', '兌換商品配送資料已更新', '兌換商品的配送狀態已更新，請至兌換紀錄查看。'],
  redemption_store_closed: ['shipment', '請重新選擇取件門市', '兌換商品的取件門市已關轉，請至兌換紀錄重新選擇取件門市。'],
  pickup_store_closed: ['shipment', '請重新選擇取件門市', '訂單的取件門市已關轉，請至訂單明細重新選擇取件門市。'],
  email_changed: [
    'security',
    '帳號 Email 已變更',
    '帳號信箱已完成變更；若非本人操作，請聯絡客服。',
  ],
  points_pending: ['points', '點數已入帳', '點數已入帳，生效後才可使用；請至點數紀錄查看。'],
  points_available: ['points', '點數已可使用', '點數已生效，可於點數商城兌換；請至點數紀錄查看有效期限。'],
  points_expiring_30: ['points', '點數將於 30 天內到期', '部分點數即將到期，請至點數紀錄查看到期日。'],
  points_expiring_7: ['points', '點數將於 7 天內到期', '部分點數即將到期，請至點數紀錄查看到期日。'],
};
function error(status, message) {
  return Object.assign(new Error(message), { status });
}
function id(value) {
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(value) ||
    BigInt(value) > 18446744073709551615n
  )
    throw error(400, '無效通知識別');
  return value;
}
async function enqueueNotification(
  connection,
  { userId, kind, reference, eventKey },
  env = process.env,
) {
  if (env.IN_APP_NOTIFICATIONS_ENABLED !== 'true') return;
  if (
    !Number.isSafeInteger(Number(userId)) ||
    Number(userId) <= 0 ||
    !Object.hasOwn(templates, kind) ||
    typeof eventKey !== 'string' ||
    !eventKey ||
    eventKey.length > 200
  )
    throw error(500, '通知事件不完整');
  const ref = String(reference);
  if (kind === 'email_changed' ? !/^[a-f0-9-]{36}$/i.test(ref) : !/^[1-9][0-9]{0,19}$/.test(ref))
    throw error(500, '通知來源不完整');
  const [category, title, summary] = templates[kind];
  const key = crypto
    .createHash('sha256')
    .update(JSON.stringify([String(userId), kind, eventKey]))
    .digest('hex');
  if(require('./commerce-policy').enabled(env))await require('./commerce-notifications').enqueue(connection,{userId,kind,eventKey:crypto.createHash('sha256').update(eventKey).digest('hex'),details:{orderId:['order','payment','shipment'].includes(category)?ref:undefined,inAppEventKey:key},inApp:false});
  try {
    await connection.query(
      'INSERT INTO member_notifications(user_id,event_key,kind,category,reference_id,title,summary,created_at) VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
      [userId, key, kind, category, ref, title, summary],
    );
  } catch (e) {
    if (e.code !== 'ER_DUP_ENTRY') throw e;
    const [[old]] = await connection.query(
      'SELECT kind,reference_id FROM member_notifications WHERE user_id=? AND event_key=?',
      [userId, key],
    );
    if (!old || old.kind !== kind || old.reference_id !== ref) throw error(409, '通知事件識別衝突');
  }
}
function createNotificationRepository(pool) {
  return {
    async transaction(work) {
      const c = await pool.getConnection();
      let committing = false;
      try {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await c.beginTransaction();
        const value = await work(c);
        committing = true;
        await c.commit();
        return value;
      } catch (e) {
        try {
          await c.rollback();
        } catch {}
        if (committing) throw error(503, '通知操作結果尚未確認，請重新查詢');
        throw e;
      } finally {
        c.release();
      }
    },
  };
}
async function snapshot(c, userId, { before, category } = {}) {
  const allowed = ['all', 'order', 'payment', 'shipment', 'security', 'points'];
  if (!allowed.includes(category ?? 'all')) throw error(400, '無效通知類別');
  if (before !== undefined) id(before);
  const [[counts]] = await c.query(
    'SELECT COUNT(CASE WHEN read_at IS NULL THEN 1 END) AS unread,CAST(MAX(id) AS CHAR) AS throughId FROM member_notifications WHERE user_id=?',
    [userId],
  );
  let sql =
    "SELECT CAST(id AS CHAR) AS id,kind,category,title,summary,CASE WHEN kind IN ('restock_available','price_drop') THEN NULL WHEN category IN ('order','payment','shipment') THEN reference_id ELSE NULL END AS orderId,CASE WHEN kind IN ('restock_available','price_drop') THEN reference_id ELSE NULL END AS familyId,DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,DATE_FORMAT(read_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS readAt FROM member_notifications WHERE user_id=?";
  const args = [userId];
  if (before) {
    sql += ' AND id<?';
    args.push(before);
  }
  if (category && category !== 'all') {
    sql += ' AND category=?';
    args.push(category);
  }
  const [rows] = await c.query(sql + ' ORDER BY member_notifications.id DESC LIMIT 21', args);
  return {
    items: rows.slice(0, 20),
    nextCursor: rows.length > 20 ? rows[19].id : null,
    unreadCount: Number(counts.unread),
    throughId: counts.throughId ?? null,
  };
}
module.exports = {
  enqueueNotification,
  createNotificationRepository,
  snapshot,
  id,
  error,
  templates,
};
