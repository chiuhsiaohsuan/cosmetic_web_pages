'use strict';
const M=require('./money'),V=require('./sku-validation');
const VERSION='commerce-completion-8d-v2',MONEY_MODE='integer-ceiling-v2';
const fail=(code,message,status=400)=>{throw Object.assign(Error(message),{code,status});};
function enabled(env=process.env){return env.COMMERCE_RELEASE_ENABLED==='true';}
function assertConfiguration(env,quoteKey){
 if(!enabled(env))return;
 const required=['POINTS_ENABLED','IN_APP_NOTIFICATIONS_ENABLED','MEMBER_SECURITY_ENABLED','MEMBER_PROFILE_ENABLED','MEMBER_ADDRESSES_ENABLED','MEMBER_EMAIL_CHANGE_ENABLED'];
 if(required.some(k=>env[k]!=='true')||!Buffer.isBuffer(quoteKey)||quoteKey.length!==32||typeof env.JWT_SECRET!=='string'||env.JWT_SECRET.length<32)fail('COMMERCE_CONFIG_NOT_READY','上線功能或安全金鑰尚未準備完成',503);
 require('./member-email-crypto').createEmailCrypto(Buffer.from(env.MEMBER_EMAIL_HMAC_KEY||'','base64'),Buffer.from(env.MEMBER_MAIL_ENCRYPTION_KEY||'','base64'));
 if(env.NODE_ENV==='production'&&(env.MAIL_DISABLED==='true'||!env.MAIL_HOST||!/^\d+$/.test(env.MAIL_PORT||'')||!env.MAIL_USER||!env.MAIL_PASS||!env.MAIL_FROM))fail('COMMERCE_MAIL_NOT_READY','會員郵件設定尚未完成',503);
 if(env.NODE_ENV==='production'&&['PUBLIC_READ','ADMIN_READ','ADMIN_WRITE','STOCK','ACTIVATION','CART','QUOTE','CHECKOUT','ORDER_LOOKUP','ORDER_CANCEL'].some(scope=>env['SKU_PROD_'+scope+'_ENABLED']!=='true'))fail('COMMERCE_SKU_NOT_READY','需先完成既有 SKU 正式範圍核准，不能繞過原本啟用條件',503);
 if(env.NODE_ENV==='production'&&(!transferInstructions(env)||!bookingUrl(env.LINE_BOOKING_URL)))fail('COMMERCE_CUSTOMER_INSTRUCTIONS_REQUIRED','需設定已核准的匯款說明與官方 LINE 預約連結',503);
}
function transferInstructions(env){const value=env.COMMERCE_BANK_TRANSFER_INSTRUCTIONS;return typeof value==='string'&&value.trim()&&value.length<=1000?value.trim():null;}
function bookingUrl(value){if(!value)return null;try{const u=new URL(value);return u.protocol==='https:'&&['line.me','lin.ee'].includes(u.hostname)&&!u.username&&!u.password&&!u.hash?u.href:null;}catch{return null;}}
function configureShipping(policy,env=process.env){if(!enabled(env))return policy;if(!policy)fail('COMMERCE_POLICY_INVALID','需先核准配送政策',503);pricing([],policy.shippingFee??'0.00',Number(env.COMMERCE_DISCOUNT_BPS||0));return {...policy,releaseVersion:VERSION,moneyMode:MONEY_MODE,discountBps:Number(env.COMMERCE_DISCOUNT_BPS||0),paymentMethods:['bank_transfer']};}
function integerMoney(value){const cents=M.parseMoneyToCents(value);if(cents%100n)fail('INTEGER_PRICE_REQUIRED','售價必須為整數元');return M.formatCents(cents);}
/**
 * promotionDiscount (滿額優惠, whole NT$ in cents) comes off the paid goods after the member discount ceiling, and is
 * spread over the lines with the same largest-remainder rule, so refunds of a line return what it really cost.
 * The field appears in the result only when there is such a discount, so quotes without one are unchanged.
 * comboDiscounts (優惠組合, phase 5): whole NT$ in cents per line, taken off those lines before 滿額; each line's 滿額 share
 * is then weighed by what is left of it. Shown as comboDiscount only when there is one.
 */
