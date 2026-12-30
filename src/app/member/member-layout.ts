import { Component, DestroyRef, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet, NavigationEnd } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { distinctUntilChanged, filter, map } from 'rxjs';
import { AuthService } from '../services/auth';
import { COMMERCE_RELEASE_UI } from '../commerce/commerce-features';

export const MEMBER_NAVIGATION = [
  {url:'/member/profile',label:'個人資料',description:'帳號與收件設定',icon:'M4 20v-2a8 8 0 0 1 16 0v2 M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8'},
  {url:'/orders',label:'我的訂單',description:'購物與配送紀錄',icon:'M6 3h12v18l-3-2-3 2-3-2-3 2V3 M9 7h6 M9 11h6'},
  {url:'/member/skin-records',label:'肌膚檢測紀錄',description:'了解每一次變化',icon:'M12 3C8 8 5 11 5 15a7 7 0 0 0 14 0c0-4-3-7-7-12Z M9 16a3 3 0 0 0 3 3'},
  {url:'/member/points',label:'我的點數',description:'回饋、效期與使用紀錄',icon:'M12 3 15 9l6 1-4.5 4.5 1 6.5L12 18l-5.5 3 1-6.5L3 10l6-1 3-6Z'},
  {url:'/member/tier',label:'會員等級',description:'等級權益與升級進度',icon:'M6 3h12l3 6-9 12L3 9l3-6Z M3 9h18 M9 3l3 6 3-6'},
  {url:'/member/coupons',label:'我的優惠券',description:'生日券、首購券與會員優惠',icon:'M3 7h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4Z M15 7v12'},
  {url:'/member/stored-value',label:'我的儲值金',description:'儲值享優惠，支付療程費用',icon:'M3 7h18v12H3z M3 11h18 M7 15h4'},
  {url:'/member/referral',label:'推薦好友',description:'分享推薦碼，好友與您都有優惠',icon:'M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M2 20a6 6 0 0 1 12 0 M14 14.5A6 6 0 0 1 22 20'},
  {url:'/member/favorites',label:'我的收藏',description:'喜歡的商品都在這裡',icon:'M12 20.5 4.6 13.3a4.8 4.8 0 0 1 0-6.8 4.7 4.7 0 0 1 6.7 0l.7.7.7-.7a4.7 4.7 0 0 1 6.7 0 4.8 4.8 0 0 1 0 6.8Z'},
  {url:'/member/surveys',label:'問卷',description:'分享體驗與心得，幫助我們更好',icon:'M8 4h8v3H8z M6 5H5v16h14V5h-1 M8 12l2 2 4-4 M8 17h8'},
  {url:'/member/notifications',label:'通知中心',description:'重要消息，安心掌握',icon:'M6 9a6 6 0 0 1 12 0c0 6 3 6 3 8H3c0-2 3-2 3-8 M10 21h4'},
];

// Pages inside the member layout that are not sidebar entries.
const POINTS_MALL_PAGE={url:'/points-mall',label:'點數商城',description:'以點數兌換商品',icon:''};

