'use strict';
// Call only after the shared points_accounts row lock. A current locking read is
// required: legacy REPEATABLE READ may already have a snapshot predating a new hold.
// Do not acquire orders here. Deadlocks must roll back at the existing transaction boundary.
async function inspect(c, userId) {
  try {
    const [rows] = await c.query("SELECT order_id FROM points_mall_point_holds WHERE user_id=? AND state='active' LIMIT 1 FOR SHARE", [userId]);
    if (!Array.isArray(rows)) throw Error('Invalid hold query result');
    return { installed: true, active: rows.length !== 0 };
  } catch (e) {
    // Pre-035 installations have no holds. Permission/connection/schema errors must propagate.
    if (e.code === 'ER_NO_SUCH_TABLE' && e.errno === 1146) return { installed: false, active: false };
    throw e;
  }
}
async function assertLegacyWrite(c, userId) {
  if ((await inspect(c, userId)).active)
    throw Object.assign(Error('Active mall reservations require a hold-aware writer'), {
      code: 'POINTS_ACTIVE_HOLD_LEGACY_WRITE_BLOCKED', status: 409,
    });
}
module.exports = { inspect, assertLegacyWrite };