function pricing(amounts,shippingFee='0.00',discountBps=0,promotionDiscount=0n,comboDiscounts=null,couponDiscount=0n){
 if(!Number.isSafeInteger(discountBps)||discountBps<0||discountBps>10000)fail('DISCOUNT_INVALID','折扣設定不正確');
 const itemCents=amounts.map(a=>M.parseMoneyToCents(integerMoney(a)));
 const original=itemCents.reduce((n,a)=>n+a,0n),shipping=M.parseMoneyToCents(integerMoney(shippingFee));
 // Keep 1/10000 of a cent until ONE final ceiling; no binary float or line rounding.
 const numerator=original*BigInt(10000-discountBps),paid=((numerator+999999n)/1000000n)*100n;
 const floorCents=numerator/10000n;
 const promo=BigInt(promotionDiscount);if(promo<0n||promo%100n)fail('DISCOUNT_INVALID','滿額折抵金額不正確');
 const allocations=itemCents.map((amount,index)=>({index,cents:original?paid*amount/original:0n,remainder:original?paid*amount%original:0n}));
 let remainder=paid-allocations.reduce((sum,item)=>sum+item.cents,0n);
 const ranked=[...allocations].sort((a,b)=>a.remainder===b.remainder?a.index-b.index:a.remainder>b.remainder?-1:1);
 for(let i=0;remainder>0n;i++,remainder--)ranked[i].cents++;
 // 優惠組合: whole NT$ off the lines a combo used, never more than what is left of a line.
 const combo=comboDiscounts===null?itemCents.map(()=>0n):comboDiscounts.map(x=>BigInt(x));
 if(combo.length!==itemCents.length||combo.some((x,i)=>x<0n||x%100n||x>allocations[i].cents))fail('DISCOUNT_INVALID','組合優惠金額不正確');
 const comboCents=combo.reduce((n,x)=>n+x,0n);combo.forEach((x,i)=>{allocations[i].cents-=x;});
 const afterCombo=paid-comboCents,promoCents=promo>afterCombo?afterCombo:promo,goods=afterCombo-promoCents;
 // 滿額折抵 in whole NT$: each line's share by amount (after its combo discount), leftover dollars to the largest remainders.
 const base=itemCents.map((amount,i)=>amount-combo[i]),baseTotal=original-comboCents;
 if(promoCents&&baseTotal){const dollars=promoCents/100n,shares=base.map((amount,index)=>({index,d:dollars*amount/baseTotal,r:dollars*amount%baseTotal}));let left=dollars-shares.reduce((n,x)=>n+x.d,0n);for(const x of [...shares].sort((a,b)=>a.r===b.r?a.index-b.index:a.r>b.r?-1:1)){if(left<=0n)break;x.d++;left--;}for(const x of shares)allocations[x.index].cents-=x.d*100n;}
 // 優惠券 (063) in whole NT$, after 滿額: each line's share by what is left of it (whole dollars), leftover dollars to the
 // largest remainders. Never more than the whole dollars left on the lines.
 const asked=BigInt(couponDiscount);if(asked<0n||asked%100n)fail('DISCOUNT_INVALID','優惠券折抵金額不正確');
 let couponCents=0n;{const lineDollars=allocations.map(item=>item.cents>0n?item.cents/100n:0n),room=lineDollars.reduce((n,x)=>n+x,0n);let dollars=asked/100n;if(dollars>room)dollars=room;
  if(dollars){const shares=lineDollars.map((amount,index)=>({index,d:dollars*amount/room,r:dollars*amount%room}));let left=dollars-shares.reduce((n,x)=>n+x.d,0n);for(const x of [...shares].sort((a,b)=>a.r===b.r?a.index-b.index:a.r>b.r?-1:1)){if(left<=0n)break;x.d++;left--;}for(const x of shares)allocations[x.index].cents-=x.d*100n;couponCents=dollars*100n;}}
 if(allocations.some(item=>item.cents<0n))fail('DISCOUNT_INVALID','折扣超過商品金額');
 const itemPaidAmounts=allocations.map(item=>M.formatCents(item.cents));
 const result={version:MONEY_MODE,discountBps,itemsSubtotal:M.formatCents(original),subtotal:M.formatCents(goods-couponCents),itemPaidAmounts:Object.freeze(itemPaidAmounts),shippingFee:M.formatCents(shipping),total:M.formatCents(goods-couponCents+shipping),discountAmount:M.formatCents(original-floorCents),roundingAdjustment:M.formatCents(paid-floorCents),exactDiscountedCentsNumerator:numerator.toString(),exactDiscountedCentsDenominator:'10000',...(comboCents?{comboDiscount:M.formatCents(comboCents)}:{}),...(promoCents?{promotionDiscount:M.formatCents(promoCents)}:{}),...(couponCents?{couponDiscount:M.formatCents(couponCents)}:{})};
 return Object.freeze(result);
}
function utc(value){
 if(value instanceof Date&&Number.isFinite(value.getTime()))return new Date(value);
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))fail('UTC_TIME_REQUIRED','請提供明確 UTC 時間');
 const d=new Date(value);if(!Number.isFinite(d.getTime())||d.toISOString()!==value)fail('UTC_TIME_REQUIRED','時間不正確');return d;
}
function paymentDeadline(createdAt){return new Date(utc(createdAt).getTime()+24*3600000);}
const sqlDate=value=>utc(value).toISOString().slice(0,23).replace('T',' ');
function fromSql(value){if(value==null)return null;if(value instanceof Date)fail('UTC_TIME_REQUIRED','資料庫時間必須由 SQL 明確輸出 UTC 字串',503);const raw=String(value).replace(/\.(\d{3})\d{1,3}Z$/,'.$1Z');if(raw.endsWith('Z'))return utc(raw).toISOString();const m=/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?$/.exec(raw);if(!m)fail('UTC_TIME_REQUIRED','資料庫時間不正確',503);return utc(m[1]+'T'+m[2]+'.'+(m[3]||'').padEnd(3,'0').slice(0,3)+'Z').toISOString();}
function whole(value){if(!Number.isSafeInteger(value)||value<0||value>2147483647)fail('INTEGER_AMOUNT_REQUIRED','金額必須為非負整數');return value;}
function key(value){return V.requestKey(value);}
module.exports={VERSION,MONEY_MODE,enabled,assertConfiguration,configureShipping,integerMoney,pricing,utc,paymentDeadline,sqlDate,fromSql,whole,key,fail,transferInstructions,bookingUrl};
