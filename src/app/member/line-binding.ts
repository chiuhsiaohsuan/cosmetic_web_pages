import { Component, inject, signal, OnInit } from '@angular/core';
import { dialogs } from '../shared/dialog';
import { HttpClient } from '@angular/common/http';
import { DatePipe } from '@angular/common';
import { environment } from '../../enviroments/enviroment';
interface BindingStatus { available: boolean; linked: boolean; synthetic_fixture?: boolean; notifications_enabled: boolean; consent_at: string|null; bound_at: string|null; blocked: boolean; sender_mode: string; friendship_confirmed_at?:string|null; current_friendship?:'unknown'|'not_friend'; }
@Component({
  selector:'app-line-binding',imports:[DatePipe],
  template:`<section aria-labelledby="line-heading">
    <h2 id="line-heading">LINE 綁定與出貨通知</h2>
    @if(loading()) { <p role="status">讀取 LINE 設定中…</p> }
    @if(busy()) { <p role="status">LINE 綁定或設定處理中，請勿重複操作。</p> }
    @if(message()) { <p role="status">{{ message() }}</p> }
    @if(error()) { <p class="error" role="alert">{{ error() }}</p><button type="button" (click)="load()" [disabled]="busy()" class="refresh-btn" aria-label="重新讀取" title="重新讀取">↻</button> }
    @if(status(); as s) {
      @if(!s.available) { <p>{{ s.linked ? '目前暫不開放新增 LINE 綁定，既有綁定仍保留。' : 'LINE 綁定尚未開放。' }}</p> }
      @if(s.sender_mode === 'mock') { <p class="notice">目前出貨通知為模擬模式，不會發送真實 LINE 訊息；LINE 綁定仍需本人授權。</p> }
      @if(s.synthetic_fixture) {
        <p>目前是副本的模擬 LINE 綁定，尚未連接你的真實 LINE。</p>
        <p>請先解除這筆模擬綁定，再由本人完成 LINE 授權。這不會刪除你的 LINE 帳號或官方帳號好友。</p>
        <button type="button" class="unlink" (click)="unlink()" [disabled]="busy()">解除模擬綁定</button>
      } @else if(s.linked) {
        <p>已綁定 LINE · {{ s.bound_at | date:'yyyy/MM/dd HH:mm' }}</p>
        <p>通知同意時間：{{ s.consent_at | date:'yyyy/MM/dd HH:mm' }}</p>
        @if(s.friendship_confirmed_at) { <p>曾於 {{ s.friendship_confirmed_at | date:'yyyy/MM/dd HH:mm' }} 確認為官方帳號好友；這不是目前仍為好友的即時保證。</p> }
        @else { <p>尚無好友查核紀錄，真實出貨通知尚不可用。既有 LINE 綁定仍保留。</p> }
        @if(!s.notifications_enabled) { <p>LINE 出貨通知已停用。</p> }
        @if(s.blocked) { <p>官方帳號已被封鎖，通知已停止。在 LINE 解除封鎖後，回到這裡勾選「接收出貨通知」即可恢復。</p> }
        <label><input type="checkbox" [checked]="s.notifications_enabled" [disabled]="busy() || s.blocked || (!s.notifications_enabled && !s.friendship_confirmed_at)" (change)="toggle($any($event.target).checked, $event)">接收出貨通知</label>
        <button type="button" class="unlink" (click)="unlink()" [disabled]="busy()">解除綁定</button>
      } @else if(s.available) {
        <p>尚未綁定 LINE。</p>
        <p>綁定後，使用 LINE 身分識別提供訂單出貨通知，包含訂單編號、宅配公司、託運單號與官網查詢連結。可隨時關閉通知或解除綁定。</p>
        <label><input type="checkbox" [checked]="consent()" (change)="consent.set($any($event.target).checked)" [disabled]="busy()">我同意綁定 LINE 並接收出貨通知</label>
        <button type="button" (click)="bind()" [disabled]="busy() || !consent()">{{busy() ? '處理中…' : '前往 LINE 驗證並綁定'}}</button>
      }
      <p class="hint">請將官方帳號加入好友並解除封鎖。綁定時會查核好友關係；綁定成功不代表一定能收到通知。綁定後也可從 LINE 官方帳號的會員專區直接登入（管理員除外）；已被受理的訊息無法撤回。</p>
    }
  </section>`,
  styles:[`section{padding:24px;border:1px solid #d9ded8;border-radius:12px;background:white;margin:24px 0;line-height:1.8;overflow-wrap:anywhere}h2{font-size:22px;color:#354439}label{display:flex;align-items:center;gap:10px;margin:14px 0}input{width:18px;height:18px;flex-shrink:0;accent-color:#23734b}button{padding:10px 18px;border:1px solid #23734b;background:#23734b;color:white;border-radius:6px;cursor:pointer;min-height:44px}button:disabled{opacity:.45;cursor:not-allowed}button:focus-visible,input:focus-visible{outline:2px solid #2563a6;outline-offset:3px}.unlink{background:white;color:#a1283b;border-color:#d8a9b2}.error{color:#a1283b}.hint,.notice{font-size:13px;color:#586253}@media(max-width:480px){section{padding:16px}button{max-width:100%}}`]
})
export class LineBinding implements OnInit {
  private readonly dialog = dialogs;
  private http=inject(HttpClient);private url=environment.apiUrl+'/line';
  status=signal<BindingStatus|null>(null);loading=signal(false);busy=signal(false);error=signal('');message=signal('');consent=signal(false);
  private returned=false;private callbackFailure='';
  ngOnInit(){
    const p=new URLSearchParams(window.location.search);
    const outcome=p.get('line');
    if(outcome&&['linked','friendship_failed','failed'].includes(outcome)){
      this.returned=outcome==='linked';
      this.callbackFailure=outcome==='friendship_failed'?'好友查核失敗，請加入官方帳號好友並解除封鎖後重新綁定。':outcome==='failed'?'LINE 授權未完成，請重新發起綁定。':'';
      p.delete('line');const q=p.toString();history.replaceState(history.state,'',window.location.pathname+(q?'?'+q:'')+window.location.hash);
    }
    this.load();
  }
  load(){this.loading.set(true);this.error.set(this.callbackFailure);this.callbackFailure='';this.http.get<BindingStatus>(this.url+'/status',{withCredentials:true}).subscribe({next:s=>{this.status.set(s);this.loading.set(false);if(this.returned){this.returned=false;if(s.linked&&s.friendship_confirmed_at)this.message.set('LINE 綁定完成');else this.error.set('LINE 綁定尚未完成或缺少好友確認，請重新操作。');}},error:()=>{this.loading.set(false);this.error.set('LINE 設定讀取失敗，請重試。');}});}
  bind(){if(this.busy()||!this.consent())return;this.busy.set(true);this.error.set('');this.http.post<{authorization_url:string}>(this.url+'/bind',{consent:true},{withCredentials:true}).subscribe({next:r=>{try{const u=new URL(r.authorization_url);if(u.origin!=='https://access.line.me'||u.pathname!=='/oauth2/v2.1/authorize'||u.username||u.password)throw Error();window.location.assign(u.href);}catch{this.busy.set(false);this.error.set('綁定網址無效');}},error:e=>{this.busy.set(false);this.error.set(e.error?.message||'無法開始綁定');}});}
  toggle(enabled:boolean,event:Event){(event.target as HTMLInputElement).checked=!!this.status()?.notifications_enabled;if(this.busy())return;this.mutate(this.http.put(this.url+'/notifications',{enabled},{withCredentials:true}));}
  async unlink(){if(this.busy()||!(await this.dialog.confirm('解除 LINE 綁定並取消尚未發送的出貨通知？',{okText:'解除綁定',danger:true})))return;this.mutate(this.http.delete(this.url+'/binding',{withCredentials:true}));}
  private mutate(request:import('rxjs').Observable<any>){this.busy.set(true);this.error.set('');this.message.set('');request.subscribe({next:r=>{this.busy.set(false);this.message.set(r.message);this.load();},error:e=>{this.busy.set(false);this.error.set(e.error?.message||'更新失敗，請重試');}});}
}
