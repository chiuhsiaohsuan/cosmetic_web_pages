import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter,ActivatedRoute,convertToParamMap } from '@angular/router';
import { AuthService } from '../services/auth';
import { PointsService } from '../services/points';
import { PointsPage } from './points';
import { RedemptionCheckout,RedemptionHistoryPage,RedemptionResultPage } from '../points-mall/redemption';
import { PointsMall,PointsMallDetail } from '../points-mall/points-mall';
describe('points UI identity boundary',()=>{
 let http:HttpTestingController,auth:AuthService;
 beforeEach(()=>{TestBed.configureTestingModule({providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([]),{provide:ActivatedRoute,useValue:{snapshot:{paramMap:convertToParamMap({productId:'7'}),queryParamMap:convertToParamMap({})}}}]});http=TestBed.inject(HttpTestingController);auth=TestBed.inject(AuthService);auth.setUser({id:1});});
 afterEach(()=>http.verify({ignoreCancelled:true}));
 it('same identity refresh keeps requests, account changes cancel outstanding sensitive reads',()=>{const api=TestBed.inject(PointsService);let seen=false;api.summary().subscribe(()=>seen=true);const req=http.expectOne(r=>r.url.endsWith('/summary'));auth.setUser({id:1});expect(req.cancelled).toBe(false);auth.setUser({id:2});expect(req.cancelled).toBe(true);expect(seen).toBe(false);});
 it('clears already loaded balance and cursors immediately on logout',()=>{const f=TestBed.createComponent(PointsPage);f.detectChanges();http.expectOne(r=>r.url.endsWith('/summary')).flush({available:99,pending:0,debt:0,expiring:{within30:0,within7:0,nextExpiryDate:null},lifetime:{redeemed:0,expired:0},expiredAwaitingWriteOff:0});http.expectOne(r=>r.url.endsWith('/expiring')).flush({items:[]});http.expectOne(r=>r.url.endsWith('/transactions')).flush({items:[],nextCursor:'123'});auth.clearLoginState();f.detectChanges();expect(f.componentInstance.summary().state).toBe('error');expect(f.componentInstance.next()).toBeNull();expect(f.nativeElement.textContent).not.toContain('99');});
 it('cancels order-detail read after committed lookup and never restores old account result',()=>{const f=TestBed.createComponent(RedemptionResultPage);f.detectChanges();f.componentInstance.key.set('original-key-123456');f.componentInstance.resolve();http.expectOne(r=>r.url.includes('/by-request/')).flush({status:'committed',result:{orderId:7}});const detail=http.expectOne(r=>r.url.endsWith('/orders/7'));auth.setUser({id:2});expect(detail.cancelled).toBe(true);expect(f.componentInstance.order()).toBeNull();expect(f.componentInstance.key()).toBe('');expect(f.componentInstance.busy()).toBe(false);http.expectNone(r=>r.method!=='GET');});
 it('clears checkout addresses/quote, history and personalized mall on switch',()=>{const checkout=TestBed.createComponent(RedemptionCheckout),history=TestBed.createComponent(RedemptionHistoryPage),mall=TestBed.createComponent(PointsMall),detail=TestBed.createComponent(PointsMallDetail);checkout.componentInstance.addressId.set('old-address');history.componentInstance.page.set({items:[],nextCursor:'old'});auth.setUser({id:2});expect(checkout.componentInstance.addressId()).toBe('');expect(checkout.componentInstance.quote()).toBeNull();expect(history.componentInstance.page()).toBeNull();expect(mall.componentInstance.failed()).toContain('登入身分已變更');expect(detail.componentInstance.failed()).toContain('登入身分已變更');});
});
