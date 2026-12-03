import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { PointsMallDetail } from './points-mall';
import { PointsService } from '../services/points';
import { POINTS_MALL_SHIPPING_UI, PointsMallShippingApi } from '../services/points-mall-shipping';

describe('商城詳情的新配送入口（離線）',()=>{
 const detail={item:{productId:'12',name:'合成禮盒',pointsCost:100,perOrderLimit:1,inStock:true,
  shipping:{mode:'fixed',fee:60},eligibility:{canRedeem:false,reason:'REDEMPTION_NOT_OPEN'}},member:{status:'ok',available:200}};
 function page(enabled:boolean,readEnabled=false,broken=false){
  let calls=0,identity=()=>{};
  TestBed.configureTestingModule({imports:[PointsMallDetail],providers:[provideRouter([]),
   {provide:ActivatedRoute,useValue:{snapshot:{paramMap:convertToParamMap({productId:'12'})}}},
   {provide:PointsService,useValue:{watchIdentity:(callback:()=>void)=>identity=callback,mallItem:()=>of(detail)}},
   {provide:POINTS_MALL_SHIPPING_UI,useValue:enabled},
   {provide:PointsMallShippingApi,useValue:{capabilities:()=>{calls++;return broken?throwError(()=>Error('offline')):of({readEnabled});}}},
  ]});
  const f=TestBed.createComponent(PointsMallDetail);f.detectChanges();return {f,calls:()=>calls,identity:()=>identity()};
 }
 it('預設關閉時不查詢新 API，也不顯示可兌換入口',()=>{
  const {f,calls}=page(false);expect(calls()).toBe(0);expect(f.componentInstance.shippingReady()).toBe(false);
  expect(f.nativeElement.textContent).toContain('配送確認功能尚未開放');
 });
 it('開關及後端讀取能力均通過才顯示已確認的運費政策',()=>{
  const {f}=page(true,true);const text=f.nativeElement.textContent;
  expect(text).toContain('宅配通 125 元、郵局 80 元、7-11 / 全家 60 元');
  expect(text).toContain('選擇配送並確認點數');expect(text).toContain('不提供寬限期');
  expect(text).not.toContain('付款方式尚未決定');
 });
 it('後端尚未開放時維持僅供瀏覽',()=>{const {f}=page(true,false);expect(f.componentInstance.shippingReady()).toBe(false);});
 it('能力查詢失敗不會開啟入口',()=>{const {f}=page(true,true,true);expect(f.componentInstance.shippingReady()).toBe(false);});
 it('登入身分改變即清除商品與配送能力',()=>{
  const {f,identity}=page(true,true);identity();f.detectChanges();
  expect(f.componentInstance.shippingReady()).toBe(false);expect(f.componentInstance.detail()).toBeNull();
 });
});
