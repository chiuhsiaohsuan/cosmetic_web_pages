const { fail } = require('./orders');
function catalogInput(body, current = {}) {
  const visibility = body.catalog_visibility ?? current.catalog_visibility ?? 'public';
  const fulfillment = body.fulfillment_type ?? current.fulfillment_type ?? 'physical';
  if (
    !['public', 'points_only'].includes(visibility) ||
    !['physical', 'manual_review'].includes(fulfillment)
  )
    fail('無效的商品展示或履約設定');
  if (fulfillment !== 'physical' && visibility !== 'points_only')
    fail('非實體商品須設為商城專用，履約政策確認前不可一般結帳');
  return { visibility, fulfillment };
}
// Missing metadata is compatible with existing pre-migration in-memory fixtures only.
// The reviewed schema uses NOT NULL defaults, so real rows always contain these fields.
const cashEligible = (p) =>
  (p.catalog_visibility ?? 'public') === 'public' &&
  (p.fulfillment_type ?? 'physical') === 'physical';
const physical = (p) => (p.fulfillment_type ?? 'physical') === 'physical';
module.exports = { catalogInput, cashEligible, physical };
