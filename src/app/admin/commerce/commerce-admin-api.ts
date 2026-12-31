import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../enviroments/enviroment';

/** 合併匯款: orders of one cart checkout paid with one transfer (group number = smallest order id). */
export interface PaymentGroup { groupId: string; orderIds: string[]; total: string; parts?: { orderId: string; kind: 'cash' | 'points_shipping'; amount: string }[] }
export interface CommerceOrderRow {
  payment_group?: PaymentGroup | null;
  /** 綠界金流: paid online, or an ATM account / 超商代碼 still waiting (a 合併付款 group shares one payment). */
  online_payment?: { method: string; methodName: string; status: 'paid' | 'awaiting_payment'; group: boolean } | null;
  id: number | string;
  order_id: number | string;
  kind: 'physical' | 'service';
  order_status: string;
  payment_status: string;
  total_amount: string | number;
  receiver_name: string;
  created_at: string;
  payment_due_at: string;
  reported_at: string | null;
  bank_received_at: string | null;
  refund_state: string;
  appointment_status?: string | null;
  starts_at?: string | null;
}
export interface CommercePayment { id: number | string; payer_name: string; account_last5: string; amount: string | number; status: string; }
export interface CommerceOrderDetail {
  payment_group?: PaymentGroup | null;
  order: CommerceOrderRow & { shipping_paid?: number; goods_paid?: string };
  items: { id: string; product_name_snapshot: string; quantity: number; price: string; goods_paid_snapshot: string }[];
  payments: CommercePayment[];
  refunds: CommerceRefund[];
}
export interface CommerceRefund {
  id: string; order_id?: string; goods_amount: string | number; shipping_amount: string | number; reason: string; status: string;
  refund_reference?: string | null; created_at?: string;
  /** 信用卡刷退 through 綠界 (069): the last attempt; sending = no answer came back (settle it in ECPay's back office). */
  card_refund?: { status: 'sending' | 'done' | 'failed'; amount: number; actions: string | null; rtnMsg: string | null } | null;
  /** Part of a card payment made today: 線上刷退 from this day (YYYY-MM-DD, Taipei); ECPay closes the trade that evening. */
  card_refund_from?: string | null;
  /** 退款帳戶 the member gave with the request (070), for a refund sent back by bank transfer. */
  refund_account?: { bankCode: string; branch: string | null; accountNo: string; accountName: string } | null;
  items?: { order_item_id: string; product_name_snapshot: string; quantity: number; goods_amount: string | number }[];
}
export interface CommerceService {
  id: string; name: string; product_code: string; price: string; member_price: string | null; status: string;
  family_id: string; sku_version: string; description: string; main_asset_id: string;
  /** 包堂方案 (inactive ones too, for the admin). */
  packages?: ServicePackage[];
}
/** 包堂方案: N sessions of a treatment for one price (whole NT$). */
export interface ServicePackage { id: string; sessions: number; price: string; member_price: string | null; status: 'active' | 'inactive'; bonus_sessions?: number; gift_note?: string | null; }
export interface CommerceNotification { id: string; kind: string; status: string; not_before: string; order_id?: string; inAppDelivered?: boolean; lineEnabled?: boolean; lineKind?: boolean; }
/** 系統狀態: the background worker and the monthly LINE message quota. */
export interface CommerceHealth {
  worker: { state: 'ok' | 'stale' | 'halted' | 'stopped' | 'config_error' | 'missing'; at?: string; lineDelivery?: string | null };
  line: { enabled: boolean; used?: number; limit?: number | null; error?: boolean };
  /** ECPay payment notices refused in the last 30 minutes (bad check code / could not be saved). */
  payments?: { mac: number; apply: number; since: string | null };
  /** The cron site watchdog: off = not installed on this host, stale = no run for 20 minutes. */
  watchdog?: { state: 'ok' | 'stale' | 'off'; at?: string };
}

/** Thrown when the server may or may not have applied a change; the page must reload instead of retrying. */
export class OutcomeUnknownError extends Error {}

/** 通知紀錄 filters (all optional): member e-mail or number, order number, kind, Taipei days, LINE state, paging. */
export interface NotificationFilter { member?: string; order?: string; kind?: string; from?: string; to?: string; line?: '' | 'problem' | 'waiting' | 'sent' | 'suppressed'; before?: string; }

/** Admin side of the commerce API (payments, refunds, treatments, notifications). */
@Injectable({ providedIn: 'root' })
export class CommerceAdminApi {
  private readonly http = inject(HttpClient);
  readonly base = environment.apiUrl + '/commerce';

