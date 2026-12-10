import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { CommerceAdminApi, CommerceHealth, CommerceNotification, commerceMessage } from './commerce-admin-api';
import { lineQuotaText } from './commerce-health';

const KIND: Record<string, string> = {
  order_created: '訂單成立', payment_confirmed: '確認收款', shipment_dispatched: '已出貨', shipment_updated: '配送資料更新',
  order_cancelled: '訂單取消', points_pending: '點數待生效', points_available: '點數生效', points_expiring_30: '點數 30 天內到期',
  points_expiring_7: '點數 7 天內到期', points_recovered: '點數回收', email_changed: '信箱變更', appointment_confirmed: '預約確認',
  appointment_cancelled: '預約取消', appointment_reminder: '預約提醒', refund_requested: '退款申請', refund_approved: '退款完成',
  refund_rejected: '退款拒絕', redemption_dispatched: '兌換商品出貨', redemption_updated: '兌換配送更新',
  redemption_store_closed: '兌換門市關轉', pickup_store_closed: '訂單門市關轉', review_approved: '評論心得已公開', review_rejected: '評論心得未通過', review_hidden: '評論心得已隱藏', coupon_issued: '發放優惠券', coupon_expiring: '優惠券到期提醒',
};
const STATUS: Record<string, string> = { pending: '等待寄送', processing: '寄送中', sent: '已寄出', mock_sent: '已寄出（測試）', suppressed: '不需寄送', unknown: '結果未確認', failed: '寄送失敗' };

/** In-app delivery and LINE delivery are independent channels. */
@Component({
  selector: 'app-admin-notifications',
  imports: [DatePipe],
  template: `
    <section class="admin-workspace commerce-admin">
      <header class="page-header"><div><h1>通知紀錄</h1></div>
        <button type="button" class="secondary admin-action-refresh" (click)="load()" [disabled]="loading()">重新整理</button></header>
      @if (error()) { <p class="admin-notice error" role="alert">{{ error() }}</p> }
      <section class="admin-list-card">
        <header class="admin-list-header"><h2>寄給會員的通知</h2>@if (!loading()) { <span>站內通知顯示在會員中心的鈴鐺；{{ lineText() }} · 共 {{ items().length }} 筆</span> }</header>
        @if (loading()) { <p class="empty" role="status">正在載入…</p> }
        @else if (!items().length) { <p class="empty">目前沒有通知紀錄。</p> }
        @else {
          <div class="notification-scroll" tabindex="0" role="region" aria-label="通知紀錄，可左右捲動"><table class="log">
            <thead><tr><th>時間</th><th>通知</th><th>會員</th><th>相關訂單</th><th>站內通知</th><th>LINE 推播</th></tr></thead>
            <tbody>
              @for (n of items(); track n.id) {
                <tr><td class="when">{{ n.not_before | date:'yyyy/MM/dd HH:mm':'+0800' }}</td><td class="what">{{ kind(n) }}</td><td>會員 #{{ $any(n).user_id }}</td><td>{{ n.order_id ? '#' + n.order_id : '—' }}</td>
                  <td><span class="state" [attr.data-state]="n.inAppDelivered === true ? 'sent' : 'missing'">{{ n.inAppDelivered === true ? '已送達' : '未查到紀錄' }}</span></td>
                  <td><span class="state" [attr.data-state]="n.status">{{ status(n) }}</span></td></tr>
              }
            </tbody>
          </table></div>
        }
      </section>
    </section>`,
  styleUrl: './commerce-admin.css',
  styles: [`.notification-scroll{overflow-x:auto;max-width:100%}.log{width:100%;min-width:620px;border-collapse:collapse;font-size:14px}.log th,.log td{padding:10px 20px;text-align:left;border-top:1px solid #e3e8e4}
    .log th{font-weight:500;color:#59655d;border-top:0;background:#f4f6f2}.log td{vertical-align:middle}.log .when{color:#59655d;white-space:nowrap}.log .what{font-weight:500}.state[data-state=missing]{background:#fbf3e3;color:#7a5a14}.state{padding:2px 10px;border-radius:999px;background:#eef0ec;font-size:12px}
    .state[data-state=sent]{background:#e3efe4;color:#2f6b43}.state[data-state=failed]{background:#f6ebe9;color:#8b3d35}`],
})
export class AdminNotifications {
  private readonly api = inject(CommerceAdminApi);
  readonly items = signal<CommerceNotification[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly health = signal<CommerceHealth | null>(null);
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
  async load() {
    this.loading.set(true); this.error.set('');
    this.api.health().then((h) => this.health.set(h), () => undefined);
    try { this.items.set(await this.api.notifications()); }
    catch (e) { this.error.set(commerceMessage(e, '通知紀錄讀取失敗。')); }
    finally { this.loading.set(false); }
  }
}
