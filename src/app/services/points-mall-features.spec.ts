import { shippingFeatures } from './points-mall-shipping';
const cap={policyVersion:'points-mall-shipping-bank-v1',readEnabled:true,lookupEnabled:true,submissionEnabled:true,
 goodsCash:'0.00',earnPoints:0,delivery:[
 {code:'pelican',fee:'125.00',destination:'address'}, {code:'post',fee:'80.00',destination:'address'},
 {code:'seven_eleven',fee:'60.00',destination:'store'}, {code:'family_mart',fee:'60.00',destination:'store'},
 ].map(d=>({...d,label:d.code,paymentMethod:'bank_transfer',paymentRequired:true}))};
describe('商城啟動能力開關',()=>{
 it('後端完整核准才開啟新配送頁及交易',()=>expect(shippingFeatures(cap)).toEqual({read:true,write:true}));
 it('只讀核准不會開啟交易',()=>expect(shippingFeatures({...cap,submissionEnabled:false})).toEqual({read:true,write:false}));
 it('缺少政策、未核准查詢、錯誤運費或非法組合均關閉',()=>{
  for(const value of [undefined,{}, {...cap,lookupEnabled:false},{...cap,readEnabled:false},{...cap,policyVersion:'old'},
   {...cap,delivery:cap.delivery.map(d=>({...d,fee:'0.00'}))}])expect(shippingFeatures(value)).toEqual({read:false,write:false});
 });
});
