const { fail } = require('./orders');
const { input } = require('./categories');
function groupId(value) {
  if (value === undefined || value === null || value === '') return null;
  if (
    !['string', 'number'].includes(typeof value) ||
    !/^[1-9]\d*$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value))
  )
    fail('母分類編號無效');
  return Number(value);
}
async function lockGroup(c, id, retainedId = null) {
  if (id === null) return;
  const [[group]] = await c.query('SELECT * FROM product_category_groups WHERE id=? FOR UPDATE', [
    id,
  ]);
  if (!group) fail('母分類不存在');
  if (!group.is_active && Number(retainedId) !== id) fail('此母分類已停用，請選擇啟用的母分類');
}
module.exports = { groupId, lockGroup, input };
