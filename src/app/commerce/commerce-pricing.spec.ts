import { validateReleasePricing, SkuQuote } from '../catalog/sku-cart';
function quote():SkuQuote {
 return {lines:[{regularPrice:'199.00',memberPrice:'199.00',unitPrice:'199.00',subtotal:'398.00'}],subtotal:'339.00',shippingFee:'80.00',total:'419.00',pricing:{version:'integer-ceiling-v1',discountBps:1500,itemsSubtotal:'398.00',subtotal:'339.00',shippingFee:'80.00',total:'419.00',discountAmount:'59.70',roundingAdjustment:'0.70',exactDiscountedCentsNumerator:'338300000',exactDiscountedCentsDenominator:'10000'}} as SkuQuote;
}
describe('release quote exact reconciliation',()=>{
 it('ceil once for two items and validate integer money using BigInt',()=>expect(()=>validateReleasePricing(quote())).not.toThrow());
 it('accepts the current integer-ceiling-v2 version (8-day policy) and rejects unknown versions',()=>{
  const v2=quote();v2.pricing!.version='integer-ceiling-v2' as never;expect(()=>validateReleasePricing(v2)).not.toThrow();
  const v9=quote();v9.pricing!.version='integer-ceiling-v9' as never;expect(()=>validateReleasePricing(v9)).toThrow();
 });
 it('rejects per-item rounding and mismatched snapshots/totals',()=>{
  const q=quote();q.subtotal=q.pricing!.subtotal='340.00';expect(()=>validateReleasePricing(q)).toThrow();
  const changed=quote();changed.total='418.99';expect(()=>validateReleasePricing(changed)).toThrow();
  const decimal=quote();decimal.lines[0].memberPrice='199.01';expect(()=>validateReleasePricing(decimal)).toThrow();
 });
 it('preserves legacy quote validation without imposing the new policy',()=>expect(()=>validateReleasePricing({} as SkuQuote)).not.toThrow());
 it('accepts a 滿額 discount only when the quote names the same amount',()=>{
  // 398 → 85 折 ceiling 339 → 滿額 −100 = 239; free shipping.
  const q=quote();Object.assign(q,{subtotal:'239.00',shippingFee:'0.00',total:'239.00'});Object.assign(q.pricing!,{subtotal:'239.00',shippingFee:'0.00',total:'239.00',promotionDiscount:'100.00'});
  q.threshold={promotionId:'2',name:'滿 300 折 100 免運',membersOnly:false,minAmount:'300.00',discount:'100.00',freeShipping:true,waivedShippingFee:'80.00'};
  expect(()=>validateReleasePricing(q)).not.toThrow();
  const unnamed={...q,threshold:undefined};expect(()=>validateReleasePricing(unnamed)).toThrow(/滿額/);
  const other={...q,threshold:{...q.threshold,discount:'50.00'}};expect(()=>validateReleasePricing(other)).toThrow(/滿額/);
  const freeOnly=quote();Object.assign(freeOnly,{shippingFee:'0.00',total:'339.00'});Object.assign(freeOnly.pricing!,{shippingFee:'0.00',total:'339.00'});
  freeOnly.threshold={...q.threshold,discount:'0.00'};expect(()=>validateReleasePricing(freeOnly)).not.toThrow();
 });
});
