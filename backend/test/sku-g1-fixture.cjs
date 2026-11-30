'use strict';
// Only invoked by the future authorized G1 runner. All unknown legacy columns are TEST_ONLY.
const fs=require('node:fs/promises'),path=require('node:path');
const R=require('../services/sku-repository');
const {sha}=require('./sku-g1-schema.cjs');
// Reuse existing pure DTO builders; never use its SQL double as the database adapter.
const {body,sku}=require('./sku-memory.cjs');
const tables=['users','orders','order_items','cart_item','order_requests','product_categories','product_category_groups','products','business_divisions','product_media_assets','product_families','product_family_media','catalog_admin_audit','sku_inventory_movements'];
async function query(pool,sql,args=[]) {const c=await pool.getConnection();try{return await c.query(sql,args);}finally{c.release();}}
async function snapshot(pool) {
  const result={};for(const table of tables){const [rows]=await query(pool,'SELECT * FROM '+table);result[table]=rows.map(row=>JSON.stringify(row)).sort();}return JSON.stringify(result);
}
async function png(){return require('sharp')({create:{width:4,height:4,channels:3,background:'#dce5d5'}}).png().toBuffer();}
async function seed(pool) {
  await query(pool,"INSERT INTO users(id,name,email,role,status,is_deleted,auth_version) VALUES(7,'G1 synthetic admin A','g1-admin-a@example.invalid','admin','active',0,1),(8,'G1 synthetic admin B','g1-admin-b@example.invalid','admin','active',0,1),(9,'G1 synthetic member','g1-member@example.invalid','member','active',0,1)");
  await query(pool,"INSERT INTO business_divisions(id,code,name,is_active,show_in_nav,version,updated_by,created_at,updated_at) VALUES(1,'G1-TEST','G1 TEST ONLY',1,0,1,7,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)),(2,'G1-OTHER','G1 other synthetic',1,0,1,7,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))");
  await query(pool,"INSERT INTO product_category_groups(id,name,slug,is_active,division_id) VALUES(1,'G1 synthetic group','g1-test-group',1,1),(2,'G1 other group','g1-other-group',1,2)");
  await query(pool,"INSERT INTO product_categories(id,name,slug,is_active,group_id,division_id) VALUES(1,'G1 synthetic category','g1-test-category',1,1,1),(2,'G1 other category','g1-other-category',1,2,2)");
}
async function caseFixture(ctx,id) {
  const bytes=await png(), assetId=[];
  const privateRoot=ctx.uploadRoot+'.sku-private';
  await fs.mkdir(path.join(privateRoot,'products'),{recursive:true});
  for(let i=0;i<3;i++) {
    const storedPath=`products/g1-${id.toLowerCase()}-${i}.png`;
    await fs.writeFile(path.join(privateRoot,storedPath),bytes,{flag:'wx'});
    const [created]=await query(ctx.fixture,"INSERT INTO product_media_assets(stored_path,mime,byte_size,sha256,status,created_by,upload_request_key,created_at,version) VALUES(?,'image/png',?,?,'staged',7,?,UTC_TIMESTAMP(3),1)",[storedPath,bytes.length,sha(bytes),`g1-${id.toLowerCase()}-asset-0000${i}`]);
    assetId.push(String(created.insertId));
  }
  let serial=0;
  const context=label=>({actor:'7',key:`g1-${id.toLowerCase()}-${label}-`+String(++serial).padStart(8,'0'),now:new Date()});
  const draft=(suffix='A',asset=assetId[0])=>({...body(),name:`G1 ${id} synthetic`,slug:`g1-${id.toLowerCase()}-${suffix.toLowerCase()}`,mainAssetId:asset,skus:[sku(`G1-${id}-${suffix}-30`),{...sku(`G1-${id}-${suffix}-200`,'200ml','200'),regularPrice:'4800.00',memberPrice:'4320.00'}]});
  const create=(suffix='A',asset=assetId[0])=>ctx.catalog.transaction(c=>R.create(c,draft(suffix,asset),context('create-'+suffix.toLowerCase())));
  return {id,bytes,assetId,context,draft,create,privateRoot,sku};
}
async function mapSyntheticLegacy(ctx,f) {
  // Case S04 only: approved synthetic fixture mapping, never a production mapper.
  await query(ctx.fixture,"INSERT INTO product_families(division_id,category_id,name,description,slug,main_asset_id,product_kind,status,version,created_by,updated_by,created_at,updated_at) VALUES(1,1,'G1 mapped synthetic','TEST_ONLY',?,?,'fixed_physical','draft',1,7,7,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",['g1-s04-mapped',f.assetId[0]]);
  const [[last]]=await query(ctx.fixture,'SELECT CAST(id AS CHAR) AS id FROM product_families WHERE slug=?',['g1-s04-mapped']);
  const legacy=[];
  for(const [index,s] of f.draft().skus.entries()) {
    const [p]=await query(ctx.fixture,"INSERT INTO products(name,price,image,category,stock,status) VALUES('G1 old synthetic',?,'products/g1-s04-0.png','original synthetic text',?,'active')",[Number(s.regularPrice),index?3:8]);
    const id=String(p.insertId); const {key,options}=require('../services/sku-validation').spec(s.options);
    legacy.push({id,price:Number(s.regularPrice),stock:index?3:8});
    await query(ctx.fixture,"UPDATE products SET family_id=?,category_id=1,product_code=?,variant_group=?,variant_label=?,options_json=?,spec_key=?,sku_version=1,sku_updated_at=UTC_TIMESTAMP(3) WHERE id=?",[last.id,s.code,'FAM-'+last.id,s.label,JSON.stringify(options),key,id]);
  }
  return {familyId:last.id,legacy};
}
async function httpHarness(ctx,options={}) {
  // Prevent middleware's default import from ever opening the real application's DB.
  const dbId=require.resolve('../db');
  if(require.cache[dbId]&&!require.cache[dbId].exports.g1Sealed)throw Error('Application DB singleton already imported; refuse G1 harness');
  require.cache[dbId]={id:dbId,filename:dbId,loaded:true,exports:{g1Sealed:true,query(){throw Error('G1 default application DB forbidden');}}};
  process.env.UPLOAD_ROOT=ctx.uploadRoot; // task-owned process setting only, no .env is read or written
  const express=require('express'),jwt=require('jsonwebtoken'),cookies=require('cookie-parser');
  const {createVerifyToken}=require('../middleware/verifyToken');
  const verifyAdmin=require('../middleware/verifyAdmin'),csrf=require('../middleware/csrf');
  const files=require('../services/uploads');
  if(files.root!==ctx.uploadRoot)throw Error('Uploader was initialized outside this G1 Run');
  const app=express(), secret=require('node:crypto').randomBytes(32).toString('hex'),csrfValue='a'.repeat(64);
  const pool=options.pool||ctx.catalog;
  const database={query(sql,args,cb){query(ctx.fixture,sql,args).then(([rows])=>cb(null,rows),cb);}};
  app.use(express.json(),cookies(),csrf);
  app.use('/api/v2/admin/catalog',require('../routes/sku-catalog').createSkuAdminRouter({pool,verifyToken:createVerifyToken({database,enabled:()=>true,secret:()=>secret}),verifyAdmin,executionApproved:options.approved!==false,canAdjustStock:u=>u.id===7,env:{SKU_CATALOG_READ_ENABLED:'true',SKU_ADMIN_WRITE_ENABLED:'true',SKU_INVENTORY_ADJUST_ENABLED:'true'}}));
  const server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  const origin='http://127.0.0.1:'+server.address().port;
  return {
    async request(method,url,payload,opts={}) {
      const token=opts.id===null?'':jwt.sign({id:opts.id??7,role:opts.claimRole||'admin',auth_version:1},secret);
      const headers={Cookie:(token?'token='+token+'; ':'')+'csrf='+csrfValue,'Idempotency-Key':opts.key||'g1-http-request-00000001',...(opts.csrf===false?{}:{'X-CSRF-Token':csrfValue})};
      if(!(payload instanceof FormData))headers['Content-Type']='application/json';
      const response=await fetch(origin+'/api/v2/admin/catalog'+url,{method,headers,signal:AbortSignal.timeout(15000),body:payload===undefined?undefined:payload instanceof FormData?payload:JSON.stringify(payload)});
      return {status:response.status,body:await response.json()};
    },
    async close(){await new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});}
  };
}
module.exports={query,snapshot,png,seed,caseFixture,mapSyntheticLegacy,httpHarness,tables};
