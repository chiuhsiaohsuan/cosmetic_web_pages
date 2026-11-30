const router = require('express').Router();
const { pool, run, transaction, fail } = require('../services/orders');
const files = require('../services/uploads');
const categories = require('../services/categories');
const content = require('../services/product-content');
const variants = require('../services/product-variants');
const skuLegacy = require('../services/sku-legacy-guard');
const { revision } = require('../services/product-edit-revision');
async function editSkins(c,id,lock=false) { const [rows]=await c.query('SELECT skin_type_id FROM product_skin_types WHERE product_id=? ORDER BY skin_type_id'+(lock?' FOR UPDATE':''),[id]);return rows.map(r=>r.skin_type_id); }
async function imageTransaction(work){let prepared=false;try{return await transaction(async c=>{const result=await work(c);prepared=true;return result;});}catch(e){if(prepared){e.code='COMMIT_UNKNOWN';e.status=503;}throw e;}}
router.use(require('../middleware/verifyToken'), require('../middleware/verifyAdmin'));
router.get(
  '/',
  run(async (req) => {
    const page = Math.max(1, parseInt(req.query.page) || 1),
      limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 10));
    let where = "WHERE name LIKE ? AND catalog_visibility='public'";
    const args = ['%' + (req.query.search || '') + '%'];
    if(req.query.product_code){where+=' AND product_code=?';args.push(variants.fields({product_code:req.query.product_code}).product_code);}
    if(req.query.product_id){where+=' AND id=?';args.push(require('../services/admin-id-filter').adminId(req.query.product_id));}
    for (const key of ['category', 'status'])
      if (req.query[key]) {
        where += ' AND ' + key + '=?';
        args.push(req.query[key]);
      }
    if (req.query.group_id) {
      const id = require('../services/category-groups').groupId(req.query.group_id);
      where += ' AND category_id IN (SELECT id FROM product_categories WHERE group_id=?)';
      args.push(id);
    }
    const [[count]] = await pool.query('SELECT COUNT(*) AS total FROM products ' + where, args);
    const [products] = await pool.query(
      'SELECT * FROM products ' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?',
      [...args, limit, (page - 1) * limit],
    );
    return {
      data: products,
      total: count.total,
      page,
      limit,
      totalPages: Math.ceil(count.total / limit),
    };
  }),
);
router.get(
  '/categories',
  run(async () => {
    const [rows] = await pool.query(
      'SELECT name AS category FROM product_categories ORDER BY sort_order,id',
    );
    return rows.map((row) => row.category);
  }),
);
const templates = require('../services/product-templates');
router.get('/content-templates', run(() => templates.list(pool)));
router.post('/content-templates', run(req => templates.save(pool, req.body, req.user.id)));
router.delete('/content-templates/:templateId', run(req => templates.remove(pool, require('../services/admin-id-filter').adminId(req.params.templateId))));
router.get(
  '/:id',
  run(async (req) => {
    const [[p]] = await pool.query('SELECT * FROM products WHERE id=?', [req.params.id]);
    if (!p) fail('找不到商品', 404);
    if(p.catalog_visibility==='points_only')fail('請至點數商城管理此商品與庫存',404);
    return {...p,edit_revision:revision(p,await editSkins(pool,p.id))};
  }),
);
router.get(
  '/:id/skin-types',
  run(async (req) => {
    const [rows] = await pool.query(
      'SELECT st.id,st.name,pst.product_id,pst.skin_type_id FROM product_skin_types pst JOIN skin_types st ON st.id=pst.skin_type_id WHERE pst.product_id=?',
      [req.params.id],
    );
    return rows;
  }),
);
function fields(b, editing = false) {
  skuLegacy.payload(b);
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 100)
    fail('請填寫商品名稱與分類');
  let price;
  try {
    price = require('../services/product-pricing').money(b.price);
  } catch {
    fail('價格或庫存無效');
  }
  if (
    (!editing && (b.stock === undefined ||
    b.stock === '' ||
    !Number.isSafeInteger(Number(b.stock)) ||
    Number(b.stock) < 0 ||
    Number(b.stock) > 2147483647))
  )
    fail('價格或庫存無效');
  return [
    b.name,
    price,
    null, // Filled from the locked canonical category; client text is never trusted.
    Number(b.isHot) || 0,
    b.specification || '',
    b.storage || '',
    b.usage || '',
    b.notice || '',
    Number(b.stock),
  ];
}
function skinTypes(b) {
  let value = b.skin_types ?? b.skin_type ?? [];
  if (typeof value === 'string') {
    try {
      value = b.skin_types !== undefined ? JSON.parse(value) : [value];
    } catch {
      fail('膚質資料格式錯誤');
    }
  }
  if (
    !Array.isArray(value) ||
    value.some((v) => !Number.isSafeInteger(Number(v)) || Number(v) <= 0)
  )
    fail('膚質資料格式錯誤');
  return [...new Set(value.map(Number))];
}
async function associate(c, id, ids) {
  await c.query('DELETE FROM product_skin_types WHERE product_id=?', [id]);
  for (const skin of ids)
    await c.query('INSERT INTO product_skin_types(product_id,skin_type_id) VALUES(?,?)', [
      id,
      skin,
    ]);
}
async function product(c, id) {
  const [[p]] = await c.query('SELECT * FROM products WHERE id=? FOR UPDATE', [id]);
  if (!p) fail('找不到商品', 404);
  skuLegacy.product(p);
  if(p.catalog_visibility==='points_only')fail('請至點數商城管理此商品與庫存',409);
  return p;
}
router.post(
  '/',
  files.uploader('products', 'image'),
  files.operation(async (req) => {
    const layout = content.parse(req.body.content_layout);
    const variantFields = variants.fields(req.body);
    const values = fields(req.body),
      ids = layout?.showSkinTypes === false ? [] : skinTypes(req.body),
      image = req.file?.storedPath || null;
    if(require('../services/product-catalog').catalogInput(req.body).visibility!=='public')fail('商城商品請從點數商城管理建立',409);
    if (!image) fail('請上傳商品主圖');
    const id = await transaction(async (c) => {
      const { category } = await categories.forProduct(c, req.body.category_id);
      values[2] = category.name;
      const [r] = await c.query(
        'INSERT INTO products(name,price,category,isHot,specification,storage,`usage`,notice,stock,image,category_id,catalog_visibility,fulfillment_type) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [...values, image, category.id, require('../services/product-catalog').catalogInput(req.body).visibility,require('../services/product-catalog').catalogInput(req.body).fulfillment],
      );
      await variants.save(c, r.insertId, variantFields);
      await content.save(c, r.insertId, layout);
      await require('../services/product-pricing').save(c, r.insertId, req.body);
      await associate(c, r.insertId, ids);
      return r.insertId;
    });
    return { body: { message: '商品新增成功', id, image } };
  }),
);
router.put(
  '/:id',
  files.uploader('products', 'image'),
  files.operation(async (req) => {
    const layout = content.parse(req.body.content_layout);
    const variantFields = variants.fields(req.body);
    const values = fields(req.body,true),
      ids = layout?.showSkinTypes === false ? [] : skinTypes(req.body);
    let prepared = false;
    try { return await transaction(async (c) => {
      const { category, current: p } = await categories.forProduct(
        c,
        req.body.category_id,
        req.params.id,
      );
      skuLegacy.product(p);
      if(typeof req.body.expected_revision!=='string'||req.body.expected_revision!==revision(p,await editSkins(c,p.id,true)))fail('商品資料版本已變更，請重新載入比對',409);
      values[2] = category.name;
      values.splice(8,1); // Metadata edits NEVER write absolute stock.
      const image = req.file?.storedPath || p.image;
      if(p.catalog_visibility==='points_only')fail('商城商品請從點數商城管理編輯',409);
      const catalog=require('../services/product-catalog').catalogInput(req.body,p);
      if(catalog.visibility!=='public')fail('請另建獨立商城商品，不可將一般商品庫存轉為商城庫存',409);
      // Never trust the client's oldImage path or delete an image before commit.
      const memberPrice = require('../services/product-pricing').memberInput(req.body);
      try {
        await c.query(
          `UPDATE products SET name=?,price=?,category=?,isHot=?,specification=?,storage=?,\`usage\`=?,notice=?,image=?,category_id=?,catalog_visibility=?,fulfillment_type=?${memberPrice === undefined ? '' : ',member_price=?'} WHERE id=?`,
          [...values, image, category.id, catalog.visibility,catalog.fulfillment,...(memberPrice === undefined ? [] : [memberPrice]),p.id],
        );
      } catch(e) { if (memberPrice !== undefined && e.code === 'ER_BAD_FIELD_ERROR') fail('會員價資料欄位尚未建置',503); throw e; }
      await variants.save(c, p.id, variantFields);
      await content.save(c, p.id, layout);
      await associate(c, p.id, ids);
      prepared = true;
      return {
        body: { message: '商品修改成功', productId: p.id, image },
        oldImages: [], // Shared legacy assets are retained; no reference-safe GC is available here.
      };
    }); } catch(e) { if(prepared){e.code='COMMIT_UNKNOWN';e.status=503;e.message='儲存結果不明，請查核商品，勿重送';}throw e; }
  }),
);
router.put(
  '/:id/status',
  run((req) =>
    transaction(async (c) => {
      await product(c, req.params.id);
      await c.query(
        "UPDATE products SET status=IF(status='active','inactive','active') WHERE id=?",
        [req.params.id],
      );
      return { message: '商品狀態更新成功' };
    }),
  ),
);
function details(replace) {
  return files.operation((req) =>
    imageTransaction(async (c) => {
      await product(c, req.params.productId);
      if (!req.files?.length) fail('請上傳特色圖片');
      const oldImages = [];
      let retained;try{retained=req.body.retained_images===undefined?[]:JSON.parse(req.body.retained_images);}catch{fail('圖片清單格式錯誤');}
      if(!Array.isArray(retained)||retained.some(i=>typeof i!=='string')||new Set(retained).size!==retained.length)fail('圖片清單無效');
      if(retained.length+req.files.length>10)fail('介紹圖片最多10張');
      if (replace) {
        const [rows] = await c.query('SELECT image FROM product_detail_images WHERE product_id=? ORDER BY sort_order,id', [
          req.params.productId,
        ]);
        checkImageRevision(req.body.expected_images,rows.map(r=>r.image));
        if(retained.some(i=>!rows.some(r=>r.image===i)))fail('不可引用其他商品圖片',409);
        await c.query('DELETE FROM product_detail_images WHERE product_id=?', [
          req.params.productId,
        ]);
        for(let i=0;i<retained.length;i++)await c.query('INSERT INTO product_detail_images(product_id,image,sort_order) VALUES(?,?,?)',[req.params.productId,retained[i],i+1]);
      }
      const sortOrders = Array.isArray(req.body.sortOrders)
        ? req.body.sortOrders
        : [req.body.sortOrders];
      for (let i = 0; i < req.files.length; i++)
        await c.query(
          'INSERT INTO product_detail_images(product_id,image,sort_order) VALUES(?,?,?)',
          [req.params.productId, req.files[i].storedPath, retained.length+(Number(sortOrders[i]) || i + 1)],
        );
      return { body: { message: replace ? '特色圖片修改成功' : '特色圖片新增成功' }, oldImages };
    }),
  );
}
function checkImageRevision(expected,current){
  // Legacy creation can attach its first images. Existing image lists require a precondition.
  if(expected===undefined){if(current.length)fail('缺少介紹圖片版本，請重新載入',409);return;}
  let value;try{value=typeof expected==='string'?JSON.parse(expected):expected;}catch{fail('圖片版本格式錯誤');}
  // Compare the ordered reference list so another editor cannot silently reorder it.
  if(!Array.isArray(value)||value.some(v=>typeof v!=='string')||JSON.stringify(value)!==JSON.stringify(current))fail('介紹圖片已變更，請重新載入',409);
}
router.post(
  '/:productId/detail-images',
  files.uploader('product-detail-images', 'images', true),
  details(false),
);
router.put(
  '/:productId/detail-images',
  files.uploader('product-detail-images', 'images', true),
  details(true),
);
router.put(
  '/:productId/detail-images/order',
  files.operation((req) =>
    imageTransaction(async (c) => {
      await product(c, req.params.productId);
      const images = req.body?.images;
      if (
        !Array.isArray(images) ||
        images.some((i) => typeof i !== 'string') ||
        new Set(images).size !== images.length
      )
        fail('圖片排序資料格式錯誤');
      const [rows] = await c.query('SELECT image FROM product_detail_images WHERE product_id=? ORDER BY sort_order,id', [
        req.params.productId,
      ]);
      const current = rows.map((r) => r.image);
      checkImageRevision(req.body.expected_images,current);
      if (images.some((i) => !current.includes(i))) fail('圖片排序資料不正確');
      await c.query('DELETE FROM product_detail_images WHERE product_id=?', [req.params.productId]);
      for (let i = 0; i < images.length; i++)
        await c.query(
          'INSERT INTO product_detail_images(product_id,image,sort_order) VALUES(?,?,?)',
          [req.params.productId, images[i], i + 1],
        );
      return {
        body: { message: '特色圖片排序更新成功' },
        oldImages: [], // Detach only; shared asset cleanup needs a reference-aware collector.
      };
    }),
  ),
);
// Products are never physically deleted: use the existing status toggle (下架) or SKU family status.
// Answered before any SQL, so no DELETE privilege is needed or attempted; stale clients get a clear 409.
router.delete('/:id', (_req, res) => res.status(409).json({
  code: 'PRODUCT_DELETE_DISABLED', message: '商品不提供刪除，請改為下架',
}));
module.exports = router;
