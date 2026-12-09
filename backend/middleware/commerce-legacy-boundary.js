'use strict';
module.exports=function releaseLegacyBoundary(env=process.env){return (req,res,next)=>{
 if(!require('../services/commerce-policy').enabled(env)||['GET','HEAD','OPTIONS'].includes(req.method))return next();
 const path=(req.originalUrl||req.url||'').split('?')[0];
 // 綠界物流: a member re-picks a closed pickup store (its own order; checked in ecpay-orders.changeStore).
 if(req.method==='POST'&&/^\/api\/orders\/[1-9][0-9]{0,9}\/logistics\/store\/?$/.test(path))return next();
 const legacy=/^\/api\/(?:orders|cart|payments|admin\/payments|admin\/products|admin\/product-categories|admin\/product-category-groups)(?:\/|$)/.test(path)||/^\/api\/admin\/orders\/[^/]+\/status\/?$/.test(path)||req.method==='POST'&&path==='/api/admin/orders';
 if(legacy)return res.status(409).json({code:'USE_RELEASE_FLOW',message:'請使用新版 Family/SKU 或付款、退款與療程流程；舊寫入入口已關閉。'});
 next();
};};
