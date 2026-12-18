const { fail } = require('./orders');
function adminId(value) {
  if (typeof value !== 'string') fail('請輸入有效編號');
  const id = value.trim().replace(/^#/, '');
  if (!/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n) fail('請輸入有效編號');
  return id;
}
/** A 訂單編號 (schema 071) or the start of one, e.g. 261217K7 → '261217K7'; null for an internal id (up to 6 digits). */
function orderNoPrefix(value) {
  const q = typeof value === 'string' ? value.trim().toUpperCase().replace(/^#/, '') : '';
  return /^[0-9]{7}[0-9A-Z]{0,5}$|^[0-9]{6}[0-9A-Z]{1,6}$/.test(q) && !/^[1-9][0-9]{0,5}$/.test(q) ? q : null;
}
module.exports = { adminId, orderNoPrefix };
