import { catalogPrice, publicVariant } from './catalog-price';
/** Group only explicitly associated public products within the same category and business. */
export function variantInputError(v:any):string {
  if(!/^[-A-Za-z0-9_]{1,64}$/.test(v.product_code||''))return '請填寫商品編號：1–64 碼英文、數字、連字號或底線';
  if(v.variant_group&&!/^[-A-Za-z0-9_]{1,64}$/.test(v.variant_group))return '同款商品群組代碼格式不正確';
  if(Boolean(v.variant_group)!==Boolean(v.variant_label))return '同款商品群組與容量 / 規格名稱須一起填寫';
  if((v.variant_label||'').length>80||/[\u0000-\u001f\u007f]/.test(v.variant_label||''))return '容量 / 規格名稱格式不正確';
  return '';
}
export function variantKey(p: any): string | null {
  return typeof p?.variant_group === 'string' && p.variant_group.trim() && p.variant_label && p.category_id != null
    ? JSON.stringify([String(p.category_id), p.variant_group.trim().toUpperCase(),p.division_slug||null]) : null;
}
export function productFamilies(rows: any[]): any[] {
  const families=new Map<string,any[]>();
  for(const row of rows.filter(publicVariant)){const key=variantKey(row)??'id:'+row.id;const family=families.get(key)||[];family.push(row);families.set(key,family);}
  return [...families.values()].map(items=>{const price=catalogPrice(items);return {...(price?.basis||items[0]),variant_count:items.length,catalog_price:price?.summary||null};});
}
export function matchingVariants(product:any,rows:any[]):any[]{
  const key=variantKey(product);if(!key)return [product];
  return rows.filter(p=>variantKey(p)===key&&(!p.status||p.status==='active')&&(!p.catalog_visibility||p.catalog_visibility==='public')&&(!p.fulfillment_type||p.fulfillment_type==='physical'));
}
