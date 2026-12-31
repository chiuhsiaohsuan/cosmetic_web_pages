import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CommerceAdminApi, CommerceHealth, CommerceNotification, NotificationFilter, commerceMessage } from './commerce-admin-api';
import { lineQuotaText } from './commerce-health';

import { OrderNoPipe } from '../../shared/order-no';
const KIND: Record<string, string> = {
  order_created: '訂單成立', payment_confirmed: '確認收款', shipment_dispatched: '已出貨', shipment_updated: '配送資料更新',
  order_cancelled: '訂單取消', points_pending: '點數待生效', points_available: '點數生效', points_expiring_30: '點數 30 天內到期',
  points_expiring_7: '點數 7 天內到期', points_recovered: '點數回收', email_changed: '信箱變更', appointment_confirmed: '預約確認',
  appointment_cancelled: '預約取消', appointment_reminder: '預約提醒', refund_requested: '退款申請', refund_approved: '退款完成',
  refund_rejected: '退款拒絕', redemption_dispatched: '兌換商品出貨', redemption_updated: '兌換配送更新',
  redemption_store_closed: '兌換門市關轉', pickup_store_closed: '訂單門市關轉', review_approved: '評論心得已公開', review_rejected: '評論心得未通過', review_hidden: '評論心得已隱藏', review_invite: '評論邀請', points_reward: '獎勵點數', coupon_issued: '發放優惠券', coupon_expiring: '優惠券到期提醒', payment_due_soon: '匯款期限提醒', restock_available: '到貨通知', cart_reminder: '購物車遺留提醒', exchange_requested: '換貨申請', exchange_approved: '換貨核准', exchange_rejected: '換貨未核准', exchange_completed: '換貨已寄出', chat_reply: '客服回覆', price_drop: '收藏降價', tier_upgraded: '會員等級提升', tier_renewed: '會員等級續保', tier_downgraded: '會員等級調整', tier_expiring: '會員等級即將重新評估', package_sessions_left: '包堂剩餘堂數提醒', service_revisit: '療程回訪提醒', survey_invite: '問卷邀請', stored_value_added: '儲值金入帳', stored_value_withdrawn: '儲值金退還',
};
const STATUS: Record<string, string> = { pending: '等待寄送', processing: '寄送中', sent: '已寄出', mock_sent: '已寄出（測試）', suppressed: '不需寄送', unknown: '結果未確認', failed: '寄送失敗' };

const LINE_FILTER: { id: NonNullable<NotificationFilter['line']>; label: string }[] = [
  { id: '', label: '全部' }, { id: 'problem', label: '寄送失敗或未確認' }, { id: 'waiting', label: '等待寄送' }, { id: 'sent', label: '已寄出' }, { id: 'suppressed', label: '不需寄送 / 不推播' },
];
const blank = (): NotificationFilter => ({ member: '', order: '', kind: '', from: '', to: '', line: '' });

