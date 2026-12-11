const express = require('express');
const files = require('../services/uploads');
const fail = (message, status = 400) => {
  throw Object.assign(Error(message), { status });
};
function fields(body) {
  const alt = typeof body.alt === 'string' ? body.alt.trim() : '';
  if (!alt || alt.length > 150) fail('請填寫圖片說明（最多 150 字）');
  if (!/^\d{1,10}$/.test(String(body.sortOrder)) || Number(body.sortOrder) > 2147483647)
    fail('排序須為 0 至 2147483647 的整數');
  if (![true, false, 'true', 'false'].includes(body.active)) fail('上架狀態無效');
  return {
    alt,
    sort: Number(body.sortOrder),
    active: body.active === true || body.active === 'true',
  };
}
function id(value) {
  if (!/^[1-9]\d{0,19}$/.test(String(value))) fail('輪播編號無效');
  return String(value);
}
function version(value) {
  if (!/^[1-9]\d{0,9}$/.test(String(value))) fail('請重新讀取輪播版本');
  return Number(value);
}
const LARGE_BYTES = 1024 * 1024;
function present(row) {
  return {
    id: String(row.id),
    image: row.image_path,
    alt: row.alt_text,
    sortOrder: row.sort_order,
    active: !!Number(row.is_active),
    version: row.version,
  };
}
function createHomeBannerRouters({ pool, verifyToken, verifyAdmin }) {
  const publicRouter = express.Router(),
    admin = express.Router();
  function error(res, e) {
    const missing = ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(e.code);
    res.status(missing ? 503 : e.status || 500).json({
      code: missing ? 'BANNER_SCHEMA_NOT_READY' : e.code || 'BANNER_FAILED',
      message: missing
        ? '輪播管理尚未完成資料表設定'
        : e.status
          ? e.message
          : '輪播操作失敗，請重新讀取',
    });
  }
  /**
   * 後台 only: the file size of an uploaded picture saved before uploads were compressed (not WebP and over
   * LARGE_BYTES), so the page can suggest uploading it again. Missing files are left alone.
   */
  async function largeBytes(image) {
    if (/\.webp$/i.test(image)) return null;
    const target = files.resolveStored(image);
    if (!target) return null;
    try {
      const { size } = await require('node:fs/promises').stat(target);
      return size > LARGE_BYTES ? size : null;
    } catch {
      return null;
    }
  }
  const read = (onlyActive) => async (req, res) => {
    try {
      const [rows] = await pool.query(
        `SELECT CAST(id AS CHAR) AS id,image_path,alt_text,sort_order,is_active,version FROM home_banners${onlyActive ? ' WHERE is_active=1' : ''} ORDER BY sort_order,id`,
      );
      const items = rows.map(present);
      if (!onlyActive) for (const item of items) item.largeBytes = await largeBytes(item.image);
      res.set('Cache-Control', 'no-store');
      res.json({ items });
    } catch (e) {
      error(res, e);
    }
  };
  publicRouter.get('/', read(true));
  admin.use(verifyToken, verifyAdmin);
  admin.get('/', read(false));
  admin.put('/reorder', async (req, res) => {
    let c,
      committing = false;
    try {
      const items = req.body?.items;
      if (!Array.isArray(items) || !items.length || items.length > 1000) fail('排序資料無效');
      const desired = items.map((item) => ({ id: id(item?.id), version: version(item?.version) }));
      if (new Set(desired.map((item) => item.id)).size !== desired.length) fail('排序包含重複圖片');
      c = await pool.getConnection();
      await c.beginTransaction();
      const [current] = await c.query(
        'SELECT CAST(id AS CHAR) AS id,version FROM home_banners ORDER BY home_banners.id FOR UPDATE',
      );
      const expected = new Map(desired.map((item) => [item.id, item.version]));
      if (
        current.length !== desired.length ||
        current.some((row) => expected.get(String(row.id)) !== Number(row.version))
      )
        fail('輪播資料已變更，請重新讀取後排序', 409);
      for (const [index, item] of desired.entries()) {
        await c.query(
          'UPDATE home_banners SET sort_order=?,version=version+1,updated_by=? WHERE id=?',
          [(index + 1) * 10, req.user.id, item.id],
        );
      }
      committing = true;
      await c.commit();
      res.json({
        items: desired.map((item, index) => ({
          id: item.id,
          sortOrder: (index + 1) * 10,
          version: item.version + 1,
        })),
        message: '輪播順序已儲存',
      });
    } catch (e) {
      if (committing)
        return res
          .status(503)
          .json({
            code: 'COMMIT_UNKNOWN',
            message: '排序儲存結果不明，請重新讀取列表確認，不要重複提交',
          });
      if (c) await c.rollback().catch(() => {});
      error(res, e);
    } finally {
      c?.release();
    }
  });
  const write = (kind) => async (req, res) => {
    let c,
      committing = false,
      committed = false,
      oldImages = [];
    try {
      const data = kind === 'delete' ? null : fields(req.body);
      const rowId = kind === 'create' ? null : id(req.params.id);
      const expectedVersion = kind === 'create' ? null : version(req.body.version);
      if (kind === 'create' && !req.file) fail('請上傳輪播圖片');
      c = await pool.getConnection();
      await c.beginTransaction();
      let row;
      if (rowId) {
        const [rows] = await c.query(
          'SELECT image_path,version FROM home_banners WHERE id=? FOR UPDATE',
          [rowId],
        );
        row = rows[0];
        if (!row) fail('找不到輪播圖片', 404);
        if (Number(row.version) !== expectedVersion)
          fail('資料已被其他管理員更新，請重新讀取', 409);
      }
      let resultId = rowId;
      if (kind === 'delete') {
        await c.query('DELETE FROM home_banners WHERE id=?', [rowId]);
        oldImages = [row.image_path];
      } else if (kind === 'create') {
        await c.query(
          'INSERT INTO home_banners(image_path,alt_text,sort_order,is_active,updated_by) VALUES(?,?,?,?,?)',
          [req.file.storedPath, data.alt, data.sort, data.active, req.user.id],
        );
        const [[inserted]] = await c.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
        resultId = inserted.id;
      } else {
        await c.query(
          'UPDATE home_banners SET image_path=?,alt_text=?,sort_order=?,is_active=?,version=version+1,updated_by=? WHERE id=?',
          [
            req.file?.storedPath || row.image_path,
            data.alt,
            data.sort,
            data.active,
            req.user.id,
            rowId,
          ],
        );
        if (req.file) oldImages = [row.image_path];
      }
      committing = true;
      await c.commit();
      committed = true;
      req.uploadsCommitted = true;
      await files.remove(oldImages).catch(() => {});
      res
        .status(kind === 'create' ? 201 : 200)
        .json({ id: resultId, message: kind === 'delete' ? '輪播已刪除' : '輪播已儲存' });
    } catch (e) {
      if (committing && !committed) {
        // Keep uploaded files when COMMIT acknowledgement is lost. Never retry automatically.
        req.uploadsCommitted = true;
        return res.status(503).json({
          code: 'COMMIT_UNKNOWN',
          message: '儲存結果不明，請重新讀取列表確認；不要重複提交',
        });
      }
      if (c && !committed) await c.rollback().catch(() => {});
      error(res, e);
    } finally {
      c?.release();
    }
  };
  const bannerUpload = () => files.uploader('home-banners', 'image', false, { shrink: { maxEdge: 1920 } });
  admin.post('/', bannerUpload(), write('create'));
  admin.put('/:id', bannerUpload(), write('update'));
  admin.delete('/:id', write('delete'));
  return { publicRouter, admin };
}
module.exports = { createHomeBannerRouters, fields };
