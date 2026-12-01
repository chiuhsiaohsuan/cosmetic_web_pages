'use strict';
// Narrow profile on the existing launcher. No driver, fixtures or worker here.
function limits(base){const result={...base,users:2,products:2,product_families:2,orders:1,order_items:2,payments:1,shipments:1};for(const name of ['points_accounts','points_lots','points_transactions','points_allocations','commerce_refunds','service_entitlements','service_appointments','member_email_change_requests','member_mail_jobs'])delete result[name];return result;}
function gate(req,res,next){
 const path=(req.originalUrl||req.url).split('?')[0],method=req.method;
 if(['GET','HEAD','OPTIONS'].includes(method))return next();
 const post=['/api/login','/api/logout','/api/register','/api/send-verification-code','/api/verify-email','/api/v2/checkout/quote','/api/v2/orders'];
 if(method==='POST'&&(post.includes(path)||/^\/api\/commerce\/orders\/[1-9]\d*\/payment$/.test(path)||/^\/api\/commerce\/admin\/orders\/[1-9]\d*\/confirm-payment$/.test(path)||/^\/api\/admin\/orders\/[1-9]\d*\/dispatch$/.test(path)))return next();
 if(method==='PUT'&&(/^\/api\/v2\/cart\/items\/[1-9]\d*$/.test(path)||path==='/api/v2/cart/merge'||/^\/api\/admin\/orders\/[1-9]\d*\/shipment$/.test(path)))return next();
 res.status(403).json({code:'UTC_SMOKE_SCOPE',message:'UTC 出貨驗收僅開放註冊、購物車、單筆訂單、收款與出貨。'});
}
module.exports={limits,gate};
