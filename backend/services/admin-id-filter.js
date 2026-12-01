const { fail } = require('./orders');
function adminId(value) {
  if (typeof value !== 'string') fail('請輸入有效編號');
  const id = value.trim().replace(/^#/, '');
  if (!/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n) fail('請輸入有效編號');
  return id;
}
module.exports = { adminId };
