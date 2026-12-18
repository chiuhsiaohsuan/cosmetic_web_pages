import { fadingNotice } from '../admin-notice';
import { Component, Injector, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { CommerceAdminApi, CommerceOrderDetail, CommerceOrderRow, PaymentGroup, commerceMessage } from './commerce-admin-api';
import { taipeiInputToUtc } from '../../commerce/commerce-page';
import { PointsMallCheckoutApi } from '../../services/points-mall-checkout';
import { decideMallShipping } from '../../commerce/payment-group-mall';
import { EcpayPayment, EcpayPaymentApi, onlineStateLabel, queryNotice } from '../../services/ecpay-payment';

import { OrderNoPipe, orderRef, orderRefs } from '../../shared/order-no';
type Filter = 'reported' | 'waiting' | 'paid';
/** One row of the list: an order, or a 合併付款 group (its orders in this list; the group total is what the member pays). */
export interface PayRow { key: string; lead: CommerceOrderRow; members: CommerceOrderRow[]; group: PaymentGroup | null }
function collapse(list: CommerceOrderRow[]): PayRow[] {
  const out: PayRow[] = [], groups = new Map<string, PayRow>();
  for (const o of list) {
    const g = o.payment_group;
    if (!g) { out.push({ key: String(o.order_id), lead: o, members: [o], group: null }); continue; }
    const row = groups.get(g.groupId);
    if (row) { row.members.push(o); continue; }
    const fresh: PayRow = { key: 'g' + g.groupId, lead: o, members: [o], group: g };
    groups.set(g.groupId, fresh); out.push(fresh);
  }
  return out;
}

/** Payment review: bank-transfer reports to confirm or send back, plus orders still waiting for payment. */
@Component({
  selector: 'app-admin-payments',
  imports: [OrderNoPipe, FormsModule, DatePipe, DecimalPipe, RouterLink],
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
      return notReported.length ? `兌換單 ${notReported.map((x) => orderRef(parts.find((p) => String(p.orderId) === String(x)) ?? x)).join('、')} 的運費會員尚未回報，請到「兌換訂單」確認後處理。` : '';
    } catch (e) { return '一般訂單已處理，但兌換單運費核帳未完成，請到「點數商城 › 兌換訂單」處理：' + commerceMessage(e); }
  }
  readonly orders = signal<CommerceOrderRow[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = fadingNotice();
  readonly filter = signal<Filter>('reported');
  /** The open row (an order id, or g + group number) and the order whose detail it shows. */
  readonly openId = signal<string | null>(null);
  private openOrder: string | null = null;
  readonly detail = signal<CommerceOrderDetail | null>(null);
  /** 合併付款: what each cash order of the group contains (the lead's detail drives confirm / reject). */
  readonly memberDetails = signal<{ orderId: string; kind: string; items: CommerceOrderDetail['items'] }[]>([]);
  bankReceivedAt = '';
  rejectReason = '';
  /** 訂單編號 search (also finds orders older than the latest 100 the list reads). */
  searchText = '';
  readonly searchId = signal<string | null>(null);

  // ---------- 綠界金流: the open order's online payments, and 向綠界查詢 ----------
  private readonly ecpay = inject(EcpayPaymentApi);
  readonly online = signal<EcpayPayment[]>([]);
  readonly querying = signal<string | null>(null);
  readonly onlineState = onlineStateLabel;
  /** An ATM account / 超商代碼 the member can still pay: a transfer confirmed here as well would be paid twice. */
  pendingNumber() { return this.online().find((p) => p.status === 'awaiting_payment' && (!p.expireAt || Date.parse(p.expireAt) > Date.now())) ?? null; }
  private async loadOnline(row: string, orderId: string) {
    const items = await this.ecpay.forOrder(orderId).catch(() => [] as EcpayPayment[]);
    if (this.openId() === row) this.online.set(items);
  }
  async queryOnline(p: EcpayPayment) {
    const row = this.openId(), id = this.openOrder;
    if (!row || !id || this.querying() || this.busy()) return;
    this.querying.set(p.id); this.error.set(''); this.notice.set('');
    try {
      const { item, applied } = await this.ecpay.query(p.id);
      this.notice.set(queryNotice(item, applied));
      if (applied) { this.close(); await this.load(true); } else await this.loadOnline(row, id);
    } catch (e) { this.error.set(commerceMessage(e, '向綠界查詢失敗，請稍後再試。')); }
    finally { this.querying.set(null); }
  }

  // ---------- paid at 綠界 but not on any order (cancelled meanwhile, or paid another way): settle by hand ----------
  readonly unapplied = signal<EcpayPayment[]>([]);
  readonly settleNotes: Record<string, string> = {};
  readonly settling = signal<string | null>(null);
  private async loadUnapplied() { this.unapplied.set((await this.ecpay.unapplied().catch(() => ({ items: [] as EcpayPayment[] }))).items); }
  async settle(p: EcpayPayment) {
    const note = (this.settleNotes[p.id] ?? '').trim();
    if (!note) { this.error.set('請填寫處理方式，例如「已於綠界後台退刷」。'); return; }
    if (this.settling() || this.busy()) return;
    this.settling.set(p.id); this.error.set(''); this.notice.set('');
    try { await this.ecpay.settle(p.id, note); this.notice.set(`訂單 ${orderRef(p)} 的線上付款已登錄處理方式。`); delete this.settleNotes[p.id]; await this.loadUnapplied(); }
    catch (e) { this.error.set(commerceMessage(e, '登錄失敗，請重新整理頁面確認結果。')); }
    finally { this.settling.set(null); }
  }
  showOrder(orderId: string | undefined) { if (!orderId) return; this.searchText = orderId; void this.search(); }

  // ---------- rows: one per order, one per 合併付款 group ----------
  private readonly unpaid = (o: CommerceOrderRow) => o.order_status === '待付款' && o.payment_status !== '已付款';
  readonly reported = computed(() => collapse(this.orders().filter((o) => this.unpaid(o) && !!o.reported_at)));
  readonly waiting = computed(() => collapse(this.orders().filter((o) => this.unpaid(o) && !o.reported_at)));
  readonly paid = computed(() => collapse(this.orders().filter((o) => o.payment_status === '已付款')).slice(0, 30));
  readonly rows = computed(() => this.searchId() ? collapse(this.orders())
    : this.filter() === 'reported' ? this.reported() : this.filter() === 'waiting' ? this.waiting() : this.paid());

  async ngOnInit() { void this.loadUnapplied(); await this.load(); }
  /** keepMessages: reload after an action without hiding its error or notice. */
  async load(keepMessages = false) {
    this.loading.set(true); if (!keepMessages) this.error.set('');
    try { this.orders.set(await this.api.orders(this.searchId() ?? undefined)); }
    catch (e) { this.error.set(commerceMessage(e, '訂單讀取失敗，請重新整理頁面。')); }
    finally { this.loading.set(false); }
  }
  choose(filter: Filter) { this.filter.set(filter); this.close(); if (this.searchId()) this.clearSearch(); }
  async search() {
    const id = this.searchText.trim().replace(/^#/, '');
    if (!id) { this.clearSearch(); return; }
    if (!/^[1-9]\d{0,9}$/.test(id) && !/^[0-9]{6}[0-9A-Z]{6}$/i.test(id)) { this.error.set('請輸入完整的訂單編號，例如 261217K7Q4M2。'); return; }
    this.close(); this.searchId.set(id); await this.load();
  }
  clearSearch() { this.searchText = ''; if (!this.searchId()) return; this.searchId.set(null); this.close(); void this.load(); }
  /** Where a search result stands (it may be in any tab, or cancelled). */
  stateLabel(o: CommerceOrderRow) {
    if (o.payment_status === '已付款') return '已收款';
    if (o.order_status === '已取消') return '已取消';
    return this.unpaid(o) ? (o.reported_at ? '待核對' : '等待付款') : o.order_status;
  }
  /** Still waiting for payment (confirm / send back are offered). */
  canDecide(o: CommerceOrderRow) { return this.unpaid(o); }
  overdue(o: CommerceOrderRow) { return Date.parse(o.payment_due_at) <= Date.now(); }
  idList(g: unknown) { return orderRefs(g).join('、'); }
  kindLabel(o: { kind: string }) { return o.kind === 'service' ? '療程' : '商品'; }
  /** 商品 / 療程 of the row's orders, and 兌換 when a redemption's shipping fee is in the group. */
  kinds(r: PayRow): string[] {
    const out: string[] = [...new Set(r.members.map((o) => this.kindLabel(o)))];
    if (r.group && this.mallParts(r.group).length) out.push('兌換');
    return out;
  }
  amount(r: PayRow) { return r.group ? r.group.total : r.lead.total_amount; }
  partLabel(p: { orderId: string; kind: string }, r: PayRow) {
    if (p.kind === 'points_shipping') return '兌換單運費';
    const m = r.members.find((o) => String(o.order_id) === p.orderId) ?? this.memberDetails().find((d) => d.orderId === p.orderId);
    return m ? this.kindLabel(m) : '訂單';
  }

  async open(r: PayRow) {
    if (this.openId() === r.key) { this.close(); return; }
    const id = String(r.lead.order_id);
    this.openId.set(r.key); this.openOrder = id; this.detail.set(null); this.memberDetails.set([]); this.online.set([]);
    this.bankReceivedAt = ''; this.rejectReason = ''; this.error.set('');
    void this.loadOnline(r.key, id);
    try {
      const cash = r.group ? (r.group.parts ?? []).filter((p) => p.kind === 'cash').map((p) => p.orderId) : [id];
      const details = await Promise.all(cash.map((x) => this.api.order(x)));
      if (this.openId() !== r.key) return;
      this.memberDetails.set(details.map((d) => ({ orderId: String(d.order.order_id), kind: d.order.kind, items: d.items })));
      this.detail.set(details.find((d) => String(d.order.order_id) === id) ?? details[0]);
    }
    catch (e) { this.error.set(commerceMessage(e, '訂單明細讀取失敗。')); }
  }
  close() { this.openId.set(null); this.openOrder = null; this.detail.set(null); this.memberDetails.set([]); this.online.set([]); }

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
    }, `合併匯款 #${g.groupId}（訂單 ${orderRefs(g).join('、')}）已確認收款。`);
    else await this.run(() => this.api.confirmPayment(d.order.order_id, received), `訂單 ${orderRef(d.order)} 已確認收款。`);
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
    else await this.run(() => this.api.rejectPayment(d.order.order_id, this.rejectReason.trim()), `訂單 ${orderRef(d.order)} 的付款回報已退回。`);
  }
  private async run(action: () => Promise<unknown>, done: string) {
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try { await action(); this.notice.set(done); this.close(); }
    catch (e) { this.error.set((e as { groupWarning?: boolean }).groupWarning ? (e as Error).message : commerceMessage(e)); }
    finally { this.busy.set(false); await this.load(true); }
  }
}
