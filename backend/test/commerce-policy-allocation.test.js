'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {pricing}=require('../services/commerce-policy');

test('discounted line allocations use largest remainders and sum to the order subtotal',()=>{
 const result=pricing(['1.00','1.00','1.00'],'0.00',5000);
 assert.equal(result.subtotal,'2.00');
 assert.deepEqual(result.itemPaidAmounts,['0.67','0.67','0.66']);
 assert.equal(result.itemPaidAmounts.reduce((sum,value)=>sum+BigInt(value.replace('.','')),0n),200n);
});

test('discount allocation uses proportional weights before stable tie-breaking',()=>{
 const result=pricing(['1.00','2.00'],'0.00',5000);
 assert.deepEqual(result.itemPaidAmounts,['0.67','1.33']);
});
