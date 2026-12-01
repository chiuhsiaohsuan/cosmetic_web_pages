'use strict';
// Local startup review with fake connections only, never real MySQL or credentials.
const test=require('node:test'),assert=require('node:assert/strict');
const A=require('../services/commerce-local-audit-review'),S=require('../services/commerce-store'),T=require('../services/local-commerce-target').TARGET;
function admin({uuid=T.uuid,account='cosmetic_phase4_migrator@127.0.0.1',rows,warning=false,globalGrant=false}={}){
 const calls=[];rows??=['UPDATE','DELETE'].map(event=>({TRIGGER_SCHEMA:T.database,TRIGGER_NAME:'commerce_audit_no_'+event.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:event,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:S.AUDIT_BODY,DEFINER:'cosmetic_phase4_migrator@127.0.0.1'}));
 return {calls,rows,async query(sql){calls.push(sql);
  if(sql==='SHOW WARNINGS')return [warning?[{Code:1287}]:[]];
  if(sql.startsWith('SELECT VERSION()'))return [[{version:'8.4.13',uuid,port:33386,bindAddress:'127.0.0.1',db:T.database,account,activeRole:'NONE',mode:'STRICT_TRANS_TABLES',fk:1,partialRevokes:0}]];
  if(sql==='SHOW GRANTS')return [[{g:globalGrant?'GRANT ALL PRIVILEGES ON *.* TO `cosmetic_phase4_migrator`@`127.0.0.1`':'GRANT SELECT, CREATE, REFERENCES, ALTER, CREATE VIEW, SHOW VIEW, TRIGGER ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_migrator`@`127.0.0.1`'}]];
  if(sql==='SET SESSION TRANSACTION READ ONLY')return [{}];
  if(sql==='SELECT @@SESSION.transaction_read_only AS readOnly')return [[{readOnly:1}]];
  if(sql.includes('FROM information_schema.TRIGGERS'))return [rows];
  throw Error('Admin connection attempted unexpected SQL: '+sql);
 }};
}
function app({uuid=T.uuid,globalGrant=false}={}){const calls=[],c={calls,destroyed:0,async query(sql){calls.push(sql);
 if(sql.startsWith('SELECT @@server_uuid'))return [[{uuid,port:33386,bindAddress:'127.0.0.1',db:T.database,account:'cosmetic_phase4_app@127.0.0.1',role:'NONE',fk:1,mode:'STRICT_TRANS_TABLES',version:'8.4.13'}]];
 if(sql==='SHOW GRANTS')return [[{g:globalGrant?'GRANT ALL PRIVILEGES ON *.* TO `cosmetic_phase4_app`@`127.0.0.1`':'GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_app`@`127.0.0.1`'}]];
 if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[]];
 throw Error('Unexpected app SQL: '+sql);
 },destroy(){c.destroyed++;}};return c;}
test('explicit startup review validates actual metadata with admin, then accepts only the DML app connection',async()=>{
 const r=admin(),proof=await A.review(r),c=app();A.bind(c,proof);await S.assertAuditProtection(c);
 assert.equal(proof.liveDdlMonitoring,false);assert.equal(proof.validForSeconds,3600);assert.ok(Object.isFrozen(proof));
 assert.ok(r.calls.every(sql=>/^(SELECT|SHOW|SET SESSION TRANSACTION READ ONLY$)/.test(sql)));
 assert.ok(!c.calls.some(sql=>sql.includes('TRIGGERS')||sql.includes('commerce_audit_trigger_metadata')));
});
test('no registered review means no fallback: the observed empty app view remains BLOCKED',async()=>{
 const c=app();await assert.rejects(S.assertAuditProtection(c),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});assert.equal(c.calls.length,1);
});
test('plain JSON cannot forge a completed administrator review',()=>{
 assert.throws(()=>A.bind(app(),{mode:'LOCAL_ADMIN_STARTUP_REVIEW',validForSeconds:3600}),{code:'LOCAL_AUDIT_REVIEW_REQUIRED'});
});
test('wrong UUID, wrong admin account or global privilege cannot produce a review',async()=>{
 for(const options of [{uuid:'wrong'},{account:'root@localhost'},{account:'cosmetic_phase4_app@127.0.0.1'},{globalGrant:true}])await assert.rejects(A.review(admin(options)));
});
test('missing metadata, changed trigger logic, changed definer or warnings stop review',async()=>{
 await assert.rejects(A.review(admin({rows:[]})),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
 const changed=admin();changed.rows[0].ACTION_STATEMENT='BEGIN END';await assert.rejects(A.review(changed),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
 const definer=admin();definer.rows[0].DEFINER='root@localhost';await assert.rejects(A.review(definer),{code:'LOCAL_AUDIT_REVIEW_WRONG_DEFINER'});
 await assert.rejects(A.review(admin({warning:true})),{code:'LOCAL_AUDIT_REVIEW_WARNING'});
});
test('runtime target and app privilege drift block without falling back to admin or view',async()=>{
 const proof=await A.review(admin());for(const options of [{uuid:'wrong'},{globalGrant:true}]){const c=app(options);A.bind(c,proof);await assert.rejects(S.assertAuditProtection(c));assert.ok(!c.calls.some(sql=>sql.includes('TRIGGERS')||sql.includes('commerce_audit_trigger_metadata')));}
});
test('review freezes metadata rather than retaining mutable admin result rows',async()=>{
 const r=admin(),proof=await A.review(r),c=app();r.rows[0].ACTION_STATEMENT='BEGIN END';A.bind(c,proof);await assert.doesNotReject(S.assertAuditProtection(c));
});
test('expiration uses a monotonic clock and prevents further queries without fallback',async()=>{
 let time=100;const proof=await A.review(admin(),{clock:()=>time}),c=app();A.bind(c,proof);assert.equal(A.remaining(proof),3600000);time+=3600000;assert.equal(A.remaining(proof),0);assert.throws(()=>A.assertActive(c),{code:'LOCAL_AUDIT_REVIEW_EXPIRED'});
 await assert.rejects(S.assertAuditProtection(c),{code:'LOCAL_AUDIT_REVIEW_EXPIRED'});assert.equal(c.calls.length,0);
});
test('explicit revocation blocks a previously validated connection',async()=>{
 const proof=await A.review(admin()),c=app();A.bind(c,proof);A.revoke(proof);await assert.rejects(S.assertAuditProtection(c),{code:'LOCAL_AUDIT_REVIEW_EXPIRED'});
});
test('connection wrappers inherit only genuine registered review and verify their own target',async()=>{
 const proof=await A.review(admin()),raw=app(),wrapper={query:raw.query.bind(raw)};A.bind(raw,proof);A.inherit(raw,wrapper);await S.assertAuditProtection(wrapper);assert.equal(raw.calls.length,2);
 const unreviewed=app(),other=app();A.inherit(unreviewed,other);await assert.rejects(S.assertAuditProtection(other),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
});
test('pool rejects and destroys an unexpected target before returning a connection',async()=>{
 const proof=await A.review(admin()),c=app({uuid:'wrong'}),pool=A.wrapPool({getConnection:async()=>c},proof);await assert.rejects(pool.getConnection());assert.equal(c.destroyed,1);
});
test('production cannot consume local startup review',async()=>{
 const proof=await A.review(admin()),c=app();A.bind(c,proof);const previous=process.env.NODE_ENV;process.env.NODE_ENV='production';
 try{await assert.rejects(S.assertAuditProtection(c),{code:'LOCAL_AUDIT_REVIEW_REQUIRED'});}finally{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;}
});
