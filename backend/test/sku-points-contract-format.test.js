'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),C=require('../services/sku-points-contract');
test('member-limit CHECK accepts only equivalent escaped MySQL literal representations',()=>{
 for(const charset of ['utf8mb4','ascii','big5']){
  const escaped=C.MEMBER_LIMIT_CHECK.replace(/'(sku_lifetime|unlimited|requests|units)'/g,(_match,literal)=>'_'+charset+"\\'"+literal+"\\'");
  assert.equal(C.validMemberLimitCheck(escaped),true);
  assert.equal(C.validMemberLimitCheck(escaped+' OR 1=1'),false);
  assert.equal(C.validMemberLimitCheck(escaped.replace('sku_lifetime','unknown_scope')),false);
  assert.equal(C.validMemberLimitCheck(escaped.replace('per_member_limit > 0','per_member_limit > 1')),false);
  assert.equal(C.validMemberLimitCheck(escaped.replace('member_limit_scope IS NOT NULL','member_limit_scope IS NULL')),false);
 }
});
