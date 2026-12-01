'use strict';
const path=require('node:path'),{createRequire}=require('node:module');
const {ROOT,need}=require('./server.cjs'),B=createRequire(path.join(ROOT,'backend/package.json'));
function configureEnvironment(cfg){
 Object.assign(cfg.env,{SKU_CATALOG_READ_ENABLED:'true',SKU_CART_ENABLED:'true',SKU_CASH_CHECKOUT_ENABLED:'true',SKU_ADMIN_WRITE_ENABLED:'true',SKU_PRODUCT_ACTIVATION_ENABLED:'true',SKU_INVENTORY_ADJUST_ENABLED:'true',MEMBER_PROFILE_ENABLED:'true',MEMBER_ADDRESSES_ENABLED:'true',MEMBER_ADDRESS_SNAPSHOTS_ENABLED:'true',MAIL_FROM:'local@example.invalid',MAIL_FROM_NAME:'Local test mailbox',FRONTEND_URL:'http://127.0.0.1:4200'});
 cfg.interactive=true;return cfg;
}
function configureRelease(cfg){
 const crypto=require('node:crypto');configureEnvironment(cfg);cfg.release=true;
 if(cfg.booking)Object.assign(cfg.env,{SERVICE_SLOTS_ENABLED:'true',SERVICE_BOOKING_REQUESTS_ENABLED:'true',LINE_LIFF_BOOKING_APPROVED:'false'});
 Object.assign(cfg.env,{COMMERCE_RELEASE_ENABLED:'true',COMMERCE_BANK_TRANSFER_INSTRUCTIONS:'本機合成測試，請勿真實匯款。僅填寫測試用申報資料。',POINTS_ENABLED:'true',IN_APP_NOTIFICATIONS_ENABLED:'true',MEMBER_EMAIL_CHANGE_ENABLED:'true',MEMBER_EMAIL_HMAC_KEY:crypto.randomBytes(32).toString('base64'),MEMBER_MAIL_ENCRYPTION_KEY:crypto.randomBytes(32).toString('base64')});return cfg;
}
async function bootstrapAdmin(pool,cfg,password){
 need(password.length>=12&&password.length<=200,'ADMIN_PASSWORD_LENGTH_12_200');
 const email=cfg.tag.toLowerCase()+'-admin@example.invalid';
 const [[existing]]=await pool.query('SELECT COUNT(*) AS n FROM users WHERE email_canonical=?',[email]);need(Number(existing.n)===0,'RUN_TAG_ALREADY_USED');
 const hash=await B('bcrypt').hash(password,10);
 await pool.query("INSERT INTO users(name,email,password,role,status,is_deleted,auth_version) VALUES(?,?,?,'admin','active',0,0)",[cfg.tag+'-admin',email,hash]);
 return email;
}
const resourceTables={users:'users',families:'product_families',skus:'products',products:'products',orders:'orders',payments:'payments',divisions:'business_divisions',groups:'product_category_groups',categories:'product_categories',assets:'product_media_assets','home-banners':'home_banners',articles:'articles',news:'news','product-category-groups':'product_category_groups','product-categories':'product_categories','content-templates':'product_content_templates'};
function protectExisting(pool){return (req,res,next)=>{
 if(['GET','HEAD','OPTIONS'].includes(req.method))return next();
 const parts=req.path.split('/');
 const cartItem=/^\/api\/v2\/cart\/items\/(\d+)$/.exec(req.path);if(cartItem&&pool.isExisting('products',cartItem[1]))return res.status(403).json({code:'EXISTING_DATA_PROTECTED'});
 for(let i=0;i<parts.length-1;i++){const table=resourceTables[parts[i]];if(table&&/^\d+$/.test(parts[i+1])&&pool.isExisting(table,parts[i+1]))return res.status(403).json({code:'EXISTING_DATA_PROTECTED'});}
 // References to an existing division are safe; no existing row is updated.
 const fields={familyId:'product_families',skuId:'products',product_id:'products',categoryId:'product_categories',category_id:'product_categories',groupId:'product_category_groups',assetId:'product_media_assets',mainAssetId:'product_media_assets',order_id:'orders',user_id:'users'};
 function visit(value){if(!value||typeof value!=='object')return false;return Object.entries(value).some(([key,v])=>{
  if(fields[key]&&pool.isExisting(fields[key],v))return true;
  if(Array.isArray(v))return v.some(visit);
  return !!v&&typeof v==='object'&&visit(v);
 });}
 if(visit(req.body))return res.status(403).json({code:'EXISTING_DATA_PROTECTED'});next();
};}
function mount(app,{pool,cfg,database,verifyToken,verifyAdmin,mailbox}){
 const express=B('express');
 // Only synthetic email identities from this process may register/login/reset.
 app.use('/api',(req,res,next)=>{
  if(!['GET','HEAD','OPTIONS'].includes(req.method))for(const field of ['email','newEmail','receiverEmail','receiver_email']){if(typeof req.body?.[field]==='string'&&req.body[field].trim()){const value=req.body[field].trim().toLowerCase();if(!value.startsWith(cfg.tag.toLowerCase()+'-')||!value.endsWith('@example.invalid'))return res.status(403).json({code:'SYNTHETIC_EMAIL_REQUIRED'});}}
  if(['/register','/login','/send-verification-code','/verify-email','/forgot-password'].includes(req.path)&&req.method==='POST'){
   const email=String(req.body?.email||'').trim().toLowerCase();
   if(!email.startsWith(cfg.tag.toLowerCase()+'-')||!email.endsWith('@example.invalid'))return res.status(403).json({code:'SYNTHETIC_EMAIL_REQUIRED',prefix:cfg.tag.toLowerCase()+'-',domain:'example.invalid'});
  }next();
 });
 app.use(protectExisting(pool));
 app.get('/api/local-test/mailbox',(_req,res)=>res.json({localOnly:true,tag:cfg.tag,messages:mailbox.read()}));
 // Module injection replaces SMTP transport before any legacy reset route import.
 const mailFile=path.join(ROOT,'backend/middleware/mailer.js');need(!require.cache[mailFile],'MAILER_ALREADY_LOADED');require.cache[mailFile]={id:mailFile,filename:mailFile,loaded:true,exports:mailbox};
 app.use('/api',B('./routes/forgotPass'));
 const member=B('./routes/member').createMemberRouter({pool,verifyToken,env:cfg.env,mailer:mailbox});app.use('/api/member',member.router);
 app.get('/api/user',verifyToken,(req,res)=>database.query('SELECT id,name,email,phone FROM users WHERE id=?',[req.user.id],(e,rows)=>e?res.sendStatus(503):res.json(rows[0]||{})));
 app.use('/api',B('./routes/user'));
 app.use('/api/admin',verifyToken,verifyAdmin);
 const banner=B('./routes/homeBanners').createHomeBannerRouters({pool,verifyToken,verifyAdmin});app.use('/api/admin/home-banners',banner.admin);
 for(const [url,file] of [['/api/admin/users','admin'],['/api/admin/products','adminProducts'],['/api/admin/orders','adminOrders'],['/api/admin/articles','adminArticle'],['/api/admin/news','adminNews'],['/api/admin/skin-analysis','adminSkin']]){
  if(file==='admin')app.use('/api/admin',B('./routes/admin'));else app.use(url,B('./routes/'+file));
 }
 for(const [url,file] of [['/api/product-category-groups','category-groups'],['/api/product-categories','categories']]){const routers=B('./routes/'+file);app.use(url,(req,res,next)=>['GET','HEAD'].includes(req.method)?next():res.sendStatus(405),routers.publicRouter);app.use(url.replace('/api/','/api/admin/'),routers.adminRouter);}
 app.use('/api/articles',(req,res,next)=>['GET','HEAD'].includes(req.method)?next():res.sendStatus(405),B('./routes/adminArticle'));
 app.use('/api/skin-analysis',B('./routes/skinAnalysis'));
 app.use('/api/products',B('./routes/productDetailImage'));
 // No gateway is loaded: these existing routes only record/confirm synthetic transfers.
 app.use('/api/payments',B('./routes/payment'));app.use('/api/admin/payments',B('./routes/payment'));
 app.use('/api/orders',(req,res,next)=>['GET','HEAD'].includes(req.method)?next():res.status(403).json({code:'USE_SKU_ORDER_API'}),B('./routes/order'));
 app.use('/api/v2/admin/catalog/taxonomy',B('./routes/sku-taxonomy').createSkuTaxonomyRouter({pool,verifyToken,verifyAdmin,env:cfg.env,executionApproved:true}));
 app.use('/api/v2/admin/catalog',B('./routes/sku-catalog').createSkuAdminRouter({pool,verifyToken,verifyAdmin,env:cfg.env,executionApproved:true,canAdjustStock:u=>u.role==='admin'}));
 const policy=B('./services/commerce-policy').configureShipping({version:'local-web-e2e-v1',ttlSeconds:300,maxQuantity:10,shippingRegions:['臺北市|中正區'],shippingMode:'fixed',shippingFee:'80.00',paymentMethods:['bank_transfer','cash_on_delivery']},cfg.env),quoteKey=Buffer.from(cfg.env.SKU_TEST_QUOTE_KEY_B64,'base64');
 app.use('/api/commerce',B('./routes/commerce').createCommerceRouter({pool,verifyToken,verifyAdmin,env:cfg.env,quoteKey,shippingPolicy:policy}));
 app.use('/api/v2',B('./routes/sku-cart').createSkuCartRouter({pool,verifyToken,env:cfg.env,cartApproved:true,quoteApproved:true,policy,quoteKey}));
 app.use('/api/v2',B('./routes/sku-orders').createSkuOrderRouter({pool,verifyToken,env:cfg.env,executionApproved:true,lookupApproved:true,cancelApproved:true,policy,quoteKey,notificationEnv:cfg.release?cfg.env:{IN_APP_NOTIFICATIONS_ENABLED:'false',LINE_OFFICIAL_ENABLED:'false'}}));
 if(cfg.release){const points=B('./routes/points').createPointsRouters({pool,verifyToken,verifyAdmin,env:cfg.env});app.use('/api/member/points',points.member);app.use('/api/member/notifications',B('./routes/notifications').createNotificationRouter({pool,verifyToken,env:cfg.env}));}
 app.use('/api',(req,res,next)=>/^\/(?:line|member\/points|points-mall|admin\/points|v2\/points)(?:\/|$)/.test(req.path)?res.status(503).json({code:'EXTERNAL_OR_POINTS_DISABLED'}):next());
 return {policy};
}
module.exports={configureEnvironment,configureRelease,bootstrapAdmin,protectExisting,mount};
