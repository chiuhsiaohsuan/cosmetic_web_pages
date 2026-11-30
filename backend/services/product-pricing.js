function fail(message, status = 400) {
  throw Object.assign(Error(message), { status });
}
const M = require('./money');
function amount(value) { try { return Number(M.parseMoneyToCents(value)); } catch { fail('Invalid money value'); } }
function fromCents(cents) {
  if (!Number.isSafeInteger(cents)) fail('Invalid money value');
  try { return M.formatCents(BigInt(cents)); } catch { fail('Invalid money value'); }
}
function money(value) { const result=fromCents(amount(value));if(require('./commerce-policy').enabled())require('./commerce-policy').integerMoney(result);return result; }

function quote(product, member) {
  const regular = amount(product.price);
  const discounted = product.member_price == null ? regular : amount(product.member_price);
  if (discounted > regular) fail('會員價不可高於一般售價');
  const effective = member ? discounted : regular;
  return {
    regular_price: regular / 100,
    member_price: discounted / 100,
    price: effective / 100,
    member_discount: (regular - effective) / 100,
  };
}
function memberInput(body) {
  // Old API clients remain compatible: omission preserves the existing member price.
  if (!Object.hasOwn(body, 'member_price')) return undefined;
  const n = money(body.member_price);
  if (amount(n) > amount(body.price))
    fail('請填寫會員價，且不得高於一般售價');
  return n;
}
async function save(connection, productId, body) {
  const n = memberInput(body);
  if (n === undefined) return;
  try {
    await connection.query('UPDATE products SET member_price=? WHERE id=?', [n, productId]);
  } catch (e) {
    if (e.code === 'ER_BAD_FIELD_ERROR') fail('會員價資料欄位尚未建置', 503);
    throw e;
  }
}
module.exports = { amount, fromCents, money, quote, save, memberInput };
