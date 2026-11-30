import { matchingVariants, productFamilies, variantInputError } from './product-variants';
describe('explicit product variants',()=>{
 const a={id:1,name:'精華',category_id:1,variant_group:'SERUM',variant_label:'30ml',stock:3,price:100};
 const b={...a,id:2,variant_label:'200ml',stock:0,price:500};
 it('groups cards without combining stocks, prices or product IDs',()=>{const cards=productFamilies([a,b]);expect(cards.length).toBe(1);expect(cards[0]).toMatchObject({id:1,stock:3,price:100,variant_count:2});expect(b.stock).toBe(0);});
 it('never groups by similar names or across categories',()=>{expect(productFamilies([{id:1,name:'same'},{id:2,name:'same'}]).length).toBe(2);expect(productFamilies([a,{...b,category_id:2}]).length).toBe(2);});
 it('uses an available capacity as the card entry without summing inventory',()=>{expect(productFamilies([{...a,stock:0},{...b,stock:5}])[0]).toMatchObject({id:2,stock:5,price:500});});
 it('keeps sold-out options but excludes inactive and points-only rows',()=>{expect(matchingVariants(a,[a,b,{...b,id:3,status:'inactive'},{...b,id:4,catalog_visibility:'points_only'}]).map(x=>x.id)).toEqual([1,2]);});
 it('requires a valid operator code and complete variant pair',()=>{expect(variantInputError({product_code:'CY-30',variant_group:'S',variant_label:'30ml'})).toBe('');for(const v of [{},{product_code:'../x'},{product_code:'X',variant_group:'S'}])expect(variantInputError(v)).not.toBe('');});
});
