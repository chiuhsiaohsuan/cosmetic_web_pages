'use strict';
// Explicit test-only fixture; no execution on import, no cleanup or retries.
const path=require('node:path'),crypto=require('node:crypto'),fs=require('node:fs/promises');
const {ROOT,need}=require('./server.cjs');
async function seed(pool,cfg,{approved=false,adminPassword,memberPassword}={},io=fs){
 need(approved===true&&pool?.profile==='points-mall-local-v1','MALL_FIXTURE_NOT_APPROVED');
 need(/^WEB-[a-f0-9]{16}$/.test(cfg?.tag)&&cfg.uploads===path.join(__dirname,'uploads',cfg.tag),'MALL_FIXTURE_CONFIG');
 for(const value of [adminPassword,memberPassword])need(typeof value==='string'&&Array.from(value).length>=12&&Buffer.byteLength(value)<=72,'MALL_FIXTURE_PASSWORD');
 const bcrypt=require('../../backend/node_modules/bcrypt');
 const hashes=await Promise.all([bcrypt.hash(adminPassword,10),bcrypt.hash(memberPassword,10)]);
 const bytes=await io.readFile(path.join(ROOT,'public','2026海報(1).png'));
 need(bytes.length>0&&bytes.length<=5*1024*1024,'LOCAL_FIXTURE_IMAGE_SIZE');
 const file=cfg.tag+'-mall.png',assetPath='products/'+file;
 for(const root of [cfg.uploads,cfg.uploads+'.sku-private']){
  await io.mkdir(path.join(root,'products'),{recursive:true});await io.writeFile(path.join(root,assetPath),bytes,{flag:'wx'});
 }
 const c=await pool.getConnection();let active=false,committing=false;
 try{
  await c.query("SET SESSION time_zone='+00:00'");
  try{await c.beginTransaction();active=true;}catch{throw Object.assign(Error('MALL_FIXTURE_BEGIN_UNKNOWN'),{code:'MALL_FIXTURE_BEGIN_UNKNOWN',outcome:'unknown',retryAllowed:false});}
  const [[collision]]=await c.query('SELECT COUNT(*) AS n FROM users WHERE email_canonical IN (?,?)',
   ['admin','member'].map(role=>`${cfg.tag.toLowerCase()}-${role}@example.invalid`));
  need(Number(collision.n)===0,'RUN_TAG_ALREADY_USED');
  const insert=async(sql,args)=>{const [r]=await c.query(sql,args);need(r.affectedRows===1,'MALL_FIXTURE_INSERT_NOT_ACK');return String(r.insertId);};
  const ids={tag:cfg.tag};
  for(const [i,role]of ['admin','member'].entries())ids[role+'Id']=await insert(
   "INSERT INTO users(name,email,password,role,status,is_deleted,auth_version) VALUES(?,?,?,?,'active',0,0)",
   [cfg.tag+'-'+role,`${cfg.tag.toLowerCase()}-${role}@example.invalid`,hashes[i],role]);
  const [[division]]=await c.query("SELECT id FROM business_divisions WHERE code='beauty' AND is_active=1 AND show_in_nav=1");
  need(division,'EXISTING_BEAUTY_DIVISION_REQUIRED');
  const asset=await insert("INSERT INTO product_media_assets(stored_path,mime,byte_size,sha256,status,created_by,upload_request_key,created_at,attached_at) VALUES(?,'image/png',?,?,'attached',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",
   [assetPath,bytes.length,crypto.createHash('sha256').update(bytes).digest('hex'),ids.adminId,cfg.tag+'-mall-asset']);
  const name=cfg.tag+'-mall',slug=name.toLowerCase();
  const group=await insert('INSERT INTO product_category_groups(division_id,name,slug) VALUES(?,?,?)',[division.id,name,slug]);
  const category=await insert('INSERT INTO product_categories(division_id,group_id,name,slug) VALUES(?,?,?,?)',[division.id,group,name,slug]);
  const policy=require('../../backend/services/points-mall-policy').VERSION;
  const family=await insert("INSERT INTO product_families(division_id,category_id,name,description,slug,main_asset_id,product_kind,fulfillment_profile,status,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'fixed_physical',?,'active',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",
   [division.id,category,name,'Synthetic points mall test only',slug,asset,JSON.stringify({kind:'shipping',temperature:'ambient',policyVersion:policy}),ids.adminId,ids.adminId]);
  const spec=require('../../backend/services/sku-validation').spec({schemaVersion:1,label:'mall'});
  ids.skuId=await insert("INSERT INTO products(name,price,member_price,stock,category,category_id,product_code,variant_group,variant_label,family_id,options_json,spec_key,sku_version,stock_version,sku_updated_at,status,catalog_visibility,fulfillment_type,isHot,image) VALUES(?,100,100,6,?,?,?,?,?,?,?,?,1,0,UTC_TIMESTAMP(3),'active','points_only','physical',0,?)",
   [name,name,category,name,cfg.tag,'mall',family,JSON.stringify(spec.options),spec.key,assetPath]);
  await insert("INSERT INTO points_redemption_items(product_id,points_cost,status,per_order_limit,shipping_mode,shipping_fee,offer_version,member_limit_unit,per_member_limit,member_limit_scope,updated_by,updated_at) VALUES(?,100,'active',2,'fixed',60,1,'unlimited',NULL,'sku_lifetime',?,UTC_TIMESTAMP(3))",[ids.skuId,ids.adminId]);
  const lot=await insert("INSERT INTO points_lots(user_id,source_type,source_ref,points,matures_at,effective_at,expires_at,created_at) VALUES(?,'admin_grant',?,1000,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 YEAR),UTC_TIMESTAMP(3))",[ids.memberId,cfg.tag+'-mall-grant']);
  const key=crypto.createHash('sha256').update(cfg.tag+'-mall-grant').digest('hex');
  await insert("INSERT INTO points_transactions(user_id,type,pending_delta,available_delta,debt_delta,lot_id,idem_key,request_hash,reason,actor_user_id,created_at) VALUES(?,'adjust',0,1000,0,?,?,?,'Synthetic local fixture only',?,UTC_TIMESTAMP(3))",[ids.memberId,lot,key,key,ids.adminId]);
  await insert('INSERT INTO points_accounts(user_id,available_points,version,updated_at) VALUES(?,1000,1,UTC_TIMESTAMP(3))',[ids.memberId]);
  need((await require('../../backend/services/points-repository').reconcileMember(c,Number(ids.memberId))).ok===true,'MALL_FIXTURE_LEDGER_MISMATCH');
  committing=true;await c.commit();active=false;
  return Object.freeze({commit:'ACK',...ids,points:1000,stock:6});
 }catch(e){
  if(committing)throw Object.assign(Error('MALL_FIXTURE_COMMIT_UNKNOWN'),{code:'MALL_FIXTURE_COMMIT_UNKNOWN',outcome:'unknown',retryAllowed:false});
  if(active)try{await c.rollback();}catch{throw Object.assign(Error('MALL_FIXTURE_ROLLBACK_UNKNOWN'),{code:'MALL_FIXTURE_ROLLBACK_UNKNOWN',outcome:'unknown',retryAllowed:false});}
  throw e;
 }finally{c.release();}
}
module.exports={seed};
