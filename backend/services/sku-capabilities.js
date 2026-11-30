'use strict';
const { fail } = require('./sku-validation');
const names = {
  read: 'SKU_CATALOG_READ_ENABLED',
  write: 'SKU_ADMIN_WRITE_ENABLED',
  stock: 'SKU_INVENTORY_ADJUST_ENABLED',
  activation: 'SKU_PRODUCT_ACTIVATION_ENABLED',
};
function enabled(env, cap) {
  return env[names[cap]] === 'true';
}
function requireCapability(env, cap, { executionApproved = false } = {}) {
  if (!enabled(env, cap)) fail('SKU_DISABLED', '此功能尚未開放', 503);
  if (cap !== 'read' && !executionApproved)
    fail('SKU_EXECUTION_NOT_APPROVED', '正式 SKU 寫入尚未核准', 503);
  if (cap !== 'read' && !enabled(env, 'read'))
    fail('SKU_LOOKUP_NOT_READY', '請求結果查詢尚未開放，不可開始寫入', 503);
  if (cap === 'activation' && !enabled(env, 'write'))
    fail('SKU_WRITE_NOT_READY', '商品編輯功能尚未開放', 503);
}
// Service types are NEVER inferred from names, URL or browser storage.
function assertPointsKind(p) {
  if (
    ['appointment_service', 'service_package', 'service'].includes(
      p?.product_kind ?? p?.productKind,
    )
  )
    fail('SKU_SERVICE_POINTS_FORBIDDEN', '療程與療程套票不提供點數兌換', 409);
}
module.exports = { names, enabled, requireCapability, assertPointsKind };
