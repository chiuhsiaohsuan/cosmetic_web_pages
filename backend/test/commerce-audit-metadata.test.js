'use strict';
// Offline only: SQL privilege behaviour is simulated, not a MySQL acceptance result.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const S=require('../services/commerce-store');
const metadata=()=>['UPDATE','DELETE'].map(event=>({TRIGGER_NAME:'commerce_audit_no_'+event.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:event,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:S.AUDIT_BODY}));
function connection(rows=metadata()){
 const calls=[];
 return {calls,async query(sql){calls.push(sql);assert.doesNotMatch(sql,/information_schema\.TRIGGERS/i,'DML account cannot inspect privileged metadata directly');assert.match(sql,/^SELECT .* FROM commerce_audit_trigger_metadata WHERE TRIGGER_SCHEMA=DATABASE\(\)$/);return [structuredClone(rows)];}};
}
test('DML-only metadata access uses one schema-scoped SELECT via the approved view',async()=>{
 const c=connection();await S.assertAuditProtection(c);assert.equal(c.calls.length,1);
 await S.assertAuditProtection(c);assert.equal(c.calls.length,2,'recheck rather than cache a previous success');
});
test('unavailable view, missing grants or missing definer is BLOCKED without fallback or retries',async()=>{
 for(const code of ['ER_NO_SUCH_TABLE','ER_TABLEACCESS_DENIED_ERROR','ER_NO_SUCH_USER','ER_VIEW_INVALID']){
  let calls=0;await assert.rejects(S.assertAuditProtection({query:async()=>{calls++;throw Object.assign(Error('Synthetic DB failure'),{code});}}),{code:'COMMERCE_AUDIT_METADATA_UNAVAILABLE',status:503});assert.equal(calls,1);
 }
});
test('invisible, missing, duplicated or additional triggers cannot satisfy audit protection',async()=>{
 const rows=metadata();for(const bad of [[],[rows[0]],[rows[0],rows[0]],[...rows,{...rows[0],TRIGGER_NAME:'unexpected_trigger'}]])await assert.rejects(S.assertAuditProtection(connection(bad)),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
});
test('trigger name alone is insufficient: event, table, timing and row orientation must match',async()=>{
 for(const [field,value]of [['TRIGGER_NAME','different'],['ACTION_TIMING','AFTER'],['EVENT_MANIPULATION','INSERT'],['EVENT_OBJECT_TABLE','another_table'],['ACTION_ORIENTATION','STATEMENT']]){
  const rows=metadata();rows[0][field]=value;await assert.rejects(S.assertAuditProtection(connection(rows)),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
 }
});
test('complete logic must reject every change, without conditions, no-op bodies or extra SQL',async()=>{
 for(const body of [null,'',"BEGIN SET @skip=1; END",S.AUDIT_BODY.replace('45000','01000'),S.AUDIT_BODY.replace('SIGNAL','RESIGNAL'),"BEGIN IF FALSE THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END IF; END",S.AUDIT_BODY+'; SELECT 1',S.AUDIT_BODY.replace('Commerce','commerce')]){
  const rows=metadata();rows[1].ACTION_STATEMENT=body;await assert.rejects(S.assertAuditProtection(connection(rows)),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
 }
});
test('formatting differences in SQL keywords and whitespace preserve the exact rejecting logic',async()=>{
 const rows=metadata();rows[0].ACTION_STATEMENT="  begin\n signal sqlstate '45000' set MESSAGE_TEXT = 'Commerce audit is append-only' ;\n end;  ";await S.assertAuditProtection(connection(rows));
});
test('failed audit inspection rolls back before any business writes and releases the connection',async()=>{
 let writes=0,commits=0,rollbacks=0,releases=0;
 const c={async query(sql){
  if(sql.startsWith('SET '))return [[]];
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[]];
  throw Error('Unexpected SQL');
 },beginTransaction:async()=>{},commit:async()=>{commits++;},rollback:async()=>{rollbacks++;},release(){releases++;}};
 await assert.rejects(S.transaction({getConnection:async()=>c},async()=>{writes++;}),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});assert.equal(writes,0);assert.equal(commits,0);assert.equal(rollbacks,1);assert.equal(releases,1);
});
test('proposed local view is nonupdatable, non-overwriting and exposes only the audit metadata',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../migrations/027_commerce_local_trigger_metadata.proposed.sql'),'utf8');
 const sql=source.split('\n').filter(line=>!line.trimStart().startsWith('--')).join('\n');
 assert.equal((sql.match(/\bCREATE\b/gi)||[]).length,1);
 assert.match(sql,/CREATE ALGORITHM=TEMPTABLE SQL SECURITY DEFINER\s+VIEW cosmetic_e2e_phase4_20261108\.commerce_audit_trigger_metadata AS/);
 assert.match(sql,/FROM information_schema\.TRIGGERS\s+WHERE TRIGGER_SCHEMA='cosmetic_e2e_phase4_20261108'\s+AND EVENT_OBJECT_TABLE='commerce_admin_audit';/);
 assert.doesNotMatch(sql,/\b(?:OR REPLACE|DROP|ALTER|GRANT|REVOKE|INSERT|UPDATE|DELETE|CALL|UNION)\b/i);
 assert.match(sql,/ACTION_STATEMENT/);assert.doesNotMatch(sql,/\bDEFINER\s*=/i,'creator remains explicit operator, no embedded account or password');
 const original=fs.readFileSync(path.join(__dirname,'../migrations/025_commerce_release.proposed.sql'),'utf8');
 const bodies=[...original.matchAll(/\n(BEGIN SIGNAL[^\n]+)\$\$/g)].map(match=>match[1]);
 assert.equal(bodies.length,2);assert.ok(bodies.every(S.auditBodyMatches),'runtime comparison must accept the actual proposed unconditional trigger bodies');
});