  /** The latest 100 orders; with orderId (admin): that order and the rest of its 合併付款 group. */
  orders(orderId?: string) {
    return firstValueFrom(this.http.get<{ items: CommerceOrderRow[] }>(this.base + '/orders', orderId ? { params: { orderId } } : {})).then((r) => r.items);
  }
  order(id: string | number) { return firstValueFrom(this.http.get<CommerceOrderDetail>(this.base + '/orders/' + encodeURIComponent(String(id)))); }
  refunds() { return this.refundList().then((r) => r.items); }
  /** 退款審核: the latest 100 refunds, and whether 信用卡刷退 through 綠界 is switched on. */
  refundList() { return firstValueFrom(this.http.get<{ items: CommerceRefund[]; cardRefund?: boolean }>(this.base + '/admin/refunds')); }
  /** 刷退並完成退款: the refund goes back to the card through 綠界, then the 退款 is approved. */
  cardRefund(id: string) { return this.send<{ cardRefund: { actions: string; reference: string } }>('POST', `/admin/refunds/${id}/card-refund`, {}); }
  services() { return firstValueFrom(this.http.get<{ items: CommerceService[] }>(this.base + '/admin/services')).then((r) => r.items); }
  health() { return firstValueFrom(this.http.get<CommerceHealth>(this.base + '/admin/health')); }
  /** 通知紀錄: 50 at a time, newest first; nextBefore asks for the older page (null at the end). */
  notifications(filter: NotificationFilter = {}) {
    const params = Object.fromEntries(Object.entries(filter).filter(([, v]) => typeof v === 'string' && v.trim() !== '')) as Record<string, string>;
    return firstValueFrom(this.http.get<{ items: CommerceNotification[]; nextBefore: string | null }>(this.base + '/admin/notifications', { params }));
  }

  confirmPayment(id: string | number, bankReceivedAt: string) { return this.send('POST', `/admin/orders/${id}/confirm-payment`, { bankReceivedAt }); }
  rejectPayment(id: string | number, reason: string) { return this.send('POST', `/admin/orders/${id}/reject-payment`, { reason }); }
  confirmGroupPayment(groupId: string, bankReceivedAt: string) { return this.send('POST', `/admin/payment-groups/${groupId}/confirm-payment`, { bankReceivedAt }); }
  rejectGroupPayment(groupId: string, reason: string) { return this.send('POST', `/admin/payment-groups/${groupId}/reject-payment`, { reason }); }
  decideRefund(id: string, approved: boolean, refundReference: string) {
    return this.send('POST', `/admin/refunds/${id}/decision`, { approved, ...(approved ? { refundReference } : {}) });
  }
  createService(body: { name: string; description: string; code: string; categoryId: string; mainAssetId: string; price: string; memberPrice: string | null }) {
    return this.send<{ productId: string; familyId: string }>('POST', '/admin/services', body);
  }
  setServiceStatus(service: CommerceService, status: 'active' | 'inactive') {
    return this.send('PATCH', `/admin/services/${service.id}/status`, { expectedVersion: service.sku_version, status });
  }
  setServicePrice(service: { id: string; sku_version: string }, price: string, memberPrice: string | null) {
    return this.send('PATCH', `/admin/services/${service.id}/price`, { expectedVersion: service.sku_version, price, memberPrice });
  }
  /** Replaces the treatment's 包堂方案 (plans left out are switched off); the treatment's version moves on when something changed. */
  setServicePackages(service: { id: string; sku_version: string }, packages: { sessions: number; price: string; memberPrice: string | null; bonusSessions?: number; giftNote?: string | null }[]) {
    return this.send<{ version: string; changed: boolean; packages: ServicePackage[] }>('PUT', `/admin/services/${service.id}/packages`, { expectedVersion: service.sku_version, packages });
  }
  completeService(orderId: string | number) { return this.send('POST', `/admin/orders/${orderId}/complete-service`, {}); }

  private async send<T = unknown>(method: 'POST' | 'PATCH' | 'PUT', path: string, body: unknown): Promise<T> {
    try {
      return await firstValueFrom(this.http.request<T>(method, this.base + path, { body, headers: { 'Idempotency-Key': crypto.randomUUID() } }));
    } catch (e) {
      if (!(e instanceof HttpErrorResponse) || e.status === 0 || e.status >= 500 || e.error?.outcome === 'unknown')
        throw new OutcomeUnknownError('無法確認操作是否完成。請重新整理頁面確認結果，不要重複送出。');
      throw e;
    }
  }
}

/** Human-readable message for an API error. */
export function commerceMessage(e: unknown, fallback = '操作未完成，請重新整理後再試。') {
  if (e instanceof OutcomeUnknownError) return e.message;
  if (e instanceof HttpErrorResponse) {
    if (e.status === 503) return '交易功能目前未開放，請聯繫系統管理員。';
    return e.error?.message || fallback;
  }
  return e instanceof Error ? e.message : fallback;
}
