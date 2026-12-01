'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const express=require('express'),sharp=require('sharp');
let root,server,origin,state,snapshot,mode='normal',commits=0;
const body=(extra={})=>({name:'Synthetic reward',description:'test',stock:3,expectedStock:3,stockReason:'',fulfillmentType:'physical',pointsCost:20,status:'draft',perOrderLimit:2,shippingMode:'free',shippingFee:null,freeShippingMinPoints:null,startsAt:null,endsAt:null,...extra});
test.before(async()=>{
 root=await fs.mkdtemp(path.join(os.tmpdir(),'mall-image-test-'));process.env.UPLOAD_ROOT=root;
 const {createPointsRouters}=require('../routes/points');
 const pool={getConnection:async()=>{let committed=false;return {
  beginTransaction:async()=>{snapshot=structuredClone(state);},
  commit:async()=>{commits++;committed=true;if(mode==='unknown')throw Error('synthetic lost acknowledgement');},
  rollback:async()=>{if(!committed)state=snapshot;},release(){},
  query:async(sql,a=[])=>{
   if(sql.startsWith('SET TRANSACTION'))return [{}];
   if(sql.startsWith('SELECT * FROM products'))return [state.products.filter(p=>p.id===a[0])];
   if(sql.startsWith('INSERT INTO products')){state.products.push({id:3,name:a[0],stock:a[3],catalog_visibility:'points_only'});return [{insertId:3}];}
   if(sql.startsWith('UPDATE products SET name=')){Object.assign(state.products.find(p=>p.id===a[4]),{name:a[0],stock:a[2]});return [{affectedRows:1}];}
   if(sql.startsWith('UPDATE products SET image=')){state.products.find(p=>p.id===a[1]).image=a[0];return [{affectedRows:1}];}
   if(sql.startsWith('INSERT INTO points_redemption_items')){if(mode==='sql-error')throw Object.assign(Error('synthetic SQL failure'),{code:'TEST_WRITE_FAILURE'});state.items.push(a);return [{}];}
   if(sql.startsWith('INSERT INTO points_admin_audit')){state.audit.push(a);return [{}];}
   throw Error('Unexpected mock SQL: '+sql);
  }
 };}};
 const app=express();app.use(express.json());
 const auth=(req,res,next)=>{if(req.get('X-Test-Role')!=='admin')return res.sendStatus(403);req.user={id:9,role:'admin'};next();};
 app.use('/api/admin/points',createPointsRouters({pool,verifyToken:auth,verifyAdmin:auth,env:{POINTS_ENABLED:'true'}}).admin);
 app.use('/closed',createPointsRouters({pool,verifyToken:auth,verifyAdmin:auth,env:{}}).admin);
 await new Promise(r=>{server=app.listen(0,'127.0.0.1',r);});origin='http://127.0.0.1:'+server.address().port;
});
test.beforeEach(()=>{mode='normal';commits=0;state={products:[{id:1,catalog_visibility:'public',stock:10},{id:2,catalog_visibility:'points_only',name:'old',stock:3,image:'products/old.png'}],items:[],audit:[]};});
test.after(async()=>{
 await new Promise(r=>server.close(r));
 assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('mall-image-test-'));
 await fs.rm(root,{recursive:true,force:true});
});
async function files(){try{return (await fs.readdir(path.join(root,'products'))).sort();}catch(e){if(e.code==='ENOENT')return [];throw e;}}
async function request({data=body(),bytes,type='image/png',role='admin',url='/api/admin/points/catalog/2',method='PUT'}={}){
 const form=new FormData();form.append('data',typeof data==='string'?data:JSON.stringify(data));
 form.append('image',new Blob([bytes || await sharp({create:{width:2,height:2,channels:4,background:'#31533c'}}).png().toBuffer()],{type}),'test.png');
 return fetch(origin+url,{method,headers:{'X-Test-Role':role},body:form});
}
test('new catalog SKU and image are committed together without copying general stock',async()=>{
 const r=await request({url:'/api/admin/points/catalog',method:'POST',data:body({stock:0,expectedStock:undefined})});
 assert.equal(r.status,200);const result=await r.json();assert.equal(result.item.productId,'3');assert.match(result.item.image,/^products\//);
 assert.equal(state.products[2].stock,0);assert.equal(state.products[2].image,result.item.image);assert.equal(state.products[0].stock,10);assert.equal(state.audit.length,1);
});
test('catalog multipart saves validated image and audit in the same product/config transaction',async()=>{
 const r=await request();assert.equal(r.status,200);const result=await r.json();
 assert.match(result.item.image,/^products\/[a-f0-9-]+\.png$/);assert.equal(state.products[1].image,result.item.image);
 assert.equal(state.products[1].stock,3);assert.equal(state.products[0].stock,10);assert.equal(state.audit.length,1);assert.equal(commits,1);
 assert.equal((await sharp(path.join(root,result.item.image)).metadata()).width,2);
});
test('known SQL rollback removes new asset and leaves previous image/stock unchanged',async()=>{
 const before=await files();mode='sql-error';const r=await request();assert.equal(r.status,503);assert.equal((await r.json()).code,'POINTS_UNAVAILABLE');await new Promise(r=>setTimeout(r,60));
 assert.deepEqual(await files(),before);assert.equal(state.products[1].image,'products/old.png');assert.equal(state.products[1].stock,3);assert.equal(state.audit.length,0);
});
test('stale stock rejects image/config update and cleans the new file',async()=>{
 const before=await files();const r=await request({data:body({expectedStock:2})});assert.equal(r.status,409);await r.text();await new Promise(r=>setTimeout(r,60));
 assert.deepEqual(await files(),before);assert.equal(state.products[1].image,'products/old.png');assert.equal(commits,0);
});
test('unknown commit retains possible committed image and never retries the transaction',async()=>{
 mode='unknown';const r=await request();assert.equal(r.status,503);assert.equal((await r.json()).code,'POINTS_COMMIT_UNKNOWN');await new Promise(r=>setTimeout(r,60));
 assert.equal(commits,1);assert.notEqual(state.products[1].image,'products/old.png');assert.ok((await files()).includes(path.basename(state.products[1].image)));
});
test('malformed image and SVG are rejected before any SQL commit',async()=>{
 const before=await files();assert.equal((await request({bytes:Buffer.from('not a png')})).status,400);
 assert.equal((await request({type:'image/svg+xml',bytes:Buffer.from('<svg/>')})).status,400);
 assert.deepEqual(await files(),before);assert.equal(commits,0);
});
test('auth and closed feature gate run before the uploader',async()=>{
 const before=await files();assert.equal((await request({role:'user'})).status,403);assert.equal((await request({url:'/closed/catalog/2'})).status,503);
 assert.deepEqual(await files(),before);assert.equal(commits,0);
});
test('JSON-only clients retain existing image and cannot inject an image path',async()=>{
 let r=await fetch(origin+'/api/admin/points/catalog/2',{method:'PUT',headers:{'X-Test-Role':'admin','Content-Type':'application/json'},body:JSON.stringify(body())});assert.equal(r.status,200);assert.equal(state.products[1].image,'products/old.png');
 r=await fetch(origin+'/api/admin/points/catalog/2',{method:'PUT',headers:{'X-Test-Role':'admin','Content-Type':'application/json'},body:JSON.stringify(body({image:'products/forged.png'}))});assert.equal(r.status,400);
});
test('malformed multipart config is rejected with uploaded asset cleanup',async()=>{
 const before=await files();const r=await request({data:'{invalid'});assert.equal(r.status,400);await r.text();await new Promise(r=>setTimeout(r,60));assert.deepEqual(await files(),before);assert.equal(commits,0);
});
