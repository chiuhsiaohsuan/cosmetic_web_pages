'use strict';
// Optional, explicit --fixtures startup. Never runs on import or in default mode.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {ROOT,need}=require('./server.cjs');
async function seed(pool,cfg,adminEmail,io=fs){
 const source=path.join(ROOT,'public','2026海報(1).png'),bytes=await io.readFile(source);need(bytes.length>0&&bytes.length<=5*1024*1024,'LOCAL_FIXTURE_IMAGE_SIZE');
 const filename=cfg.tag+'-fixture.png',assetPath='products/'+filename,bannerPath='home-banners/'+filename;
 // Copy repo public assets only; never inspect or copy production uploads.
 for(const root of [cfg.uploads,cfg.uploads+'.sku-private']){await io.mkdir(path.join(root,'products'),{recursive:true});await io.writeFile(path.join(root,assetPath),bytes,{flag:'wx'});}
 await io.mkdir(path.join(cfg.uploads,'home-banners'),{recursive:true});await io.writeFile(path.join(cfg.uploads,bannerPath),bytes,{flag:'wx'});
 const c=await pool.getConnection(),ids={};let active=false,committing=false;
 try{
  try{await c.beginTransaction();active=true;}catch{c.destroy();throw Object.assign(Error('LOCAL_FIXTURE_BEGIN_UNKNOWN'),{code:'LOCAL_FIXTURE_BEGIN_UNKNOWN',outcome:'unknown',retryAllowed:false});}
  const insert=async(sql,args)=>String((await c.query(sql,args))[0].insertId);
  const [[admin]]=await c.query('SELECT id FROM users WHERE email_canonical=?',[adminEmail]);need(admin,'ADMIN_FIXTURE_REQUIRED');
  const [divisions]=await c.query('SELECT id,code,is_active,show_in_nav FROM business_divisions');const codes=new Map(divisions.map(r=>[r.code,String(r.id)]));need(codes.has('beauty'),'EXISTING_BEAUTY_DIVISION_REQUIRED');
  for(const row of divisions)if(['beauty','food'].includes(row.code))need(Number(row.is_active)===1&&Number(row.show_in_nav)===1,'EXISTING_DIVISION_NOT_PUBLIC');
  for(const code of ['food','agriculture'])if(!codes.has(code))codes.set(code,await insert('INSERT INTO business_divisions(code,name,is_active,show_in_nav,updated_by,created_at,updated_at) VALUES(?,?,1,1,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))',[code,cfg.tag+'-'+code,admin.id]));
  const asset=await insert("INSERT INTO product_media_assets(stored_path,mime,byte_size,sha256,status,created_by,upload_request_key,created_at,attached_at) VALUES(?,'image/png',?,?,'attached',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",[assetPath,bytes.length,crypto.createHash('sha256').update(bytes).digest('hex'),admin.id,cfg.tag+'-asset']);
  for(const [code,memberPrice] of [['beauty','19.99'],['food','29.99']]){
   const name=cfg.tag+'-'+code,slug=name.toLowerCase(),division=codes.get(code);
   const group=await insert('INSERT INTO product_category_groups(division_id,name,slug) VALUES(?,?,?)',[division,name,slug]);
   const category=await insert('INSERT INTO product_categories(division_id,group_id,name,slug) VALUES(?,?,?,?)',[division,group,name,slug]);
   const family=await insert("INSERT INTO product_families(division_id,category_id,name,description,slug,main_asset_id,product_kind,fulfillment_profile,status,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'fixed_physical',?,'active',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",[division,category,name,'Synthetic local test only',slug,asset,JSON.stringify({kind:'shipping',temperature:'ambient',policyVersion:'local-web-e2e-v1'}),admin.id,admin.id]);
   const spec=require(path.join(ROOT,'backend/services/sku-validation')).spec({schemaVersion:1,label:code});
   const sku=await insert("INSERT INTO products(name,price,member_price,stock,category,category_id,product_code,variant_group,variant_label,family_id,options_json,spec_key,sku_version,stock_version,sku_updated_at,status,catalog_visibility,fulfillment_type,isHot,image) VALUES(?,?,?,10,?,?,?,?,?,?,?,?,1,0,UTC_TIMESTAMP(3),'active','public','physical',1,?)",[name,cfg.release?'29.00':'29.99',cfg.release?(code==='beauty'?'19.00':'29.00'):memberPrice,name,category,name,cfg.tag,code,family,JSON.stringify(spec.options),spec.key,assetPath]);
   ids[code]={family,sku};
  }
  ids.banner=await insert('INSERT INTO home_banners(image_path,alt_text,sort_order,is_active,updated_by) VALUES(?,?,10,1,?)',[bannerPath,cfg.tag+' synthetic banner',admin.id]);
  ids.news=await insert('INSERT INTO news(date,title) VALUES(CURRENT_DATE(),?)',[cfg.tag+' synthetic news']);
  committing=true;await c.commit();active=false;return {commit:'ACK',...ids};
 }catch(e){
  if(committing){
   if(e?.outcome==='rolled_back'){active=false;throw e;}
   c.destroy();throw Object.assign(Error('LOCAL_FIXTURE_COMMIT_UNKNOWN'),{code:'LOCAL_FIXTURE_COMMIT_UNKNOWN',outcome:'unknown',retryAllowed:false});
  }
  if(active)try{await c.rollback();active=false;}catch{c.destroy();throw Object.assign(Error('LOCAL_FIXTURE_ROLLBACK_UNKNOWN'),{code:'LOCAL_FIXTURE_ROLLBACK_UNKNOWN',outcome:'unknown',retryAllowed:false});}
  throw e;
 }finally{c.release();}
 // No SQL or file cleanup is attempted on error or unknown commit.
}
module.exports={seed};
