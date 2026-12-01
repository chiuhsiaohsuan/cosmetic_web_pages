const router = require('express').Router();
const { pool, run, transaction, fail } = require('../services/orders');
const files = require('../services/uploads');
router.get(
  '/',
  run(async () => {
    const [rows] = await pool.query('SELECT * FROM articles ORDER BY date DESC');
    return rows;
  }),
);
router.get(
  '/:id',
  run(async (req) => {
    const [[row]] = await pool.query('SELECT * FROM articles WHERE id=?', [req.params.id]);
    if (!row) fail('找不到此文章', 404);
    return row;
  }),
);
// Public read-only mounts may reuse this router; writes always verify permissions here.
const auth = [require('../middleware/verifyToken'), require('../middleware/verifyAdmin')];
function fields(b) {
  for (const key of ['title', 'description', 'context', 'category', 'date'])
    if (typeof b[key] !== 'string' || !b[key].trim()) fail('請填寫完整文章資料');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date)) fail('文章日期格式錯誤');
  return [b.title, b.description, b.context, b.category, b.date];
}
router.post(
  '/',
  ...auth,
  files.uploader('articles', 'image'),
  files.operation(async (req) => {
    const values = fields(req.body);
    if (!req.file) fail('請選擇文章圖片');
    const result = await transaction(async (c) => {
      const [r] = await c.query(
        'INSERT INTO articles(title,description,context,category,date,image) VALUES(?,?,?,?,?,?)',
        [...values, req.file.storedPath],
      );
      return r;
    });
    return {
      status: 201,
      body: { message: '文章新增成功', articleId: result.insertId, image: req.file.storedPath },
    };
  }),
);
router.put(
  '/:id',
  ...auth,
  files.uploader('articles', 'image'),
  files.operation(async (req) => {
    const values = fields(req.body);
    return transaction(async (c) => {
      const [[row]] = await c.query('SELECT image FROM articles WHERE id=? FOR UPDATE', [
        req.params.id,
      ]);
      if (!row) fail('找不到此文章', 404);
      const image = req.file?.storedPath || row.image;
      await c.query(
        'UPDATE articles SET title=?,description=?,context=?,category=?,date=?,image=? WHERE id=?',
        [...values, image, req.params.id],
      );
      return { body: { message: '文章編輯成功', image }, oldImages: req.file ? [row.image] : [] };
    });
  }),
);
router.delete(
  '/:id',
  ...auth,
  files.operation((req) =>
    transaction(async (c) => {
      const [[row]] = await c.query('SELECT image FROM articles WHERE id=? FOR UPDATE', [
        req.params.id,
      ]);
      if (!row) fail('找不到此文章', 404);
      await c.query('DELETE FROM articles WHERE id=?', [req.params.id]);
      return { body: { message: '文章刪除成功' }, oldImages: [row.image] };
    }),
  ),
);
module.exports = router;
