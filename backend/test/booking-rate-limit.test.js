'use strict';
// Existing repository SQL against an in-memory counter double, never MySQL.
const test=require('node:test'),assert=require('node:assert/strict'),{createLimiter,LIMITS}=require('../services/booking-rate-limit');
function fixture(){const counters=new Map(),state={at:Date.parse('2026-11-12T01:00:00.000Z'),commits:0,queries:0};
 const c={async query(sql,a){state.queries++;assert.match(a[0],/^[a-f0-9]{64}$/);assert.match(a[1],/^\d{4}-\d\d-\d\d \d\d:\d\d:00\.000$/);const key=a[0]+':'+a[1];
  if(sql.startsWith('INSERT INTO member_security_rates')){counters.set(key,(counters.get(key)||0)+1);return [{}];}
  assert.ok(sql.startsWith('SELECT attempts FROM member_security_rates'));assert.ok(sql.endsWith('FOR UPDATE'));return [[{attempts:counters.get(key)}]];
 }};
 const options={pool:null,secret:Buffer.alloc(32,7),now:()=>state.at,transaction:async work=>{const result=await work(c);state.commits++;return result;}};
 return {state,counters,options,limiter:createLimiter(options)};
}
test('write quota counts denied and failed business attempts, survives new instances and resets only at a new window',async()=>{
 const {limiter,state,options}=fixture(),request={userId:1000,ip:'127.0.0.1',write:true};
 for(let n=0;n<LIMITS.write;n++)assert.equal((await limiter.consume(request)).allowed,true);
 assert.equal((await limiter.consume(request)).allowed,false);assert.equal(state.commits,13);
 assert.equal((await createLimiter(options).consume(request)).allowed,false);
 state.at+=60000;assert.equal((await limiter.consume(request)).allowed,true);
});
test('LINE verification and shared IP quotas apply independently of member identity',async()=>{
 const first=fixture();for(let n=0;n<LIMITS.line;n++)assert.equal((await first.limiter.consume({userId:1000,ip:'local',line:true})).allowed,true);assert.equal((await first.limiter.consume({userId:1000,ip:'local',line:true})).allowed,false);
 const second=fixture();for(let n=0;n<LIMITS.ip;n++)assert.equal((await second.limiter.consume({userId:1000+n,ip:'shared-nat'})).allowed,true);assert.equal((await second.limiter.consume({userId:9999,ip:'shared-nat'})).allowed,false);
});
test('missing persistent HMAC key and unknown counter COMMIT fail closed without retry',async()=>{
 const {options}=fixture();await assert.rejects(createLimiter({...options,secret:Buffer.alloc(0)}).consume({userId:1,ip:'local'}),{code:'BOOKING_RATE_NOT_CONFIGURED'});
 let calls=0;const limiter=createLimiter({...options,transaction:async()=>{calls++;throw Object.assign(Error('Unknown commit'),{code:'COMMERCE_COMMIT_UNKNOWN'});}});await assert.rejects(limiter.consume({userId:1,ip:'local'}),{code:'COMMERCE_COMMIT_UNKNOWN'});assert.equal(calls,1);
});
test('throttled booking request returns Retry-After before LINE verification or business SQL',async()=>{
 let verify=0,connections=0,result,status,retry;
 const router=require('../routes/service-booking-requests').createRouter({pool:{getConnection(){connections++;throw Error('must not open');}},env:{SERVICE_SLOTS_ENABLED:'true',SERVICE_BOOKING_REQUESTS_ENABLED:'true'},limiter:{async consume(args){assert.equal(args.write,true);assert.equal(args.line,true);return {allowed:false,retryAfterSeconds:45};}},verifyLiff:async()=>{verify++;return 'unused';}});
 const handler=router.stack.find(layer=>layer.route?.path==='/'&&layer.route.methods.post).route.stack[0].handle;
 await handler({method:'POST',user:{id:1000,role:'member'},ip:'127.0.0.1',get:name=>name==='X-Booking-Client'?'liff':null},{set(name,value){assert.equal(name,'Retry-After');retry=value;},status(value){status=value;return this;},json(value){result=value;}});
 assert.equal(status,429);assert.equal(retry,'45');assert.equal(result.code,'BOOKING_RATE_LIMIT');assert.equal(verify,0);assert.equal(connections,0);
});