@Component({selector:'app-member-layout',imports:[RouterOutlet,RouterLink,RouterLinkActive],host:{class:'member-surface'},template:`
 @if(guest()){
 <div class="member-shell guest-shell"><div class="member-workspace">
  <p class="guest-banner" role="note">您正以<strong>訪客身分</strong>查看訂單。日後可用確認信中的「查看訂單與回報匯款」連結回到這裡。<a routerLink="/register">加入會員</a>，下次購物享會員價與點數回饋。</p>
  @if(visible()){<router-outlet />}@else{<div class="member-state" role="status">登入身分已變更，正在重新確認。</div>}
 </div></div>
 } @else {
 <div class="member-shell">
  <aside class="member-sidebar" aria-label="會員中心導覽">
   <a class="member-brand" routerLink="/member/profile"><span>YOUR PERSONAL SPACE</span><strong>會員中心</strong></a>
   <button class="member-menu-toggle" aria-label="會員中心選單" type="button" (click)="expanded.set(!expanded())" [attr.aria-expanded]="expanded()" aria-controls="member-navigation"><span>{{current().label}}</span><span aria-hidden="true">{{expanded()?'−':'＋'}}</span></button>
   <nav id="member-navigation" [class.mobile-expanded]="expanded()" aria-label="會員功能">@for(item of items;track item.url){<a [routerLink]="item.url" routerLinkActive="active" [routerLinkActiveOptions]="{paths:item.url==='/member/points'||item.url==='/points-mall'?'subset':'exact',queryParams:'ignored',fragment:'ignored',matrixParams:'ignored'}" ariaCurrentWhenActive="page" (click)="expanded.set(false)"><svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="item.icon" /></svg><span>{{item.label}}<small>{{item.description}}</small></span><span class="member-nav-arrow" aria-hidden="true">›</span></a>}</nav>
   <p class="member-sidebar-note">每一次照顧，<br>都是為自己留下的美好。</p>
  </aside>
  <div class="member-workspace"><nav class="member-breadcrumb" aria-label="麵包屑"><a routerLink="/">首頁</a><span aria-hidden="true">/</span><a routerLink="/member/profile">會員中心</a><span aria-hidden="true">/</span><span aria-current="page">{{current().label}}</span></nav>
   @if(visible()){<router-outlet />}@else{<div class="member-state" role="status">登入身分已變更，正在重新確認會員資料。</div>}
  </div>
 </div>
 }`,styles:[`.guest-shell{display:block;max-width:1200px}.guest-banner{margin:8px 0 24px;padding:14px 18px;border:1px solid #d6dfcf;border-radius:12px;background:#f4f7f0;color:#3d4a3a;font-size:14px;line-height:1.7}.guest-banner a{margin-left:4px;color:#2f5a3f;font-weight:600}`]})
export class MemberLayout {
 private router=inject(Router);private auth=inject(AuthService);private destroy=inject(DestroyRef);
 items=inject(COMMERCE_RELEASE_UI)?[MEMBER_NAVIGATION[0],{...MEMBER_NAVIGATION[1],description:'付款、退款與配送紀錄'},{url:'/member/booking',label:'我的療程',description:'已購療程、預約與進度',icon:'M4 5h16v15H4z M8 3v4 M16 3v4 M4 10h16'},...MEMBER_NAVIGATION.slice(2)]:MEMBER_NAVIGATION;expanded=signal(false);visible=signal(true);guest=signal(false);current=signal(MEMBER_NAVIGATION[0]);
 constructor(){
  this.update();this.router.events.pipe(filter(e=>e instanceof NavigationEnd),takeUntilDestroyed(this.destroy)).subscribe(()=>{this.update();this.expanded.set(false);});
  const owner=String(this.auth.getUser()?.id??'');this.guest.set(this.auth.getUser()?.role==='guest');
  this.auth.loginStatus$.pipe(map(logged=>logged?String(this.auth.getUser()?.id??''):''),distinctUntilChanged(),takeUntilDestroyed(this.destroy)).subscribe(id=>{
   if(id===owner)return;
   this.visible.set(false);
   if(id){this.requireLogin();return;}
   // Let the existing logout action finish its public navigation; do not replace
   // a pending homepage/login navigation with a second competing navigation.
   queueMicrotask(()=>{
    if(this.destroy.destroyed)return;
    const navigation=this.router.getCurrentNavigation();
    const destination=navigation?.extractedUrl.toString();
    if(!destination||/^\/(member(?:\/|$)|orders(?:[/?#]|$)|points-mall\/\d+\/confirm)/.test(destination))this.requireLogin();
   });
  });
 }
 private requireLogin(){this.router.navigate(['/login'],{queryParams:{returnUrl:'/member/profile'}});}
 private update(){const raw=this.router.url.split(/[?#]/)[0],path=raw==='/member/commerce'?'/orders':raw;this.current.set(this.items.find(i=>path===i.url||(i.url==='/member/points'&&path.startsWith(i.url+'/')))||(path.startsWith('/points-mall')?POINTS_MALL_PAGE:this.items[0]));}
}
