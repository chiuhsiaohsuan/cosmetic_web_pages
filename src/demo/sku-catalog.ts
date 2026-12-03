import { Injectable, inject } from '@angular/core';
import { WebsiteDemoStore } from './website-backend';
import { FamilyDraft, SkuDemoPort } from '../app/shared/sku-demo-port';
import { variantKey } from '../app/shared/product-variants';
import { parseProductLayout, legacyProductLayout } from '../app/shared/product-content';
import { divisionFor } from '../app/shared/business-divisions';
@Injectable({providedIn:'root'})
export class DemoSkuCatalog implements SkuDemoPort {
  private w=inject(WebsiteDemoStore);
  currentScenario(){return this.w.skuScenario();}
  categories(division:string){if(this.w.role()!=='admin')throw Error('僅供合成管理員檢視');return this.w.categories().filter(c=>c.division_slug===division&&c.is_active&&(c.group_id==null||c.group_is_active)).map(c=>({id:c.id,name:(c.group_name?c.group_name+' / ':'')+c.name}));}
  private image(value:string){if(value&&!/^(demo-[\w-]+\.svg|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+)$/.test(value))throw Error('僅接受本機合成圖片或 PNG / JPEG / WebP 預覽');}
  private base(id:number){const p=this.w.products.find(p=>p.id===id&&p.catalog_visibility==='public');if(!p)throw Error('找不到合成商品');return p;}
  private family(base:any){const key=variantKey(base);return this.w.products.filter(p=>key?variantKey(p)===key:p.id===base.id);}
  private idle(ids:number[]){if(this.w.cart.some(c=>ids.includes(c.id))||this.w.cashOrders.some(o=>o.items.some((i:any)=>ids.includes(i.product_id))))throw Error('此規格已有模擬購物資料，請先重新開始整站展示再調整。');}
  load(id:number):FamilyDraft {
    if(this.w.role()!=='admin')throw Error('僅供合成管理員檢視');const base=this.base(id);
    return {id,isHot:!!base.isHot,name:base.name,description:base.description||'',image:base.family_image||base.image,contentLayout:parseProductLayout(base.content_layout)||legacyProductLayout(base),division:base.division_slug||'未歸屬',category:base.category,categoryId:base.category_id,detailImages:[...((base as any).demo_detail_images||[])],skus:this.family(base).map(p=>({id:p.id,code:p.product_code||'',label:p.variant_label||'標準規格',price:p.price,memberPrice:p.member_price??p.price,stock:p.stock,active:p.status==='active',image:p.variant_image||p.image||''}))};
  }
  save(draft:FamilyDraft){
    if(this.w.role()!=='admin')throw Error('僅供合成管理員操作');
    const creating=draft.id===0,category=creating?this.categories(draft.division).find(c=>c.id===draft.categoryId):null;
    if(creating&&(!divisionFor(draft.division)||!category))throw Error('請選擇該業務的有效商品分類');
    const base=creating?{id:0,division_slug:draft.division,category_id:category!.id,category:this.w.categoryRows.find(c=>c.id===category!.id)?.name,catalog_visibility:'public',fulfillment_type:'physical',isHot:0,demo_sale_blocked:true,demo_sale_reason:'新增合成商品，配送與銷售政策待確認'}:this.base(draft.id),family=creating?[]:this.family(base),ids=family.map(p=>p.id);this.idle(ids);
    if(!creating&&(draft.division!==base.division_slug||draft.categoryId!==undefined&&draft.categoryId!==base.category_id))throw Error('此處不能搬移既有商品的業務或分類');
    if(!draft.name.trim()||draft.name.trim().length>100||draft.description.length>3000||!draft.skus.length||draft.skus.length>30)throw Error('請確認商品名稱、介紹及規格數量（1–30）');
    const contentLayout=parseProductLayout(draft.contentLayout);if(!contentLayout)throw Error('商品展示內容格式不正確');
    this.image(draft.image);if(draft.detailImages){if(draft.detailImages.length>10)throw Error('介紹圖片最多10張');draft.detailImages.forEach(image=>this.image(image));}const seen=new Set<string>(),labels=new Set<string>(),existing=new Set<number>();let next=Math.max(...this.w.products.map(p=>p.id))+1;
    const group=('variant_group' in base&&base.variant_group)||'DEMO-FAMILY-'+(creating?next:base.id);
    const planned=draft.skus.map(s=>{
      const code=s.code.trim().toUpperCase(),label=s.label.trim();if(!/^[-A-Z0-9_]{1,64}$/.test(code)||!label||label.length>80||/[\u0000-\u001f\u007f]/.test(label))throw Error('請確認規格代碼及名稱');
      if(seen.has(code)||labels.has(label.toLowerCase())||this.w.products.some(p=>!ids.includes(p.id)&&p.product_code?.toUpperCase()===code))throw Error('規格代碼或名稱重複');seen.add(code);labels.add(label.toLowerCase());
      if(s.id!==null&&(!ids.includes(s.id)||existing.has(s.id)))throw Error('規格不屬於此商品');if(s.id!==null)existing.add(s.id);
      if(![s.price,s.memberPrice,s.stock].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647)||s.memberPrice>s.price||typeof s.active!=='boolean')throw Error('價格、會員價或庫存不正確');this.image(s.image);
      return {...base,...family.find(p=>p.id===s.id),id:s.id??next++,isHot:draft.isHot===undefined?base.isHot:(draft.isHot?1:0),name:draft.name.trim(),description:draft.description,content_layout:contentLayout,family_image:draft.image,variant_group:group,variant_label:label,product_code:code,price:s.price,member_price:s.memberPrice,stock:s.stock,status:s.active?'active':'inactive',variant_image:s.image||null,image:s.image||draft.image};
    });
    if(family.some(p=>!existing.has(p.id)))throw Error('既有規格不能刪除，請改為停用');
    // Atomic in-memory replacement only. No API, database, uploader or transaction delegation.
    if(draft.detailImages)planned.forEach(p=>(p as any).demo_detail_images=[...draft.detailImages!]);
    this.w.products=[...this.w.products.filter(p=>!ids.includes(p.id)),...planned];
    this.w.skuScenario.set('custom');
    return planned[0].id;
  }
  scenario(name:string){
    if(!['different','same','single','soldout','long','crossed','inactive','error'].includes(name))throw Error('未知展示情境');this.idle([901,902]);
    for(const id of [901,902]){const p=this.base(id);Object.assign(p,{variant_group:'CY-DEMO-SERUM',variant_label:id===901?'30ml':'200ml',price:id===901?1200:4800,member_price:id===901?1080:4320,stock:id===901?8:3,status:'active',image:id===901?'demo-serum-30.svg':'demo-serum-200.svg',demo_detail_error:false});}
    const a=this.base(901),b=this.base(902);
    if(name==='same')Object.assign(b,{price:a.price,member_price:a.member_price});
    if(name==='single')Object.assign(b,{variant_group:null,variant_label:null,status:'inactive'});
    if(name==='soldout')b.stock=0;if(name==='inactive')b.status='inactive';
    if(name==='long'){a.variant_label='30ml 輕巧隨行瓶・日常保養規格';b.variant_label='200ml 家庭分享補充組・含壓頭與外盒（合成長名稱展示）';}
    if(name==='crossed')b.member_price=900;
    if(name==='error'){a.demo_detail_error=true;b.demo_detail_error=true;}
    this.w.skuScenario.set(name);
  }
}
