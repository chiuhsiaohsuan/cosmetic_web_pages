import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { vi } from 'vitest';
import { MemberLayout, MEMBER_NAVIGATION } from './member-layout';
import { AuthService } from '../services/auth';
import { routes } from '../app.routes';
import { memberGuard, memberChangesGuard } from './member-guard';
import { adminGuard } from '../admin/guard';
import { memberReturnUrl } from '../services/member-return-url';
import { COMMERCE_RELEASE_UI } from '../commerce/commerce-features';

describe('shared member navigation and identity boundary',()=>{
 it('has one order entry and one booking entry with no duplicate payment menu',()=>{
  TestBed.configureTestingModule({providers:[provideRouter([]),{provide:COMMERCE_RELEASE_UI,useValue:true},{provide:AuthService,useValue:{loginStatus$:new BehaviorSubject(true),getUser:()=>({id:4})}}]});
  const p=TestBed.createComponent(MemberLayout).componentInstance;
  expect(p.items.filter(i=>i.url==='/orders').length).toBe(1);
  expect(p.items.filter(i=>i.url==='/member/booking').length).toBe(1);
  expect(p.items.some(i=>i.url==='/member/commerce')).toBe(false);
 });
 it('preserves every private URL, the profile leave guard and the separate admin guard',()=>{
  const front=routes[0].children!,shell=front.find(r=>r.path===''&&!!r.children)!;
  expect(shell.children!.filter(r=>!r.redirectTo).every(r=>r.canActivate?.includes(memberGuard))).toBe(true);
  expect(shell.children!.find(r=>r.path==='member/commerce')?.redirectTo).toBe('/orders');
  for(const path of ['member/profile','member/skin-records','member/notifications','member/points','member/points/redemptions','member/points/redemptions/result','orders','points-mall/:productId/confirm'])expect(shell.children!.find(r=>r.path===path)?.canActivate).toContain(memberGuard);
  expect(shell.children!.find(r=>r.path==='member/profile')?.canDeactivate).toContain(memberChangesGuard);
  expect(routes.find(r=>r.path==='admin')?.canActivate).toContain(adminGuard);expect(routes.find(r=>r.path==='admin')?.children?.some(r=>r.path==='orders')).toBe(true);
  expect(front.find(r=>r.path==='points-mall')?.canActivate).toBeUndefined();expect(front.find(r=>r.path==='points-mall/:productId')?.canActivate).toBeUndefined();
 });
 it('has one eight-item member navigation (我的優惠券, 推薦好友 and 我的收藏 included) without the public mall and clears private content on identity change',()=>{
  const logged=new BehaviorSubject(true);let user={id:1000};TestBed.configureTestingModule({providers:[provideRouter([]),{provide:AuthService,useValue:{loginStatus$:logged,getUser:()=>user}}]});
  const router=TestBed.inject(Router),navigate=vi.spyOn(router,'navigate').mockResolvedValue(true);const f=TestBed.createComponent(MemberLayout);f.detectChanges();
  expect(f.nativeElement.querySelectorAll('#member-navigation a').length).toBe(10);expect(MEMBER_NAVIGATION.some(n=>n.url==='/points-mall')).toBe(false);expect(f.componentInstance.visible()).toBe(true);
  user={id:2000};logged.next(true);f.detectChanges();expect(f.componentInstance.visible()).toBe(false);expect(f.nativeElement.querySelector('router-outlet')).toBeNull();expect(navigate).toHaveBeenCalledWith(['/login'],{queryParams:{returnUrl:'/member/profile'}});
 });
 it('only restores explicit local member destinations and safe detail parameters after login',()=>{
  for(const path of ['/orders','/member/booking','/liff/booking','/member/notifications','/member/points/redemptions','/points-mall/701/confirm'])expect(memberReturnUrl(path)).toBe(path);
  expect(memberReturnUrl('/orders?orderId=801&next=https://evil.invalid')).toBe('/orders?orderId=801');
  for(const path of ['//evil.invalid','https://evil.invalid','/admin/orders','/\\evil.invalid','/points-mall/0/confirm'])expect(memberReturnUrl(path)).toBeNull();
 });
 it('clears private content on logout without competing with the existing public navigation',async()=>{
  const logged=new BehaviorSubject(true);TestBed.configureTestingModule({providers:[provideRouter([]),{provide:AuthService,useValue:{loginStatus$:logged,getUser:()=>({id:1000})}}]});
  const router=TestBed.inject(Router),navigate=vi.spyOn(router,'navigate').mockResolvedValue(true);vi.spyOn(router,'getCurrentNavigation').mockReturnValue({extractedUrl:router.parseUrl('/')} as any);
  const f=TestBed.createComponent(MemberLayout);f.detectChanges();logged.next(false);f.detectChanges();await Promise.resolve();expect(f.componentInstance.visible()).toBe(false);expect(navigate).not.toHaveBeenCalled();
 });
});
