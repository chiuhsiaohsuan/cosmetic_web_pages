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
});
