'use strict';
// Fixed G1 registry; no tests run on import, no mock database is used by these cases.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const R=require('../services/sku-repository'),V=require('../services/sku-validation'),S=require('../services/sku-schema-contract'),G=require('../services/sku-legacy-guard');
const F=require('./sku-g1-fixture.cjs'), {barrier,lockWait}=require('./sku-g1-mysql.cjs');
const packModule=require('./sku-g1-schema.cjs');
async function rejected(ctx,work,expected) {
  const before=await F.snapshot(ctx.fixture);
  await assert.rejects(work, error=>{
    for(const [key,value] of Object.entries(expected))assert.equal(error[key],value,'expected '+key);
    ctx.emit({kind:'expected_rejection',expected,actual:{code:error.code,errno:error.errno,sqlState:error.sqlState,outcome:error.outcome}});
    return true;
  });
  const after=await F.snapshot(ctx.fixture);
  assert.equal(after,before,'all G1 rows rollback (AUTO_INCREMENT gaps excluded)');
  ctx.emit({kind:'rollback_rows_equal',beforeSha256:packModule.sha(before),afterSha256:packModule.sha(after)});
}
async function read(ctx,id){return ctx.catalog.transaction(c=>R.get(c,id));}
async function concurrent(ctx,{a,b,hold,contend}) {
  const held=barrier(),release=barrier(),attempted=barrier();let aId,bId,once=false;
  const ap=ctx.catalog.transaction(a,{afterQuery:async event=>{if(!once&&hold(event.sql,event.args)){once=true;aId=event.connectionId;held.open();await release.wait();}}});
  // Attach rejection handlers immediately so a timeout never leaves an unhandled transaction.
  ap.catch(()=>{});let bp;
  try {
    await held.wait();
    bp=ctx.catalog.transaction(b,{beforeQuery:async event=>{if(contend(event.sql,event.args)){bId=event.connectionId;attempted.open();}}});bp.catch(()=>{});
    await attempted.wait();assert.notEqual(aId,bId,'two physical MySQL CONNECTION_ID values');
    const observer=await ctx.observer.getConnection();
    try{await lockWait(observer,bId,aId);}finally{observer.release();}
    ctx.emit({kind:'barrier_lock_wait_proven',blocker:aId,requester:bId});release.open();
    return await Promise.allSettled([ap,bp]);
  } finally {
    release.open();held.cancel();attempted.cancel();await Promise.allSettled(bp?[ap,bp]:[ap]);
  }
}
const cases={
  async S02(ctx,f) {
    const pack=packModule.loadPack(),target=pack.statements.find(s=>/ADD COLUMN product_code/.test(s.sql));
    const log=JSON.parse(await fs.readFile(path.join(ctx.runRoot,'evidence/g1-schema-complete.json'),'utf8'));
    const pos=pack.statements.indexOf(target);
    assert.equal(log.checkpoints[pos-1].expectedFingerprintSha256,pack.statements[pos-1].expectedFingerprintSha256);
    assert.equal(log.checkpoints[pos].expectedFingerprintSha256,target.expectedFingerprintSha256);
    assert.ok(!pack.statements[pos-1].expectedFingerprint.products.columns.product_code);
    assert.ok(target.expectedFingerprint.products.columns.product_code);
    await ctx.catalog.transaction(S.assertSchema);
    const [rows]=await F.query(ctx.fixture,"SELECT COLUMN_NAME,COLUMN_TYPE,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='products' AND COLUMN_NAME='product_code'");
    assert.equal(rows.length,1);assert.equal(rows[0].COLLATION_NAME,'ascii_general_ci');
    assert.equal(packModule.loadPack().sqlFileSha256,pack.sqlFileSha256); // already-present branch never repeats ADD
  },
  async S04(ctx,f) {
    const mapped=await F.mapSyntheticLegacy(ctx,f),got=await read(ctx,mapped.familyId);
    assert.deepEqual(got.skus.map(s=>s.skuId),mapped.legacy.map(s=>s.id));
    assert.deepEqual(got.skus.map(s=>s.stock),[8,3]);
    assert.deepEqual(got.skus.map(s=>s.regularPrice),['1200.00','4800.00']);
    const [rows]=await F.query(ctx.fixture,'SELECT category FROM products WHERE family_id=?',[mapped.familyId]);
    assert.ok(rows.every(r=>r.category==='original synthetic text'),'mapping did not overwrite original category');
  },
  async S05(ctx,f) {
    const got=await f.create(),sku=got.skus[0].skuId;
    await rejected(ctx,()=>ctx.fixture.transaction(c=>c.query('UPDATE product_families SET category_id=2 WHERE id=?',[got.familyId])),{errno:1452,sqlState:'23000',outcome:'rolled_back'});
    await rejected(ctx,()=>ctx.fixture.transaction(c=>c.query("UPDATE product_families SET status='active',category_id=NULL WHERE id=?",[got.familyId])),{errno:3819,sqlState:'HY000',outcome:'rolled_back'});
    await rejected(ctx,()=>ctx.fixture.transaction(c=>c.query('UPDATE products SET product_code=NULL WHERE id=?',[sku])),{errno:3819,sqlState:'HY000',outcome:'rolled_back'});
    await rejected(ctx,()=>ctx.fixture.transaction(c=>c.query('UPDATE products SET product_code=? WHERE id=?',[got.skus[0].code,got.skus[1].skuId])),{errno:1062,sqlState:'23000',outcome:'rolled_back'});
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.create(c,{...f.draft('NULL'),categoryId:null},f.context('null-category'))),{code:'SKU_ID_INVALID',outcome:'rolled_back'});
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.create(c,{...f.draft('WRONG'),divisionId:'2'},f.context('wrong-division'))),{code:'SKU_CATEGORY_CHANGED',outcome:'rolled_back'});
  },
  async S06(ctx,f) {
    const got=await f.create(),sku=got.skus[0].skuId;
    await F.query(ctx.fixture,'INSERT INTO cart_item(user_id,product_id,quantity) VALUES(7,?,1),(7,?,-1)',[sku,sku]);
    const before=await F.snapshot(ctx.fixture);
    const [rows]=await F.query(ctx.fixture,'SELECT product_id,COUNT(*) AS n,MIN(quantity) AS minQuantity FROM cart_item WHERE user_id=7 AND product_id=? GROUP BY product_id HAVING COUNT(*)>1 OR MIN(quantity)<=0',[sku]);
    assert.equal(rows.length,1);assert.equal(Number(rows[0].n),2);assert.equal(Number(rows[0].minQuantity),-1);
    const [unique]=await F.query(ctx.fixture,"SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cart_item' AND NON_UNIQUE=0 AND INDEX_NAME<>'PRIMARY'");
    assert.equal(unique.length,0);assert.equal(await F.snapshot(ctx.fixture),before,'reviewing duplicate/invalid legacy cart does not delete or merge');
  },
  async S07(ctx,f) {
    const first=await f.create(),second=await f.create('B',f.assetId[1]);
    assert.ok(BigInt(first.familyId)>9007199254740992n);assert.equal(BigInt(second.familyId)-BigInt(first.familyId),1n);
    const listed=await ctx.catalog.transaction(c=>R.list(c,{limit:'1',page:'1'}));assert.equal(listed.items[0].familyId,second.familyId);
    assert.throws(()=>V.id('2147483648','sku'),{code:'SKU_ID_INVALID'});assert.throws(()=>V.id(Number(first.familyId)),{code:'SKU_ID_INVALID'});
    assert.ok(BigInt(first.mainAssetId)>9007199254740992n);assert.equal(first.mainAssetId,f.assetId[0]);
    const high='9007199254740993';
    await F.query(ctx.fixture,'UPDATE product_families SET version=? WHERE id=?',[high,first.familyId]);
    await F.query(ctx.fixture,'UPDATE products SET sku_version=?,stock_version=? WHERE family_id=?',[high,high,first.familyId]);
    await F.query(ctx.fixture,'UPDATE product_media_assets SET version=? WHERE id=?',[high,first.mainAssetId]);
    const precise=await read(ctx,first.familyId);assert.equal(precise.version,high);assert.ok(precise.skus.every(s=>s.skuVersion===high&&s.stockVersion===high));
    const updated=await ctx.catalog.transaction(c=>R.patchFamily(c,first.familyId,{name:'G1 precise BIGINT versions',expectedVersion:high},f.context('big-version')));
    assert.equal(updated.version,'9007199254740994');assert.ok(updated.skus.every(s=>s.skuVersion==='9007199254740994'&&s.stockVersion===high));
    const [[asset]]=await F.query(ctx.fixture,'SELECT CAST(id AS CHAR) AS id,CAST(version AS CHAR) AS version FROM product_media_assets WHERE id=?',[first.mainAssetId]);
    assert.equal(asset.id,first.mainAssetId);assert.ok(BigInt(asset.version)>=BigInt(high));
    await rejected(ctx,()=>ctx.fixture.transaction(c=>c.query('UPDATE products SET id=2147483648 WHERE id=?',[first.skus[0].skuId])),{errno:1264,sqlState:'22003',outcome:'rolled_back'});
    assert.equal((await read(ctx,first.familyId)).familyId,first.familyId);
  },
  async S10(ctx,f) {
    const got=await f.create(),id=got.skus[0].skuId;let forbiddenUpdate=false;
    const outcome=await concurrent(ctx,{
      a:c=>R.patchFamily(c,got.familyId,{name:'G1 concurrent projection',expectedVersion:'1'},f.context('new-writer')),
      b:async c=>{await G.mappedId(c,id);forbiddenUpdate=true;await c.query('UPDATE products SET name=? WHERE id=?',['forbidden',id]);},
      hold:sql=>sql.startsWith('UPDATE products SET name='),contend:sql=>sql.startsWith('SELECT family_id,sku_version')
    });
    assert.equal(outcome[0].status,'fulfilled');assert.equal(outcome[1].reason.code,'SKU_LEGACY_WRITER_BLOCKED');assert.equal(outcome[1].reason.outcome,'rolled_back');assert.equal(forbiddenUpdate,false);
    const latest=await read(ctx,got.familyId);assert.equal(latest.name,'G1 concurrent projection');assert.equal(latest.version,'2');assert.ok(latest.skus.every(s=>s.stock===0&&s.stockVersion==='0'&&s.skuVersion==='2'));
    const [rows]=await F.query(ctx.fixture,'SELECT name FROM products WHERE family_id=?',[got.familyId]);assert.ok(rows.every(r=>r.name===latest.name));
  },
  async M01(ctx,f) {
    const got=await f.create();assert.equal(got.skus.length,2);assert.equal(got.status,'draft');assert.ok(got.skus.every(s=>s.status==='inactive'&&s.stock===0&&s.stockVersion==='0'));
    const [[counts]]=await F.query(ctx.fixture,'SELECT COUNT(*) AS n FROM catalog_admin_audit WHERE family_id=?',[got.familyId]);assert.equal(Number(counts.n),1);
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.create(c,{...f.draft('BAD'),skus:[{...f.sku('G1-INITIAL'),initialStock:4}]},f.context('initial-stock'))),{code:'SKU_INITIAL_STOCK_NOT_OPEN',outcome:'rolled_back'});
    const [[movements]]=await F.query(ctx.fixture,'SELECT COUNT(*) AS n FROM sku_inventory_movements WHERE product_id IN (?,?)',got.skus.map(s=>s.skuId));assert.equal(Number(movements.n),0);
  },
  async M02(ctx,f) {
    let aProducts=0,bProducts=0;const common='G1-M02-RACE';
    const a={...f.draft('A'),skus:[f.sku('G1-M02-A-ONE'),f.sku(common,'200ml','200')]};
    const b={...f.draft('B',f.assetId[1]),skus:[f.sku('G1-M02-B-ONE'),f.sku(common,'200ml','200')]};
    const bContext=f.context('second-rollback');
    const outcomes=await concurrent(ctx,{a:c=>R.create(c,a,f.context('winner')),b:c=>R.create(c,b,bContext),hold:sql=>sql.startsWith('INSERT INTO products')&&++aProducts===2,contend:sql=>sql.startsWith('INSERT INTO products')&&++bProducts===2});
    assert.equal(outcomes[0].status,'fulfilled');assert.equal(outcomes[1].reason.errno,1062);assert.equal(outcomes[1].reason.sqlState,'23000');assert.equal(outcomes[1].reason.outcome,'rolled_back');
    const [[remnant]]=await F.query(ctx.fixture,"SELECT (SELECT COUNT(*) FROM product_families WHERE slug=?)+(SELECT COUNT(*) FROM products WHERE product_code=?)+(SELECT COUNT(*) FROM order_requests WHERE request_key=?) AS n",[b.slug,'G1-M02-B-ONE',bContext.key]);assert.equal(Number(remnant.n),0);
    const [[asset]]=await F.query(ctx.fixture,'SELECT status FROM product_media_assets WHERE id=?',[f.assetId[1]]);assert.equal(asset.status,'staged');
    const bad=f.draft('C');bad.skus[1]={...bad.skus[0],code:bad.skus[0].code.toLowerCase()};
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.create(c,bad,f.context('normalized-duplicate'))),{code:'SKU_DUPLICATE_SPEC',outcome:'rolled_back'});
  },
  async M03(ctx,f) {
    const got=await f.create();
    const result=await concurrent(ctx,{a:c=>R.patchFamily(c,got.familyId,{name:'G1 winning edit',expectedVersion:'1'},f.context('edit-a')),b:c=>R.patchFamily(c,got.familyId,{name:'G1 stale edit',expectedVersion:'1'},{...f.context('edit-b'),actor:'8'}),hold:sql=>sql.includes('FROM product_families WHERE id=? FOR UPDATE'),contend:sql=>sql.includes('FROM product_families WHERE id=? FOR UPDATE')});
    assert.equal(result[0].status,'fulfilled');assert.equal(result[1].reason.code,'SKU_VERSION_CONFLICT');assert.equal(result[1].reason.outcome,'rolled_back');assert.equal((await read(ctx,got.familyId)).name,'G1 winning edit');
  },
  async M05(ctx,f) {
    const got=await f.create(),sku=got.skus[0].skuId,context=f.context('same-stock-key'),input={delta:4,reason:'G1 synthetic adjustment',expectedStockVersion:'0'};
    const results=await concurrent(ctx,{a:c=>R.stock(c,sku,input,context),b:c=>R.stock(c,sku,input,context),hold:sql=>sql.startsWith('INSERT INTO order_requests'),contend:sql=>sql.startsWith('INSERT INTO order_requests')});
    assert.ok(results.every(r=>r.status==='fulfilled'));assert.equal(results[1].value.replayed,true);
    const latest=await read(ctx,got.familyId);assert.equal(latest.skus[0].stock,4);assert.equal(latest.skus[0].stockVersion,'1');assert.equal(latest.version,'1');
    const [[count]]=await F.query(ctx.fixture,'SELECT COUNT(*) AS n FROM sku_inventory_movements WHERE product_id=?',[sku]);assert.equal(Number(count.n),1);
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.stock(c,sku,{...input,delta:5},context)),{code:'SKU_IDEMPOTENCY_CONFLICT',outcome:'rolled_back'});
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.stock(c,sku,input,f.context('stale-stock'))),{code:'SKU_VERSION_CONFLICT',outcome:'rolled_back'});
  },
  async M06(ctx,f) {
    const a=await f.create(),b=await f.create('B',f.assetId[1]);
    const input={expectedFamilyVersion:'1',sku:f.sku('G1-M06-CROSS-FAMILY','50ml','50')};
    const outcomes=await concurrent(ctx,{a:c=>R.addSku(c,a.familyId,input,f.context('add-a')),b:c=>R.addSku(c,b.familyId,input,f.context('add-b')),hold:sql=>sql.startsWith('INSERT INTO products'),contend:sql=>sql.startsWith('INSERT INTO products')});
    assert.equal(outcomes[0].status,'fulfilled');assert.equal(outcomes[1].reason.errno,1062);assert.equal(outcomes[1].reason.sqlState,'23000');assert.equal(outcomes[1].reason.outcome,'rolled_back');
    assert.equal((await read(ctx,b.familyId)).skus.length,2);assert.equal((await read(ctx,b.familyId)).version,'1');
    const patch={...f.sku('G1-M06-BORROW'),expectedFamilyVersion:'2',expectedSkuVersion:'1'};delete patch.initialStock;
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.patchSku(c,a.familyId,b.skus[0].skuId,patch,f.context('borrowed'))),{code:'SKU_NOT_FOUND',outcome:'rolled_back'});
    await rejected(ctx,()=>ctx.catalog.transaction(c=>R.patchFamily(c,a.familyId,{expectedVersion:'2',divisionId:'2'},f.context('move-division'))),{code:'SKU_INPUT_INVALID',outcome:'rolled_back'});
  },
  async M07(ctx,f) {
    const h=await F.httpHarness(ctx);try{
      const before=await F.snapshot(ctx.fixture);
      assert.equal((await h.request('POST','/families',f.draft(),{id:null})).status,401);
      assert.equal((await h.request('POST','/families',f.draft(),{id:9,claimRole:'admin'})).status,403);
      assert.equal((await h.request('POST','/families',f.draft(),{csrf:false})).status,403);
      assert.equal((await h.request('POST','/skus/1/stock-adjustments',{delta:1,reason:'G1',expectedStockVersion:'0'},{id:8})).body.code,'SKU_STOCK_PERMISSION_REQUIRED');
      assert.equal(await F.snapshot(ctx.fixture),before);
    }finally{await h.close();}
    const sealed=await F.httpHarness(ctx,{approved:false});try{const r=await sealed.request('POST','/families',f.draft());assert.equal(r.status,503);assert.equal(r.body.code,'SKU_EXECUTION_NOT_APPROVED');}finally{await sealed.close();}
  },
  async M08(ctx,f) {
    const h=await F.httpHarness(ctx);
    const upload=(buffer,mime,name)=>{const data=new FormData();data.append('image',new Blob([buffer],{type:mime}),name);return data;};
    try {
      const before=await F.snapshot(ctx.fixture);
      for(const [bytes,mime,name,status] of [[Buffer.from('<svg/>'),'image/svg+xml','bad.svg',400],[Buffer.from('fake'),'image/png','forged.png',400],[Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from('bad')]),'image/png','broken.png',400],[Buffer.alloc(5*1024*1024+1),'image/png','big.png',413]])assert.equal((await h.request('POST','/assets',upload(bytes,mime,name))).status,status);
      assert.equal(await F.snapshot(ctx.fixture),before);
      await rejected(ctx,()=>ctx.catalog.transaction(c=>require('../services/sku-assets').stage(c,{storedPath:'../../outside.png',mime:'image/png',bytes:10,sha256:'a'.repeat(64)},f.context('path-traversal'))),{code:'SKU_IMAGE_INVALID',outcome:'rolled_back'});
      await F.query(ctx.fixture,'UPDATE product_media_assets SET created_by=8 WHERE id=?',[f.assetId[2]]);
      await rejected(ctx,()=>ctx.catalog.transaction(c=>R.create(c,f.draft('FOREIGN',f.assetId[2]),f.context('foreign-stage'))),{code:'SKU_ASSET_FORBIDDEN',outcome:'rolled_back'});
      const good=await h.request('POST','/assets',upload(f.bytes,'image/png','../../ignored-original-name.png'),{key:'g1-m08-real-upload-000001'});assert.equal(good.status,200);assert.match(good.body.storedPath,/^products\/[a-f0-9-]+\.png$/);
    }finally{await h.close();}
  },
  async M09(ctx,f) {
    const first=await f.create(),second=await f.create('B',f.assetId[0]);
    const patch={...f.sku('G1-M09-REPLACED'),imageAssetId:f.assetId[1],expectedFamilyVersion:'1',expectedSkuVersion:'1'};delete patch.initialStock;
    await ctx.catalog.transaction(c=>R.patchSku(c,first.familyId,first.skus[0].skuId,patch,f.context('replace-one')));
    const a=await read(ctx,first.familyId),b=await read(ctx,second.familyId);
    assert.equal(a.skus[0].imageAssetId,f.assetId[1]);assert.equal(a.skus[1].imageAssetId,null);assert.equal(b.mainAssetId,f.assetId[0]);
    const [rows]=await F.query(ctx.fixture,'SELECT image FROM products WHERE family_id=?',[second.familyId]);assert.ok(rows.every(r=>r.image==='products/g1-m09-0.png'));
    await fs.access(path.join(f.privateRoot,'products/g1-m09-0.png'));
    const changed=await ctx.catalog.transaction(c=>R.patchFamily(c,second.familyId,{name:'G1 other admin shared reference',expectedVersion:'1'},{...f.context('other-admin'),actor:'8'}));assert.equal(changed.mainAssetId,f.assetId[0]);await fs.access(path.join(f.privateRoot,'products/g1-m09-0.png'));
  },
  async M10(ctx,f) {
    const committed=barrier(),release=barrier();let used=false;
    const pool={async getConnection(){const c=await ctx.catalog.getConnection();if(!used){used=true;const commit=c.commit.bind(c);c.commit=async()=>{await commit();committed.open();await release.wait();throw Object.assign(Error('G1 injected ACK loss after real commit'),{code:'G1_ACK_LOST'});};}return c;}};
    const h=await F.httpHarness(ctx,{pool}),data=()=>{const form=new FormData();form.append('image',new Blob([f.bytes],{type:'image/png'}),'synthetic.png');return form;};
    const key='g1-m10-unknown-upload-000001';let pending;
    try {
      pending=h.request('POST','/assets',data(),{key});pending.catch(()=>{});await committed.wait();
      const [[asset]]=await F.query(ctx.fixture,'SELECT stored_path FROM product_media_assets WHERE created_by=7 AND upload_request_key=?',[key]);assert.ok(asset);
      const file=path.join(f.privateRoot,asset.stored_path);await fs.access(file);
      const beforeNames=(await fs.readdir(path.join(f.privateRoot,'products'))).sort();
      // Real uploader's proven-uncommitted response cleanup runs concurrently with ACK loss.
      assert.equal((await h.request('POST','/assets',data(),{key:'bad'})).status,400);
      const deadline=Date.now()+3000;while(Date.now()<deadline){const names=(await fs.readdir(path.join(f.privateRoot,'products'))).sort();if(JSON.stringify(names)===JSON.stringify(beforeNames))break;await new Promise(r=>setTimeout(r,20));}
      assert.deepEqual((await fs.readdir(path.join(f.privateRoot,'products'))).sort(),beforeNames);await fs.access(file);
      release.open();const unknown=await pending;assert.equal(unknown.status,503);assert.equal(unknown.body.code,'SKU_COMMIT_UNKNOWN');assert.equal(unknown.body.retryAllowed,false);
      const result=await h.request('GET','/requests/'+key);assert.equal(result.body.status,'committed');assert.equal(result.body.result.status,'staged');await fs.access(file);
    }finally{release.open();committed.cancel();await pending?.catch(()=>{});await h.close();}
  },
};
const blocked={M11:'BLOCKED: repository/router exposes SKU reorder, but no complete family-media image-order writer; DB unique alone cannot prove missing/cross-family image manifest rejection. Production implementation is outside this test-only authorization.'};
const contracts={
  S02:{checkpoint:'CP03 before/after + CP04',negative:[],rollback:'no duplicate ADD'},S04:{negative:[],rollback:'synthetic mapping preserves original IDs/prices/stocks'},S05:{negative:['1452/23000','3819/HY000','1062/23000','SKU_ID_INVALID','SKU_CATEGORY_CHANGED'],rollback:'all row snapshots equal'},S06:{negative:[],rollback:'report duplicates without cleanup'},S07:{negative:['1264/22003','SKU_ID_INVALID'],rollback:'INT overflow unchanged; family/asset/version >2^53 remain strings'},S10:{concurrent:true,negative:['SKU_LEGACY_WRITER_BLOCKED'],rollback:'old writer cannot overwrite new projection'},M01:{negative:['SKU_INITIAL_STOCK_NOT_OPEN'],rollback:'no opening movement/partial create'},M02:{concurrent:true,negative:['1062/23000','SKU_DUPLICATE_SPEC'],rollback:'second SKU failure removes losing family/first SKU/request/asset attachment'},M03:{concurrent:true,negative:['SKU_VERSION_CONFLICT'],rollback:'one version winner'},M05:{concurrent:true,negative:['SKU_IDEMPOTENCY_CONFLICT','SKU_VERSION_CONFLICT'],rollback:'one stock movement and replay'},M06:{concurrent:true,negative:['1062/23000','SKU_NOT_FOUND','SKU_INPUT_INVALID'],rollback:'global code race loser unchanged'},M07:{negative:['HTTP401','HTTP403','SKU_STOCK_PERMISSION_REQUIRED','SKU_EXECUTION_NOT_APPROVED'],rollback:'no writes'},M08:{negative:['HTTP400','HTTP413','SKU_IMAGE_INVALID','SKU_ASSET_FORBIDDEN'],rollback:'no asset rows for rejected images'},M09:{negative:[],rollback:'other shared references/files remain'},M10:{negative:['SKU_COMMIT_UNKNOWN'],rollback:'real committed asset retained, original-key lookup authoritative'},M11:{negative:['1062/23000 (DB-only partial plan)'],rollback:'BLOCKED incomplete media writer'}
};
for(const id of packModule.ids)assert.ok(cases[id]||blocked[id],'Every fixed G1 ID has a runnable body or explicit blocker');
module.exports={cases,blocked,contracts,rejected,concurrent};
