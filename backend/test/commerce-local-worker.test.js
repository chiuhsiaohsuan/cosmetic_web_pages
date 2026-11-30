'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{parse}=require('../workers/commerce-local.cjs');
test('notification-only mode requires one event ID and never invokes maintenance',async()=>{
 const {cycle}=require('../workers/commerce-local.cjs');
 assert.deepEqual(parse(['--notify-once','--run-tag','WEB-07bf922cf8cc45b7','--admin-audit-review','--notification-id','5']),{mode:'notify-once',tag:'WEB-07bf922cf8cc45b7',notificationId:'5'});
 assert.throws(()=>parse(['--notify-once','--run-tag','WEB-07bf922cf8cc45b7','--admin-audit-review']));
 let sends=0;const result=await cycle({maintenance:async()=>{throw Error('Maintenance forbidden');},dispatchOne:async()=>{sends++;return {status:'mock_sent'};}},'notify-once');
 assert.equal(result.maintenance.status,'not_requested');assert.equal(result.delivery.status,'mock_sent');assert.equal(sends,1);
});
test('local Worker defaults to a disconnected plan, and requires tag plus explicit startup review',()=>{
 assert.deepEqual(parse([]),{mode:'plan'});assert.deepEqual(parse(['--plan']),{mode:'plan'});
 for(const mode of ['--preflight','--once','--run'])assert.deepEqual(parse([mode,'--run-tag','WEB-0123456789abcdef','--admin-audit-review']),{mode:mode.slice(2),tag:'WEB-0123456789abcdef'});
 for(const args of [['--run'],['--once','--mode','mock'],['--run','--run-tag','S4-d427bd63c2df47a5','--admin-audit-review'],['--run','--run-tag','WEB-0123456789abcdef','--admin-audit-review','--line']])assert.throws(()=>parse(args),{code:'ARGUMENTS'});
});
