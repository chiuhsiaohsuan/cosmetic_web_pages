import { fadingNotice } from '../admin-notice';
import { Component, Injector, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { CommerceAdminApi, CommerceOrderDetail, CommerceOrderRow, commerceMessage } from './commerce-admin-api';
import { taipeiInputToUtc } from '../../commerce/commerce-page';
import { PointsMallCheckoutApi } from '../../services/points-mall-checkout';
import { decideMallShipping } from '../../commerce/payment-group-mall';

type Filter = 'reported' | 'waiting' | 'paid';

/** Payment review: bank-transfer reports to confirm or send back, plus orders still waiting for payment. */
@Component({
  selector: 'app-admin-payments',
  imports: [FormsModule, DatePipe, DecimalPipe, RouterLink],
  templateUrl: './admin-payments.html',
  styleUrl: './commerce-admin.css',
})
export class AdminPayments {
  private readonly api = inject(CommerceAdminApi);
  private readonly injector = inject(Injector);
  mallPartIds(g: { parts?: { orderId: string; kind: string }[] }) { return (g.parts ?? []).filter((p) => p.kind === 'points_shipping').map((p) => p.orderId); }
  mallParts(g: { parts?: { orderId: string; kind: string; amount: string }[] } | null | undefined) {
    return (g?.parts ?? []).filter((p) => p.kind === 'points_shipping').map((p) => ({ orderId: p.orderId, amount: p.amount }));
  }
  /** After the cash part of a group: the redemption shipping part through the mall's own confirm/reject. */
  private async mallStep(g: { groupId: string; parts?: { orderId: string; kind: string; amount: string }[] }, decision: Parameters<typeof decideMallShipping>[2]) {
    const parts = this.mallParts(g);
    if (!parts.length) return '';
    try {
      const notReported = await decideMallShipping(this.injector.get(PointsMallCheckoutApi), parts, decision);
      return notReported.length ? `兌換單 ${notReported.map((x) => '#' + x).join('、')} 的運費會員尚未回報，請到「兌換訂單」確認後處理。` : '';
    } catch (e) { return '一般訂單已處理，但兌換單運費核帳未完成，請到「點數商城 › 兌換訂單」處理：' + commerceMessage(e); }
  }
  readonly orders = signal<CommerceOrderRow[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = fadingNotice();
  readonly filter = signal<Filter>('reported');
  readonly openId = signal<string | null>(null);
  readonly detail = signal<CommerceOrderDetail | null>(null);
  bankReceivedAt = '';
  rejectReason = '';

  private readonly unpaid = (o: CommerceOrderRow) => o.order_status === '待付款' && o.payment_status !== '已付款';
  readonly reported = computed(() => this.orders().filter((o) => this.unpaid(o) && !!o.reported_at));
  readonly waiting = computed(() => this.orders().filter((o) => this.unpaid(o) && !o.reported_at));
  readonly paid = computed(() => this.orders().filter((o) => o.payment_status === '已付款').slice(0, 30));
  readonly rows = computed(() => this.filter() === 'reported' ? this.reported() : this.filter() === 'waiting' ? this.waiting() : this.paid());

  async ngOnInit() { await this.load(); }
  /** keepMessages: reload after an action without hiding its error or notice. */
  async load(keepMessages = false) {
    this.loading.set(true); if (!keepMessages) this.error.set('');
    try { this.orders.set(await this.api.orders()); }
    catch (e) { this.error.set(commerceMessage(e, '訂單讀取失敗，請重新整理頁面。')); }
    finally { this.loading.set(false); }
  }
  choose(filter: Filter) { this.filter.set(filter); this.close(); }
  overdue(o: CommerceOrderRow) { return Date.parse(o.payment_due_at) <= Date.now(); }
  others(g: { orderIds: string[] }, id: string | number) { return g.orderIds.filter((x) => String(x) !== String(id)).map((x) => '#' + x).join('、'); }
  kindLabel(o: CommerceOrderRow) { return o.kind === 'service' ? '療程' : '商品'; }

  async open(o: CommerceOrderRow) {
    const id = String(o.order_id);
    if (this.openId() === id) { this.close(); return; }
    this.openId.set(id); this.detail.set(null); this.bankReceivedAt = ''; this.rejectReason = ''; this.error.set('');
    try { this.detail.set(await this.api.order(id)); }
    catch (e) { this.error.set(commerceMessage(e, '訂單明細讀取失敗。')); }
  }
  close() { this.openId.set(null); this.detail.set(null); }

  async confirm() {
    const d = this.detail();
    if (!d || this.busy()) return;
    this.error.set(''); this.notice.set('');
    let received: string;
    try { received = taipeiInputToUtc(this.bankReceivedAt); }
    catch { this.error.set('請填寫銀行實際入帳的日期與時間。'); return; }
    const at = Date.parse(received);
    if (at > Date.now()) { this.error.set('入帳時間不可晚於現在。'); return; }
    if (at < Date.parse(d.order.created_at)) { this.error.set('入帳時間不可早於訂單建立時間。'); return; }
    if (at >= Date.parse(d.order.payment_due_at)) { this.error.set('入帳時間已超過付款期限，無法直接確認，請聯繫系統管理員人工處理。'); return; }
    const g = d.payment_group;
    if (g) await this.run(async () => {
      await this.api.confirmGroupPayment(g.groupId, received);
      const warn = await this.mallStep(g, { confirm: true, bankReceivedAt: received, reference: '合併匯款 #' + g.groupId });
      if (warn) throw Object.assign(new Error(warn), { groupWarning: true });
    }, `合併匯款 #${g.groupId}（訂單 ${g.orderIds.map((x) => '#' + x).join('、')}）已確認收款。`);
    else await this.run(() => this.api.confirmPayment(d.order.order_id, received), `訂單 #${d.order.order_id} 已確認收款。`);
  }
  async reject() {
    const d = this.detail();
    if (!d || this.busy()) return;
    if (!this.rejectReason.trim()) { this.error.set('請填寫退回原因，會員會看到這段說明。'); return; }
    const g = d.payment_group;
    if (g) {
      const reason = this.rejectReason.trim();
      await this.run(async () => {
        await this.api.rejectGroupPayment(g.groupId, reason);
        const warn = await this.mallStep(g, { confirm: false, reason });
        if (warn) throw Object.assign(new Error(warn), { groupWarning: true });
      }, `合併匯款 #${g.groupId} 的付款回報已退回。`);
    }
    else await this.run(() => this.api.rejectPayment(d.order.order_id, this.rejectReason.trim()), `訂單 #${d.order.order_id} 的付款回報已退回。`);
  }
  private async run(action: () => Promise<unknown>, done: string) {
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try { await action(); this.notice.set(done); this.close(); }
    catch (e) { this.error.set((e as { groupWarning?: boolean }).groupWarning ? (e as Error).message : commerceMessage(e)); }
    finally { this.busy.set(false); await this.load(true); }
  }
}
