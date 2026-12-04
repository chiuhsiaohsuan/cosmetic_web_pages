'use strict';
const express = require('express');
const V = require('../services/sku-validation');
const S = require('../services/sku-schema-contract');
const T = require('../services/sku-transaction-outcome');
const C = require('../services/sku-capabilities');
const DIVISION_CODES = new Set(['beauty', 'food', 'agriculture', 'treatment']);

function createSkuTaxonomyRouter({
  pool,
  verifyToken,
  verifyAdmin,
  env = process.env,
  executionApproved = false,
  now = () => new Date(),
}) {
  const router = express.Router();
  router.use(
    (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    verifyToken,
    verifyAdmin,
  );
  const gate = (cap) => (req, res, next) => {
    try {
      C.requireCapability(env, cap, { executionApproved });
      next();
    } catch (error) {
      res.status(error.status || 503).json({ code: error.code, message: error.message });
    }
  };
  const run = (write, handler) => async (req, res) => {
    try {
      const result = await T.run(pool, async (c) => {
        await S.assertSchema(c);
        return handler(c, req);
      });
      res.json(result);
    } catch (error) {
      const duplicate = error.code === 'ER_DUP_ENTRY';
      if (error.code === 'ER_ROW_IS_REFERENCED_2' || error.code === 'ER_ROW_IS_REFERENCED')
        return res.status(409).json({ code: 'SKU_TAXONOMY_IN_USE', message: '此項目仍被使用，無法刪除；可改為取消啟用' });
      res.status(duplicate ? 409 : error.status || 503).json({
        code: duplicate ? 'SKU_TAXONOMY_DUPLICATE' : error.code || 'SKU_TAXONOMY_UNAVAILABLE',
        message: duplicate ? '代碼、名稱或 slug 已存在' : error.status ? error.message : '分類資料暫時無法處理',
      });
    }
  };
  const id = (value) => V.id(String(value));
  const bool = (value) => {
    if (typeof value !== 'boolean') V.fail('SKU_TAXONOMY_INPUT_INVALID', '狀態欄位須為布林值');
    return value ? 1 : 0;
  };
  const sort = (value) => V.integer(value, 0, 2147483647);
  // 事業部 page copy (053): optional; empty means "not shown".
  const copy = (value, max) => (value == null || (typeof value === 'string' && !value.trim()) ? null : V.text(value, max));
  const missingColumn = (e) => e && (e.code === 'ER_BAD_FIELD_ERROR' || e.errno === 1054);
  /** Saves the eyebrow / intro that were sent (others stay as they are). */
  async function saveCopy(c, divisionId, body) {
    const sets = [], values = [];
    if ('eyebrow' in body) { sets.push('eyebrow=?'); values.push(copy(body.eyebrow, 60)); }
    if ('intro' in body) { sets.push('intro=?'); values.push(copy(body.intro, 200)); }
    if (!sets.length) return;
    try { await c.query(`UPDATE business_divisions SET ${sets.join(',')} WHERE id=?`, [...values, divisionId]); }
    catch (e) {
      if (missingColumn(e)) V.fail('SKU_TAXONOMY_UNAVAILABLE', '資料庫尚未套用 053，暫時無法儲存副標', 503);
      throw e;
    }
  }
  const slug = (value) => {
    if (typeof value !== 'string' || value.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value))
      V.fail('SKU_TAXONOMY_INPUT_INVALID', 'slug 格式不正確');
    return value;
  };
  async function lastId(c) {
    const [[result]] = await c.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
    return V.id(result.id);
  }
  async function expectedVersion(c, table, rowId, expected) {
    const version = V.version(expected);
    const [[row]] = await c.query(`SELECT CAST(version AS CHAR) AS version FROM ${table} WHERE id=? FOR UPDATE`, [rowId]);
    if (!row) V.fail('SKU_TAXONOMY_NOT_FOUND', '找不到分類資料', 404);
    if (row.version !== version) V.fail('SKU_TAXONOMY_VERSION_CONFLICT', '分類資料已變更，請重新載入', 409);
    V.increment(row.version);
    return version;
  }
  router.get('/', gate('read'), run(false, async (c) => {
    let divisions;
    try {
      [divisions] = await c.query('SELECT CAST(id AS CHAR) AS id,code,name,eyebrow,intro,sort_order,is_active,show_in_nav,CAST(version AS CHAR) AS version FROM business_divisions ORDER BY sort_order,id');
    } catch (e) {
      if (!missingColumn(e)) throw e; // before 053: no page copy yet
      [divisions] = await c.query('SELECT CAST(id AS CHAR) AS id,code,name,NULL AS eyebrow,NULL AS intro,sort_order,is_active,show_in_nav,CAST(version AS CHAR) AS version FROM business_divisions ORDER BY sort_order,id');
    }
    const [groups] = await c.query('SELECT CAST(id AS CHAR) AS id,CAST(division_id AS CHAR) AS division_id,name,slug,sort_order,is_active,show_in_nav,CAST(version AS CHAR) AS version FROM product_category_groups ORDER BY sort_order,id');
    const [categories] = await c.query('SELECT CAST(id AS CHAR) AS id,CAST(division_id AS CHAR) AS division_id,CAST(group_id AS CHAR) AS group_id,name,slug,sort_order,is_active,show_in_nav,CAST(version AS CHAR) AS version FROM product_categories ORDER BY sort_order,id');
    // MySQL returns TINYINT(1) as 1/0; the admin sends these back on save, where only true/false is accepted.
    const flags = (rows) => rows.map((r) => ({ ...r, is_active: Number(r.is_active) === 1, show_in_nav: Number(r.show_in_nav) === 1 }));
    return { divisions: flags(divisions), groups: flags(groups), categories: flags(categories) };
  }));
  router.post('/divisions', gate('write'), run(true, async (c, req) => {
    V.fields(req.body, ['code', 'name', 'eyebrow', 'intro', 'sortOrder', 'isActive', 'showInNav']);
    if (!DIVISION_CODES.has(req.body.code)) V.fail('SKU_TAXONOMY_INPUT_INVALID', '業務代碼不支援');
    const name = V.text(req.body.name, 100), order = sort(req.body.sortOrder);
    const active = bool(req.body.isActive), nav = bool(req.body.showInNav);
    const [result] = await c.query('INSERT INTO business_divisions(code,name,sort_order,is_active,show_in_nav,version,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,1,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))', [req.body.code, name, order, active, nav, V.id(String(req.user.id), 'actor')]);
    const newId = await lastId(c);
    await saveCopy(c, newId, req.body);
    return { id: newId, version: '1', inserted: result.affectedRows === 1 };
  }));
  router.patch('/divisions/:id', gate('write'), run(true, async (c, req) => {
    const divisionId = id(req.params.id);
    V.fields(req.body, ['expectedVersion', 'name', 'eyebrow', 'intro', 'sortOrder', 'isActive', 'showInNav']);
    const version = await expectedVersion(c, 'business_divisions', divisionId, req.body.expectedVersion);
    const fields = {
      name: V.text(req.body.name, 100),
      sortOrder: sort(req.body.sortOrder),
      isActive: bool(req.body.isActive),
      showInNav: bool(req.body.showInNav),
    };
    const [result] = await c.query('UPDATE business_divisions SET name=?,sort_order=?,is_active=?,show_in_nav=?,version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?', [fields.name, fields.sortOrder, fields.isActive, fields.showInNav, V.id(String(req.user.id), 'actor'), now().toISOString().replace('T', ' ').replace('Z', ''), divisionId, version]);
    if (result.affectedRows !== 1) V.fail('SKU_TAXONOMY_VERSION_CONFLICT', '分類資料已變更，請重新載入', 409);
    await saveCopy(c, divisionId, req.body);
    return { id: divisionId, version: V.increment(version) };
  }));
  router.post('/groups', gate('write'), run(true, async (c, req) => {
    V.fields(req.body, ['divisionId', 'name', 'slug', 'sortOrder', 'isActive', 'showInNav']);
    const divisionId = id(req.body.divisionId), name = V.text(req.body.name, 50), groupSlug = slug(req.body.slug);
    const order = sort(req.body.sortOrder), active = bool(req.body.isActive), nav = bool(req.body.showInNav);
    const [[division]] = await c.query('SELECT id FROM business_divisions WHERE id=? FOR SHARE', [divisionId]);
    if (!division) V.fail('SKU_DIVISION_NOT_FOUND', '找不到業務分區', 404);
    const [result] = await c.query('INSERT INTO product_category_groups(division_id,name,slug,sort_order,is_active,show_in_nav,version) VALUES(?,?,?,?,?,?,1)', [divisionId, name, groupSlug, order, active, nav]);
    return { id: await lastId(c), divisionId, version: '1', inserted: result.affectedRows === 1 };
  }));
  router.patch('/groups/:id', gate('write'), run(true, async (c, req) => {
    const groupId = id(req.params.id);
    V.fields(req.body, ['expectedVersion', 'name', 'sortOrder', 'isActive', 'showInNav']);
    const version = await expectedVersion(c, 'product_category_groups', groupId, req.body.expectedVersion);
    const values = [V.text(req.body.name, 50), sort(req.body.sortOrder), bool(req.body.isActive), bool(req.body.showInNav)];
    const [result] = await c.query('UPDATE product_category_groups SET name=?,sort_order=?,is_active=?,show_in_nav=?,version=version+1 WHERE id=? AND version=?', [...values, groupId, version]);
    if (result.affectedRows !== 1) V.fail('SKU_TAXONOMY_VERSION_CONFLICT', '分類資料已變更，請重新載入', 409);
    return { id: groupId, version: V.increment(version) };
  }));
  router.post('/categories', gate('write'), run(true, async (c, req) => {
    V.fields(req.body, ['divisionId', 'groupId', 'name', 'slug', 'sortOrder', 'isActive', 'showInNav']);
    const divisionId = id(req.body.divisionId), groupId = id(req.body.groupId);
    const name = V.text(req.body.name, 100), categorySlug = slug(req.body.slug);
    const order = sort(req.body.sortOrder), active = bool(req.body.isActive), nav = bool(req.body.showInNav);
    const [[parent]] = await c.query('SELECT id FROM product_category_groups WHERE id=? AND division_id=? FOR SHARE', [groupId, divisionId]);
    if (!parent) V.fail('SKU_TAXONOMY_PARENT_INVALID', '母分類不屬於此業務分區', 409);
    const [result] = await c.query('INSERT INTO product_categories(division_id,group_id,name,slug,sort_order,is_active,show_in_nav,version) VALUES(?,?,?,?,?,?,?,1)', [divisionId, groupId, name, categorySlug, order, active, nav]);
    return { id: await lastId(c), divisionId, groupId, version: '1', inserted: result.affectedRows === 1 };
  }));
  router.patch('/categories/:id', gate('write'), run(true, async (c, req) => {
    const categoryId = id(req.params.id);
    V.fields(req.body, ['expectedVersion', 'name', 'sortOrder', 'isActive', 'showInNav']);
    const version = await expectedVersion(c, 'product_categories', categoryId, req.body.expectedVersion);
    const values = [V.text(req.body.name, 100), sort(req.body.sortOrder), bool(req.body.isActive), bool(req.body.showInNav)];
    const [result] = await c.query('UPDATE product_categories SET name=?,sort_order=?,is_active=?,show_in_nav=?,version=version+1 WHERE id=? AND version=?', [...values, categoryId, version]);
    if (result.affectedRows !== 1) V.fail('SKU_TAXONOMY_VERSION_CONFLICT', '分類資料已變更，請重新載入', 409);
    return { id: categoryId, version: V.increment(version) };
  }));
  // Delete is only for empty rows (typos, test entries). Anything still in use stays and can be switched off instead;
  // the ON DELETE RESTRICT foreign keys are the final guard if a reference appears between the check and the DELETE.
  router.delete('/groups/:id', gate('write'), run(true, async (c, req) => {
    const groupId = id(req.params.id);
    V.fields(req.body || {}, ['expectedVersion']);
    const version = await expectedVersion(c, 'product_category_groups', groupId, (req.body || {}).expectedVersion);
    const [[used]] = await c.query('SELECT COUNT(*) AS n FROM product_categories WHERE group_id=?', [groupId]);
    if (Number(used.n) > 0) V.fail('SKU_TAXONOMY_IN_USE', '母分類下還有分類，請先刪除這些分類', 409);
    const [result] = await c.query('DELETE FROM product_category_groups WHERE id=? AND version=?', [groupId, version]);
    if (result.affectedRows !== 1) V.fail('SKU_TAXONOMY_VERSION_CONFLICT', '分類資料已變更，請重新載入', 409);
    return { id: groupId, deleted: true };
  }));
  router.delete('/categories/:id', gate('write'), run(true, async (c, req) => {
    const categoryId = id(req.params.id);
    V.fields(req.body || {}, ['expectedVersion']);
    const version = await expectedVersion(c, 'product_categories', categoryId, (req.body || {}).expectedVersion);
    const [[families]] = await c.query('SELECT COUNT(*) AS n FROM product_families WHERE category_id=?', [categoryId]);
    const [[products]] = await c.query('SELECT COUNT(*) AS n FROM products WHERE category_id=?', [categoryId]);
    if (Number(families.n) + Number(products.n) > 0)
      V.fail('SKU_TAXONOMY_IN_USE', '已有商品使用此分類，無法刪除；可改為取消啟用', 409);
    const [result] = await c.query('DELETE FROM product_categories WHERE id=? AND version=?', [categoryId, version]);
    if (result.affectedRows !== 1) V.fail('SKU_TAXONOMY_VERSION_CONFLICT', '分類資料已變更，請重新載入', 409);
    return { id: categoryId, deleted: true };
  }));
  return router;
}
module.exports = { createSkuTaxonomyRouter };
