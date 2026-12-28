import { Component, ElementRef, OnInit, afterNextRender, input, output, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MoneyPipe } from '../shared/money.pipe';

import { OrderNoPipe } from '../shared/order-no';
/** 退款原因 choices; 其他 asks the customer to write the reason. */
export function refundReasonOptions(order: any): string[] {
  return order?.kind === 'service'
    ? ['時間無法配合', '身體狀況不適合', '其他']
    : ['商品破損或有瑕疵', '寄錯商品或數量不符', '商品與描述不符', '使用後不適合（如過敏）', '其他'];
}
/** Pieces of an order line still refundable. */
export function maximumRefundable(item: any): number {
  const quantity = Number(item.quantity), refunded = Number(item.refunded_quantity || 0);
  return Number.isSafeInteger(quantity) && Number.isSafeInteger(refunded) ? Math.max(0, quantity - refunded) : 0;
}
/** Shipping still refundable on the order (whole NT$). */
export function shippingRefundable(order: any): number {
  const left = Number(order.shipping_paid) - Number(order.refunded_shipping || 0);
  return Number.isFinite(left) && left > 0 ? Math.floor(left) : 0;
}

/**
 * 申請退款: the member's refund request in its own window over the order detail. Checks what was filled in and hands
 * the request body to the page (`submitted`), which sends it; a missing or wrong field is reported through `invalid`
 * (the page shows it as its error). Not paid by card: the bank account to refund to is asked for too.
 */
@Component({
  selector: 'app-refund-request',
  imports: [OrderNoPipe, FormsModule, MoneyPipe],
  templateUrl: './refund-request.html',
  // The page's sheets give the window, inputs and buttons the same look as the rest of the order page.
  styleUrls: ['../orders/orders.css', './commerce-page.css', './service-storefront.css', './refund-request.css'],
})
export class RefundRequestDialog implements OnInit {
  readonly detail = input.required<any>();
  readonly busy = input(false);
  readonly unknown = input(false);
  readonly error = input('');
  /** Paid by credit card: the refund goes back to the card, so no bank account is asked for. */
  readonly byCard = input(false);
  readonly submitted = output<Record<string, unknown>>();
  readonly invalid = output<string>();
  readonly closed = output<void>();

  refundQuantities: Record<string, number> = {};
  refundGoods = 0;
  refundShipping = 0;
  refundReason = '';
  refundReasonOther = '';
  refundAccount = { bankCode: '', branch: '', accountNo: '', accountName: '' };
  readonly maximumRefundable = maximumRefundable;
  readonly shippingRefundable = shippingRefundable;
  readonly refundReasonOptions = refundReasonOptions;

  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('refundDialog');
  constructor() {
    afterNextRender(() => {
      const el = this.dialog()?.nativeElement;
      if (el && !el.open) { if (typeof el.showModal === 'function') el.showModal(); else el.setAttribute('open', ''); }
    });
  }
  ngOnInit() { this.refundQuantities = Object.fromEntries((this.detail().items || []).map((item: any) => [String(item.id), 0])); }

  /** 退回數量 choices: 不退, 1 … what is left to refund. */
  refundOptions(item: any) { return Array.from({ length: maximumRefundable(item) + 1 }, (_, n) => n); }
  close() { this.dialog()?.nativeElement.close?.(); this.closed.emit(); }
  backdrop(e: MouseEvent) { e.stopPropagation(); if (e.target === e.currentTarget) this.close(); }

  /** 包堂: the order is N sessions; a refund returns the sessions not used yet, for the amount the server worked out. */
  plan() { const s = this.detail()?.sessions; return s && s.total > 1 && s.unusedValue != null ? s : null; }
  submit() {
    const detail = this.detail(), order = detail.order;
    const shipping = Number(this.refundShipping), picked = this.refundReason.trim(), other = this.refundReasonOther.trim();
    if (picked === '其他' && !other) { this.invalid.emit('請說明退款原因。'); return; }
    const reason = picked === '其他' ? '其他：' + other : picked;
    if (!Number.isSafeInteger(shipping) || shipping < 0) { this.invalid.emit('運費退款金額必須為非負整數。'); return; }
    if (!reason) { this.invalid.emit('請選擇退款原因。'); return; }
    let body: Record<string, unknown>;
    if (order.kind === 'physical') {
      const orderItems = new Map((detail.items || []).map((item: any) => [String(item.id), item]));
      const quantities = Object.entries(this.refundQuantities).map(([orderItemId, value]) => ({ orderItemId, quantity: Number(value) }));
      if (quantities.some((item) => !Number.isSafeInteger(item.quantity) || item.quantity < 0 || !orderItems.has(item.orderItemId) || item.quantity > maximumRefundable(orderItems.get(item.orderItemId)))) {
        this.invalid.emit('商品退款數量不可超過各商品列尚可退款數量。'); return;
      }
      const items = quantities.filter((item) => item.quantity > 0);
      if (!items.length && shipping === 0) { this.invalid.emit('請選擇要退回的商品數量。'); return; }
      body = { items, shippingAmount: shipping, reason };
    } else {
      const goods = this.plan() ? Number(this.plan()!.unusedValue) : Number(this.refundGoods);
      if (!Number.isSafeInteger(goods) || goods < 0) { this.invalid.emit('商品退款金額必須為非負整數。'); return; }
      if (goods === 0 && shipping === 0) { this.invalid.emit('請填寫商品或運費退款金額。'); return; }
      body = { goodsAmount: goods, shippingAmount: shipping, reason };
    }
    if (!this.byCard()) {
      const a = this.refundAccount, bankCode = a.bankCode.trim(), accountNo = a.accountNo.replace(/[\s-]/g, ''), accountName = a.accountName.trim(), branch = a.branch.trim();
      if (!/^\d{3}$/.test(bankCode)) { this.invalid.emit('請填寫 3 位數字的銀行代碼。'); return; }
      if (!/^\d{6,16}$/.test(accountNo)) { this.invalid.emit('請填寫退款帳號（6～16 位數字）。'); return; }
      if (!accountName) { this.invalid.emit('請填寫戶名。'); return; }
      body['refundAccount'] = { bankCode, accountNo, accountName, ...(branch ? { branch } : {}) };
    }
    this.submitted.emit(body);
  }
}
