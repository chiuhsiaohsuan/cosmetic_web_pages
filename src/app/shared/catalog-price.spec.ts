import { catalogPrice, stockQuantity } from './catalog-price';
import { productFamilies } from './product-variants';
describe('saleable family price presentation',()=>{
 const a={id:1,price:1200,member_price:1080,stock:8,status:'active',category_id:1,variant_group:'S',variant_label:'30ml'};
 const b={...a,id:2,price:4800,member_price:4320,stock:3,variant_label:'200ml'};
 it('uses one SKU as the paired starting-price basis without modifying either SKU',()=>{const rows=[b,a],before=JSON.stringify(rows),p=catalogPrice(rows)!;expect(p.basis.id).toBe(1);expect(p.summary).toMatchObject({regularMin:1200,memberMin:1080,regularFrom:true,memberFrom:true,range:false,basisId:'1'});expect(JSON.stringify(rows)).toBe(before);});
 it('uses explicit ranges when the general and member minima belong to different SKUs',()=>{expect(catalogPrice([a,{...b,member_price:900}])!.summary).toMatchObject({range:true,regularMin:1200,regularMax:4800,memberMin:900,memberMax:1080,regularFrom:false,memberFrom:false});});
 it('does not add from to equal prices or single saleable capacity',()=>{for(const rows of [[a],[a,{...b,price:1200,member_price:1080}],[{...a,stock:0},b]])expect(catalogPrice(rows)!.summary).toMatchObject({regularFrom:false,memberFrom:false,range:false});});
 it('excludes inactive, out-of-stock, nonpublic and blocked capacities from minima',()=>{const bad=[{...a,stock:0},{...a,status:'inactive'},{...a,catalog_visibility:'points_only'},{...a,demo_sale_blocked:true}];for(const p of bad)expect(catalogPrice([p,b])!.summary).toMatchObject({regularMin:4800,memberMin:4320,basisId:'2'});});
 it('does not claim an available from price when all capacities are sold out',()=>{expect(catalogPrice([{...a,stock:0},{...b,stock:0}])!.summary).toMatchObject({available:false,regularFrom:false,memberFrom:false});});
 it('does not fabricate zero for corrupt general prices',()=>{expect(catalogPrice([{...a,price:NaN},{...b,price:-1}])).toBeNull();});
 it('rejects missing/boolean price and stock while accepting explicit zero and MySQL numeric strings',()=>{for(const price of [undefined,null,true,''])expect(catalogPrice([{...a,price}])).toBeNull();expect(catalogPrice([{...a,price:0,member_price:0}])!.summary.regularMin).toBe(0);expect(stockQuantity({stock:true})).toBeNull();expect(stockQuantity({stock:'3'})).toBe(3);});
 it('uses the best member pair when identical general prices have different member prices',()=>{expect(catalogPrice([a,{...b,price:1200,member_price:900}])!.summary).toMatchObject({basisId:'2',regularFrom:false,memberFrom:true,range:false});});
 it('does not combine business divisions even if malformed data repeats the category and group',()=>{expect(productFamilies([{...a,division_slug:'beauty'},{...b,division_slug:'food'}]).length).toBe(2);});
});