/** In-app delivery and LINE delivery are independent channels. 50 rows at a time, newest first, with filters. */
@Component({
  selector: 'app-admin-notifications',
  imports: [OrderNoPipe, DatePipe, FormsModule],
  template: `
    <section class="admin-workspace commerce-admin">
      <header class="page-header"><div><h1>通知紀錄</h1></div>
        <button type="button" class="refresh-btn secondary admin-action-refresh" (click)="load()" [disabled]="loading()" aria-label="重新整理" title="重新整理">↻</button></header>
      @if (error()) { <p class="admin-notice error" role="alert">{{ error() }}</p> }
      <form class="note-filters" (ngSubmit)="search()" aria-label="篩選通知紀錄">
        <label>會員<input name="member" [(ngModel)]="draft.member" maxlength="254" placeholder="Email 或會員編號，例如 CY260001" /></label>
        <label>訂單編號<input name="order" [(ngModel)]="draft.order" maxlength="21" autocomplete="off" placeholder="例如 261217K7Q4M2" /></label>
        <label>通知種類<select name="kind" [(ngModel)]="draft.kind"><option value="">全部</option>@for (k of kinds; track k[0]) {<option [value]="k[0]">{{ k[1] }}</option>}</select></label>
        <label>LINE 推播<select name="line" [(ngModel)]="draft.line">@for (l of lineFilters; track l.id) {<option [value]="l.id">{{ l.label }}</option>}</select></label>
        <fieldset class="period"><legend>期間（台北）</legend>
          <input type="date" name="from" [(ngModel)]="draft.from" aria-label="開始日期" /><span aria-hidden="true">～</span><input type="date" name="to" [(ngModel)]="draft.to" aria-label="結束日期" />
        </fieldset>
        <div class="note-actions">
          <button type="submit" [disabled]="loading()">搜尋</button>
          @if (filtered()) { <button type="button" class="secondary" (click)="clear()" [disabled]="loading()">清除條件</button> }
        </div>
      </form>
      <section class="admin-list-card">
        <header class="admin-list-header"><h2>寄給會員的通知</h2>@if (!loading()) { <span>站內通知顯示在會員中心的鈴鐺；{{ lineText() }} · 已顯示 {{ items().length }} 筆{{ nextBefore() ? '，還有更早的紀錄' : '' }}</span> }</header>
        @if (loading()) { <p class="empty" role="status">正在載入…</p> }
        @else if (!items().length) { <p class="empty">{{ filtered() ? '沒有符合條件的通知。' : '目前沒有通知紀錄。' }}</p> }
        @else {
          <div class="notification-scroll" tabindex="0" role="region" aria-label="通知紀錄，可左右捲動"><table class="log">
            <thead><tr><th>時間</th><th>通知</th><th>會員</th><th>相關訂單</th><th>站內通知</th><th>LINE 推播</th></tr></thead>
            <tbody>
              @for (n of items(); track n.id) {
                <tr><td class="when">{{ n.not_before | date:'yyyy/MM/dd HH:mm':'+0800' }}</td><td class="what">{{ kind(n) }}</td>
                  <td><span class="pick"><button type="button" class="link" (click)="only('member', $any(n).memberNo || $any(n).user_id)" title="只看這位會員的通知">{{ $any(n).memberNo || '會員 #' + $any(n).user_id }}</button></span></td>
                  <td>@if (n.order_id) {<span class="pick"><button type="button" class="link" (click)="only('order', n.order_id)" title="只看這筆訂單的通知">{{ n | orderNo }}</button></span>} @else {—}</td>
                  <td><span class="state" [attr.data-state]="n.inAppDelivered === true ? 'sent' : 'missing'">{{ n.inAppDelivered === true ? '已送達' : '未查到紀錄' }}</span></td>
                  <td><span class="state" [attr.data-state]="n.status">{{ status(n) }}</span></td></tr>
              }
            </tbody>
          </table></div>
          @if (nextBefore()) { <div class="more"><button type="button" class="secondary" (click)="more()" [disabled]="loadingMore()">{{ loadingMore() ? '載入中…' : '載入更多' }}</button></div> }
        }
      </section>
    </section>`,
  styleUrl: './commerce-admin.css',
  styles: [`.notification-scroll{overflow-x:auto;max-width:100%}.log{width:100%;min-width:620px;border-collapse:collapse;font-size:14px}.log th,.log td{padding:10px 20px;text-align:left;border-top:1px solid #e3e8e4}
    .log th{font-weight:500;color:#59655d;border-top:0;background:#f4f6f2}.log td{vertical-align:middle}.log .when{color:#59655d;white-space:nowrap}.log .what{font-weight:500}.state[data-state=missing]{background:#fbf3e3;color:#7a5a14}.state{padding:2px 10px;border-radius:999px;background:#eef0ec;font-size:12px}
    .state[data-state=sent]{background:#e3efe4;color:#2f6b43}.state[data-state=failed],.state[data-state=unknown]{background:#f6ebe9;color:#8b3d35}
    .note-filters{display:flex;flex-wrap:wrap;gap:12px 16px;align-items:end;margin:0 0 18px;padding:18px 20px;border:1px solid #e3e8e4;border-radius:14px;background:#fff}
    .note-filters label{display:grid;gap:6px;flex:1 1 150px;color:#59655d;font-size:13px}.note-filters label:first-child{flex-basis:220px}
    .period{display:grid;grid-template-columns:1fr auto 1fr;gap:6px;align-items:center;flex:2 1 300px;margin:0;padding:0;border:0;min-width:0}.period legend{padding:0;margin-bottom:6px;color:#59655d;font-size:13px}.period span{color:#8b948e}.note-filters input,.note-filters select{box-sizing:border-box;width:100%;min-height:40px;padding:6px 10px;border:1px solid #cfd8ca;border-radius:8px;font:inherit;font-size:14px;color:#263c34;background:#fff}
    .note-actions{display:flex;gap:8px;flex-wrap:wrap}.more{display:flex;justify-content:center;padding:16px}
    .pick button.link{padding:0!important;min-height:0!important;border:0!important;background:none!important;color:#2f5a3c!important;font:inherit!important;text-decoration:underline;text-underline-offset:3px;cursor:pointer}`],
})
export class AdminNotifications {
  private readonly api = inject(CommerceAdminApi);
  readonly kinds = Object.entries(KIND);
  readonly lineFilters = LINE_FILTER;
  readonly items = signal<CommerceNotification[]>([]);
  readonly nextBefore = signal<string | null>(null);
  readonly loading = signal(true);
  readonly loadingMore = signal(false);
  readonly error = signal('');
  readonly health = signal<CommerceHealth | null>(null);
  /** The form; applied holds what the list shows (paging keeps it even if the form is edited meanwhile). */
  draft: NotificationFilter = blank();
  private applied: NotificationFilter = blank();
  readonly filtered = signal(false);
  lineText() {
    const line = this.health()?.line ?? { enabled: this.items()[0]?.lineEnabled === true };
    if (!line.enabled) return 'LINE 推播目前未啟用';
    const quota = lineQuotaText(line);
    return 'LINE 推播已啟用' + (quota ? '（' + quota + '）' : '');
  }
  kind(n: CommerceNotification) { return KIND[n.kind] ?? n.kind; }
  status(n: CommerceNotification) {
    if (n.lineEnabled === false && n.status === 'pending') return '未啟用';
    // Kinds left out of LINE push (to save the monthly quota) are still shown in the member's in-app list.
    if (n.lineKind === false && ['pending', 'suppressed'].includes(n.status)) return '不推播';
    return STATUS[n.status] ?? n.status;
  }
  async ngOnInit() { await this.load(); }
  search() { this.applied = { ...this.draft }; return this.load(); }
  clear() { this.draft = blank(); return this.search(); }
  /** 會員 # / 訂單 # in a row: show only that member's or order's notifications. */
  only(field: 'member' | 'order', value: string | number) { this.draft = { ...blank(), [field]: String(value) }; return this.search(); }
  async load() {
    this.loading.set(true); this.error.set('');
    this.filtered.set(Object.values(this.applied).some((v) => !!v));
    this.api.health().then((h) => this.health.set(h), () => undefined);
    try { const r = await this.api.notifications(this.applied); this.items.set(r.items); this.nextBefore.set(r.nextBefore ?? null); }
    catch (e) { this.items.set([]); this.nextBefore.set(null); this.error.set(commerceMessage(e, '通知紀錄讀取失敗。')); }
    finally { this.loading.set(false); }
  }
  async more() {
    const before = this.nextBefore();
    if (!before || this.loadingMore()) return;
    this.loadingMore.set(true); this.error.set('');
    try { const r = await this.api.notifications({ ...this.applied, before }); this.items.update((list) => [...list, ...r.items]); this.nextBefore.set(r.nextBefore ?? null); }
    catch (e) { this.error.set(commerceMessage(e, '通知紀錄讀取失敗。')); }
    finally { this.loadingMore.set(false); }
  }
}
