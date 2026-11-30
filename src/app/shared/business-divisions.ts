import { InjectionToken } from '@angular/core';
/** Only main.demo.ts provides true. URL/query/local storage cannot enable this capability. */
export const BUSINESS_DEMO = new InjectionToken<boolean>('BUSINESS_DEMO',{providedIn:'root',factory:()=>false});
export const BUSINESS_DIVISIONS = [
  {slug:'beauty',name:'美妝・保養・美容',adminName:'美妝美容',eyebrow:'BEAUTY & CARE',description:'保養品、美妝用品、美容療程及護理服務',intro:'從每日保養到細緻護理，探索照顧自己的方式。'},
  {slug:'food',name:'承檍食品',adminName:'承檍食品',eyebrow:'FOOD & WELLNESS',description:'糕點、伴手禮、一般食品及保健食品',intro:'分享日常的美好滋味，認識食品與營養的多元選擇。'},
  {slug:'agriculture',name:'承檍生技',adminName:'農業生技',eyebrow:'AGRICULTURE & LIFE',description:'蔬果、農產品及農業生技相關商品',intro:'從土地到生活，探索農業生技與季節的自然滋味。'},
] as const;
export function divisionFor(slug:string){return BUSINESS_DIVISIONS.find(d=>d.slug===slug);}
