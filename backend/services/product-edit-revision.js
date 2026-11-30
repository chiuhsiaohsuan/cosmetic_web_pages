'use strict';
const crypto = require('node:crypto');
// A metadata compare-and-swap fingerprint, not a SKU/stock version or authorization token.
const columns = [
  'id',
  'name',
  'price',
  'member_price',
  'category',
  'category_id',
  'isHot',
  'specification',
  'storage',
  'usage',
  'notice',
  'image',
  'content_layout',
  'product_code',
  'variant_group',
  'variant_label',
  'catalog_visibility',
  'fulfillment_type',
  'status',
];
function revision(product, skins = []) {
  const values = columns.map((k) => {
    let v = product[k] ?? null;
    if (k === 'content_layout' && typeof v === 'string') {
      try {
        v = JSON.parse(v);
      } catch {}
    }
    return v;
  });
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([values, skins.map(String).sort()]))
    .digest('hex');
}
module.exports = { revision };
