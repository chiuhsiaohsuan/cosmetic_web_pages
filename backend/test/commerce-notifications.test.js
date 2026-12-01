'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),N=require('../services/commerce-notifications'),{createLineSender}=require('../services/commerce-worker');
test('appointment text uses explicit Taipei time and refuses ambiguous timestamps',()=>{
 assert.match(N.notificationText('appointment_reminder',{startsAt:'2026-11-12T16:30:00.000Z'}),/2026\/11\/13 00:30/);
 for(const startsAt of ['2026-11-12 16:30:00','invalid',null])assert.equal(N.notificationText('appointment_reminder',{startsAt}),N.TEMPLATES.appointment_reminder);
 assert.equal(N.notificationText('appointment_cancelled',{startsAt:'2026-11-12T16:30:00.000Z'}),N.TEMPLATES.appointment_cancelled);
});
test('outbox and in-app summaries agree and details cannot replace the trusted text',async()=>{
 const calls=[],c={async query(sql,args){calls.push(args);return [{affectedRows:1}];}};
 await N.enqueue(c,{userId:1,kind:'appointment_confirmed',eventKey:'appointment:1:1:notice',details:{orderId:'1',startsAt:'2026-11-12T16:30:00.000Z',text:'untrusted'}});
 assert.equal(JSON.parse(calls[0][3]).text,calls[1][6]);assert.match(calls[1][6],/2026\/11\/13 00:30/);assert.doesNotMatch(calls[1][6],/untrusted/);
});
test('LINE links are fixed local routes selected by kind, never payload URLs (fetch Mock)',async()=>{
 for(const [kind,path] of [['points_available','/member/points'],['booking_request_received','/member/booking'],['email_changed','/member/profile'],['appointment_reminder','/member/booking'],['order_paid','/orders']]){
  let body;const sender=createLineSender({token:'synthetic',approved:true,siteUrl:'https://example.invalid/',fetchImpl:async(_url,options)=>{body=JSON.parse(options.body);return {ok:true};}});
  await sender.send({to:'U'+'a'.repeat(32),event:{kind,provider_key:'synthetic'},payload:{text:'Synthetic',url:'https://untrusted.invalid/'}});
  assert.equal(body.messages[0].text,'Synthetic\nhttps://example.invalid'+path);
 }
});
