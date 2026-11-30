'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const M = require('../services/money'), E = require('../services/points-earn-policy');
const vectors = require('../../shared/money-vectors.json');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
function frontend() {
  const source = fs.readFileSync(path.join(__dirname,'../../src/app/shared/money.ts'),'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {}; vm.runInNewContext(output, { exports }); return exports;
}
for (const [label, money] of [['backend',M],['frontend',frontend()]]) {
  test(`${label}: shared parsing/multiplication vectors and currency boundaries`, () => {
    for (const [input, expected] of vectors.valid) assert.equal(money.formatCents(money.parseMoneyToCents(input)),expected);
    for (const input of [...vectors.invalid, NaN, Infinity, null, {}, -1]) assert.throws(()=>money.parseMoneyToCents(input));
    for (const [price, qty, expected] of vectors.multiply) assert.equal(money.multiplyMoney(price,qty),expected);
    assert.equal(money.sumMoney(['0.10','0.20']),'0.30');
    assert.equal(money.calculateDiscount('29.99','19.99',2),'20.00');
    assert.equal(money.sumMoney(['39.98','80.00']),'119.98');
    assert.throws(()=>money.subtractMoney('19.99','29.99'));
    for (const qty of [-1,1.5,NaN,Number.MAX_SAFE_INTEGER]) assert.throws(()=>money.multiplyMoney('1.00',qty));
    assert.throws(()=>money.multiplyMoney('2147483647.00',2));
    assert.throws(()=>money.sumMoney(['2147483647.00','0.01']));
    for (let i=0;i<100;i++) { const n=BigInt(i)*1234567n; assert.equal(money.parseMoneyToCents(money.formatCents(n)),n); }
  });
}
test('earn is integer points after summing eligible cents, never a cash conversion',()=>{
  for(const [amount,expected] of vectors.earn) assert.equal(E.calculateEarnedPoints(M.parseMoneyToCents(amount)),expected);
  assert.equal(E.calculateEarnedPoints(M.parseMoneyToCents(M.sumMoney(['0.60','0.60']))),1);
  assert.throws(()=>E.calculateEarnedPoints(-1n)); assert.throws(()=>E.calculateEarnedPoints(M.MAX_CENTS+1n));
  assert.throws(()=>E.calculateEarnedPoints(1999));
});
test('payment raw numeric token rejects exponents/rounding tricks without retaining payload',()=>{
  const {verifyPaymentMoney}=require('../services/payment-money');
  for(const [raw,expected] of [['19.99',true],['1e3',false],['-0',false],['19.990000000000000001',false],['2147483647.01',false]]){
    const req={originalUrl:'/api/payments'};verifyPaymentMoney(req,{},Buffer.from(`{"amount":${raw},"private":"synthetic"}`));
    assert.equal(req.paymentAmountLexicalValid,expected);assert.deepEqual(Object.keys(req).sort(),['originalUrl','paymentAmountLexicalValid']);
  }
});
