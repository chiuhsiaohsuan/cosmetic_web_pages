'use strict';
// Explicit composition only. Never imported/mounted automatically by server.js.
const Store=require('./points-mall-mysql-write-store'),Token=require('./points-mall-token');
const Application=require('./points-mall-application'),Router=require('../routes/points-mall-shipping');
const Schema=require('./points-mall-schema');
function create({pool,secret,verifyConnection,verifyReadSchema=c=>Schema.verify(c),verifyWriteSchema=c=>Schema.verify(c,{write:true}),reviewWrite,
 verifyToken,verifyAdmin,csrf,deliveryCodes,clock=Date.now,readApproved=false,lookupApproved=false,writeApproved=false}={}){
 if(![readApproved,lookupApproved,writeApproved].every(v=>typeof v==='boolean')||typeof clock!=='function'||
   !Buffer.isBuffer(secret)||secret.length!==32)throw Error('Explicit points mall composition required');
 // The legacy adapter debits immediately and cannot implement the approved reservation policy.
 if(writeApproved)throw Object.assign(Error('Points mall reservation flow is not ready'),{code:'POINTS_MALL_RESERVATION_NOT_READY'});
 if((readApproved||lookupApproved||writeApproved)&&![verifyToken,verifyAdmin,csrf].every(v=>typeof v==='function'))throw Error('Explicit authentication and CSRF required');
 const store=Store.create({pool,verifyConnection,verifyReadSchema,verifyWriteSchema,reviewWrite,deliveryCodes,clock,writeApproved});
 const tokens=Token.codec(Buffer.from(secret),clock);
 const application=Application.create({store,tokens,clock:()=>new Date(clock())});
 const router=Router.createPointsMallShippingRouter({application,verifyToken,verifyAdmin,csrf,readApproved,lookupApproved,writeApproved});
 return Object.freeze({router,application});
}
module.exports={create};
