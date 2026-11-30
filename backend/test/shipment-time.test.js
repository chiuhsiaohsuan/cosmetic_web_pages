'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {serialize}=require('../services/shipment-time');
test('shipment writes require all four exact nullable UTC basis columns',async()=>{
 const base=[['orders','shipped_at','datetime(3)'],['shipments','source','varchar(32)'],['shipments','status_updated_at','datetime(3)']].map(([TABLE_NAME,COLUMN_NAME,COLUMN_TYPE])=>({TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE:'YES',COLUMN_DEFAULT:null,...(COLUMN_NAME==='source'?{CHARACTER_SET_NAME:'ascii',COLLATION_NAME:'ascii_bin'}:{})}));
 const extra=[['orders','shipped_at_basis'],['shipments','shipped_at_basis'],['shipments','delivered_at_basis'],['shipments','status_updated_at_basis']].map(([TABLE_NAME,COLUMN_NAME])=>({TABLE_NAME,COLUMN_NAME,COLUMN_TYPE:"enum('UTC')",IS_NULLABLE:'YES',COLUMN_DEFAULT:null}));
 const check=rows=>require('../services/shipment-schema').assertShipmentSchema({query:async()=>[rows]});
 await check([...base,...extra]);
 await assert.rejects(check(base),{code:'SHIPMENT_SCHEMA_NOT_READY'});
 for(let i=0;i<extra.length;i++){const rows=structuredClone(extra);rows[i].COLUMN_DEFAULT='UTC';await assert.rejects(check([...base,...rows]),{code:'SHIPMENT_SCHEMA_NOT_READY'});}
});
test('marked SQL UTC becomes a millisecond ISO instant without modifying the source',()=>{
 const row={shipped_at:'2026-11-10 16:46:55.769000',shipped_at_basis:'UTC'};
 assert.equal(serialize(row,['shipped_at']).shipped_at,'2026-11-10T16:46:55.769Z');
 assert.equal(row.shipped_at,'2026-11-10 16:46:55.769000');
});
test('historic order4 and mixed old/new fields retain independent provenance',()=>{
 const row={shipped_at:'2026-11-11 00:46:55.769',shipped_at_basis:null,status_updated_at:'2026-11-11 01:00:00.123',status_updated_at_basis:'UTC'};
 const result=serialize(row,['shipped_at','status_updated_at']);
 assert.equal(result.shipped_at,row.shipped_at);assert.equal(result.shipped_at_basis,null);
 assert.equal(result.status_updated_at,'2026-11-11T01:00:00.123Z');
 assert.equal(serialize({shipped_at:null},['shipped_at']).shipped_at,null);
});
test('invalid marker, impossible marked calendar and driver-inferred Date fail closed',()=>{
 for(const row of [{shipped_at:'2026-02-30 00:00:00',shipped_at_basis:'UTC'},{shipped_at:null,shipped_at_basis:'UTC'},{shipped_at:'2026-11-11 00:00:00',shipped_at_basis:'LOCAL'},{shipped_at:new Date('2026-11-11T00:00:00Z'),shipped_at_basis:'UTC'},{shipped_at:new Date()}])assert.throws(()=>serialize(row,['shipped_at']),{code:'SHIPMENT_TIME_INVALID'});
});
test('serialization is independent of process TZ across UTC, Taipei and New York',()=>{
 const script="process.stdout.write(require('./backend/services/shipment-time').serialize({shipped_at:'2026-11-10 16:46:55.769',shipped_at_basis:'UTC'},['shipped_at']).shipped_at)";
 for(const TZ of ['UTC','Asia/Taipei','America/New_York']){
  const child=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:require('node:path').resolve(__dirname,'../..'),env:{...process.env,TZ},encoding:'utf8',timeout:5000});
  assert.ifError(child.error);assert.equal(child.status,0);assert.equal(child.stdout,'2026-11-10T16:46:55.769Z');
 }
});
