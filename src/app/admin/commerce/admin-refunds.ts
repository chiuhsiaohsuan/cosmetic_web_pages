import { fadingNotice } from '../admin-notice';
import { Component, computed, inject, signal } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { DatePipe, DecimalPipe } from '@angular/common';
import { CommerceAdminApi, CommerceOrderDetail, CommerceRefund, commerceMessage } from './commerce-admin-api';
import { EcpayPayment, EcpayPaymentApi } from '../../services/ecpay-payment';

import { OrderNoPipe, orderRef, orderRefs } from '../../shared/order-no';
/** How the refunded order was paid: where the money goes back (綠界退刷 or a transfer) and, for 合併付款, how much of it. */
export interface RefundSource { detail: CommerceOrderDetail; online: EcpayPayment | null }

const STATUS: Record<string, string> = { requested: '待審核', approved: '已退款', rejected: '已拒絕', processing: '處理中' };

/** Refund requests: approve after the money has actually been returned, or reject. */
@Component({
  selector: 'app-admin-refunds',
  imports: [OrderNoPipe, FormsModule, DatePipe, DecimalPipe],
  templateUrl: './admin-refunds.html',
  styleUrl: './commerce-admin.css',
})
export class AdminRefunds {
  private readonly dialog = dialogs;
  private readonly api = inject(CommerceAdminApi);
  readonly refunds = signal<CommerceRefund[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = fadingNotice();
  readonly showDone = signal(false);
  /** 信用卡刷退 through 綠界 is switched on (server environment and schema 069). */
  readonly cardRefundOn = signal(false);
  readonly openId = signal<string | null>(null);
  reference = '';
  readonly pending = computed(() => this.refunds().filter((r) => r.status === 'requested'));
  readonly done = computed(() => this.refunds().filter((r) => r.status !== 'requested'));
  readonly rows = computed(() => this.showDone() ? this.done() : this.pending());
  statusLabel(r: CommerceRefund) { return STATUS[r.status] ?? r.status; }
  total(r: CommerceRefund) { return Number(r.goods_amount) + Number(r.shipping_amount); }

  async ngOnInit() { await this.load(); }
  /** keepMessages: reload after an action without hiding its error or notice. */
  async load(keepMessages = false) {
    this.loading.set(true); if (!keepMessages) this.error.set('');
    try { const r = await this.api.refundList(); this.refunds.set(r.items); this.cardRefundOn.set(!!r.cardRefund); }
    catch (e) { this.error.set(commerceMessage(e, '退款資料讀取失敗，請重新整理頁面。')); }
    finally { this.loading.set(false); }
  }
  toggle(r: CommerceRefund) {
    this.openId.set(this.openId() === r.id ? null : r.id); this.reference = ''; this.error.set(''); this.source.set(null);
    if (this.openId() === r.id && r.order_id) void this.loadSource(r.id, r.order_id);
  }

  // ---------- 付款來源 ----------
  private readonly ecpay = inject(EcpayPaymentApi);
  readonly source = signal<RefundSource | null>(null);
  readonly sourceFailed = signal(false);
  private async loadSource(refundId: string, orderId: string) {
    this.sourceFailed.set(false);
    try {
      const [detail, online] = await Promise.all([this.api.order(orderId), this.ecpay.forOrder(orderId).catch(() => [] as EcpayPayment[])]);
      if (this.openId() === refundId) this.source.set({ detail, online: online.find((p) => p.status === 'paid') ?? null });
    } catch { if (this.openId() === refundId) this.sourceFailed.set(true); }
  }
  /** A card payment is refunded in ECPay's back office (partly when it covered other orders too). */
  card(s: RefundSource | null) { return s?.online?.method === 'Credit'; }
  groupOthers(s: RefundSource) {
    const g = s.detail.payment_group;
    return g ? orderRefs(g, 'orderIds', s.detail.order.order_id).join('、') : '';
  }

  async approve(r: CommerceRefund) {
    if (!this.reference.trim()) { this.error.set('請填寫退款憑證或轉帳參考號碼，方便日後查帳。'); return; }
    await this.run(() => this.api.decideRefund(r.id, true, this.reference.trim()), `退款 #${r.id} 已登錄完成，相關點數已回收。`);
  }
  /** 線上刷退 is offered for a card payment, unless an earlier attempt got no answer (settled by hand then). */
  canCardRefund(r: CommerceRefund) { return this.cardRefundOn() && this.card(this.source()) && r.card_refund?.status !== 'sending'; }
  /** Less than the card payment: ECPay can refund part of it only after it closed the trade (the evening of the payment day). */
  partOfCard(r: CommerceRefund) { const p = this.source()?.online; return !!p && this.total(r) < p.amount; }
  /** 明天 for tomorrow (Taipei), else MM/DD 起. */
  dayLabel(day: string) {
    const tomorrow = new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10);
    return day === tomorrow ? '明天' : day.slice(5).replace('-', '/') + ' 起';
  }
  async cardRefund(r: CommerceRefund) {
    if (r.card_refund_from) return;
    const p = this.source()?.online;
    if (!p) return;
    const ok = r.card_refund?.status === 'done' || await this.dialog.confirm(`將透過綠界退回 NT$ ${this.total(r).toLocaleString('en-US')} 到會員的信用卡${p.cardLast4 ? '（末四碼 ' + p.cardLast4 + '）' : ''}，完成後自動登錄退款並回收點數。刷退後無法復原。`, { title: '線上刷退', okText: '刷退並完成退款', danger: true });
    if (!ok) return;
    await this.run(() => this.api.cardRefund(r.id), `退款 #${r.id} 已刷退並登錄完成，相關點數已回收。`);
  }
  async reject(r: CommerceRefund) {
    if (!(await this.dialog.confirm(`確定拒絕訂單 ${orderRef(r)} 的退款申請？`, { okText: '拒絕退款', danger: true }))) return;
    await this.run(() => this.api.decideRefund(r.id, false, ''), `退款 #${r.id} 已拒絕。`);
  }
  private async run(action: () => Promise<unknown>, done: string) {
    if (this.busy()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try { await action(); this.notice.set(done); this.openId.set(null); }
    catch (e) { this.error.set(commerceMessage(e)); }
    finally { this.busy.set(false); await this.load(true); }
  }
}
