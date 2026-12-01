'use strict';
const M = require('./money');
// Preserve legacy JSON-number input, but validate its original token before JSON rounding.
// Only a boolean survives parsing; no raw payment body is retained.
function verifyPaymentMoney(req, _res, buffer) {
  if(require('./commerce-policy').enabled()){
    req.commerceMoneyLexicalValid=true;
    try{JSON.parse(buffer.toString('utf8'),function(key,value,context){if(['price','regularPrice','memberPrice','member_price','amount','goodsAmount','shippingAmount'].includes(key)&&typeof value==='number'){try{const cents=M.parseMoneyToCents(context?.source??'');if(cents%100n!==0n)req.commerceMoneyLexicalValid=false;}catch{req.commerceMoneyLexicalValid=false;}}return value;});}catch{} // JSON parser handles syntax errors.
  }
  if (!/^\/api\/(?:admin\/)?payments(?:[/?]|$)/.test(req.originalUrl || req.url || '')) return;
  const valid = new WeakMap();
  let body;
  try {
    body = JSON.parse(buffer.toString('utf8'), function (key, value, context) {
      if (key === 'amount' && typeof value === 'number') {
        try { M.parseMoneyToCents(context?.source ?? ''); valid.set(this, true); }
        catch { valid.set(this, false); }
      }
      return value;
    });
  } catch { return; } // express.json handles malformed JSON itself.
  req.paymentAmountLexicalValid = body && typeof body === 'object' ? valid.get(body) !== false : false;
}
module.exports = { verifyPaymentMoney };
