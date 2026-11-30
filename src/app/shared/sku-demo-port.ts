import { InjectionToken } from '@angular/core';
import { ProductLayout } from './product-content';
export interface SkuDraft {id:number|null;code:string;label:string;price:number;memberPrice:number;stock:number;active:boolean;image:string;}
export interface FamilyDraft {id:number;name:string;description:string;image:string;contentLayout:ProductLayout;division:string;category:string;categoryId?:number;skus:SkuDraft[];detailImages?:string[];isHot?:boolean;}
export interface SkuDemoPort {
  load(id:number):FamilyDraft;
  save(draft:FamilyDraft):number;
  categories(division:string):{id:number;name:string}[];
  scenario(name:string):void;
  currentScenario?():string;
}
/** No production implementation. The admin editor cannot call a real API. */
export const SKU_DEMO_PORT=new InjectionToken<SkuDemoPort|null>('SKU_DEMO_PORT',{providedIn:'root',factory:()=>null});
