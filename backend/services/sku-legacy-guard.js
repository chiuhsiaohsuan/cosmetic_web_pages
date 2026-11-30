'use strict';
const { fail } = require('./sku-validation');
const { assertPointsKind } = require('./sku-capabilities');
function product(p) {
  assertPointsKind(p);
  if (p?.family_id != null || (p?.sku_version != null && String(p.sku_version) !== '0'))
    fail('SKU_LEGACY_WRITER_BLOCKED', '此商品須使用已核准的 SKU 管理流程，舊寫入器不可修改', 409);
}
function payload(body) {
  if (
    body &&
    [
      'family_id',
      'familyId',
      'skuId',
      'sku_version',
      'stock_version',
      'expectedStockVersion',
      'product_kind',
      'productKind',
      'options_json',
      'options',
      'variant_asset_id',
    ].some((k) => Object.hasOwn(body, k))
  )
    fail('SKU_LEGACY_WRITER_BLOCKED', '舊商品介面不接受新的 SKU 或服務資料', 409);
}
async function taxonomy(c, id, kind = 'category') {
  // Current locking read: an earlier category hint may already have opened an RR snapshot.
  const sql =
    kind === 'group'
      ? 'SELECT f.id FROM product_families f JOIN product_categories cat ON cat.id=f.category_id WHERE cat.group_id=? LIMIT 1 FOR SHARE'
      : 'SELECT id FROM product_families WHERE category_id=? LIMIT 1 FOR SHARE';
  try {
    const [rows] = await c.query(sql, [id]);
    if (rows.length)
      fail('SKU_LEGACY_WRITER_BLOCKED', '此分類已有商品主檔引用，請使用核准的分類管理流程', 409);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return;
    throw e;
  }
}
async function mappedId(c,id){
  try{const [[p]]=await c.query('SELECT family_id,sku_version FROM products WHERE id=? FOR SHARE',[id]);product(p);}
  catch(e){if(e.code!=='ER_BAD_FIELD_ERROR')throw e;
    // Metadata visibility is permission dependent. Only two independently proven absent
    // columns allow a pre-021 legacy schema. Permission/connection failures never fall back.
    let absent=0;for(const column of ['family_id','sku_version'])try{await c.query(`SELECT ${column} FROM products WHERE id=?`,[id]);}catch(error){if(error.code!=='ER_BAD_FIELD_ERROR')throw error;absent++;}
    if(absent!==2)fail('SKU_SCHEMA_NOT_READY','SKU Schema 不完整，停止舊交易',503);
  }
}
module.exports = { product, payload, taxonomy, mappedId };
