'use strict';
// Exclusive to new SKU boundaries; existing orders/FEFO transaction helpers are unchanged.
async function run(pool, work) {
  const c = await pool.getConnection();
  let committing = false;
  try {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await c.beginTransaction();
    const value = await work(c);
    committing = true;
    await c.commit();
    return value;
  } catch (error) {
    let rolledBack = false;
    try {
      await c.rollback();
      rolledBack = true;
    } catch {}
    if (committing || !rolledBack)
      throw Object.assign(Error('操作結果尚未確認，請依原請求鍵查詢'), {
        code: 'SKU_COMMIT_UNKNOWN',
        status: 503,
        outcome: 'unknown',
        retryAllowed: false,
      });
    throw Object.assign(error, { outcome: 'rolled_back' });
  } finally {
    c.release();
  }
}
module.exports = { run };
