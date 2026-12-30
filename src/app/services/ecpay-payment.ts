import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

/** 綠界金流 (schema 066): the online ways to pay an unpaid order, besides the bank transfer. */
export type EcpayMethod = 'Credit' | 'ATM' | 'CVS';
export interface EcpayMethodOption { code: EcpayMethod; name: string; }
/** One online payment of an order, as the API shows it to the buyer. */
export interface EcpayPayment {
  id: string; method: EcpayMethod; methodName: string; amount: number;
  status: 'started' | 'awaiting_payment' | 'paid' | 'failed';
  bankCode: string | null; vAccount: string | null; paymentNo: string | null;
  expireAt: string | null; paidAt: string | null; cardLast4: string | null; createdAt: string | null;
  /** Paid together with the other orders of its 合併付款 group. */
  group?: boolean;
  // Admin only:
  merchantTradeNo?: string; tradeNo?: string | null; paymentType?: string | null; simulated?: boolean; applied?: boolean;
  /** Paid, but not applied to the order (cancelled meanwhile, or the amount did not match): refund it by hand. */
  needsReview?: boolean; rtnCode?: number | null; rtnMsg?: string | null; queriedAt?: string | null;
  /** How the admin settled a paid payment that is not on any order (070). */
  settled?: { note: string; at: string | null } | null;
  /** The order (or the first order of the 合併付款 group) it was paid for: in the unapplied list. */
  orderId?: string;
  orderNo?: string | null;
}
/** The admin's word for a payment's state. */
export function onlineStateLabel(p: EcpayPayment): string {
  if (p.status === 'paid') return p.needsReview ? '已付款・未入帳到訂單' : p.settled ? '已付款・已人工處理' : '已付款';
  return p.status === 'awaiting_payment' ? '待繳費' : p.status === 'started' ? '未完成付款' : '交易未完成';
}
/** What the admin is told after 向綠界查詢. */
export function queryNotice(p: EcpayPayment, applied: boolean, mall = false): string {
  if (p.status === 'paid') {
    if (p.needsReview) return '綠界回覆已付款，但未能入帳到訂單（訂單可能已取消或金額不符），請到綠界廠商後台人工退刷。';
    if (mall) return '綠界回覆已付款，系統會自動扣點並改為待出貨。';
    return applied ? '綠界回覆已付款，訂單已確認收款。' : '綠界回覆已付款，訂單先前已確認收款。';
  }
  return p.status === 'awaiting_payment' ? '綠界回覆：會員尚未繳費。'
    : p.status === 'started' ? '綠界回覆：尚未付款（會員可能還在付款頁面或已離開）。' : '綠界回覆：交易未完成。';
}
/** What the order page says when the buyer comes back from ECPay (?payment=…). */
export type EcpayOutcome = 'paid' | 'issued' | 'failed' | 'pending' | 'error';

export const ECPAY_METHODS: readonly EcpayMethod[] = ['Credit', 'ATM', 'CVS'];
export const isEcpayMethod = (v: unknown): v is EcpayMethod => typeof v === 'string' && (ECPAY_METHODS as readonly string[]).includes(v);
/** The button / option label of each method. */
export const ECPAY_ACTION: Record<EcpayMethod, string> = { Credit: '信用卡付款', ATM: 'ATM 轉帳（取得專屬帳號）', CVS: '超商代碼繳費' };
/** Where a 超商代碼 can be paid. */
export const CVS_STORES = '7-ELEVEN ibon、全家 FamiPort、萊爾富 Life-ET、OK 超商 OK・go';
/** What the order page says when the buyer comes back from 綠界 (?payment=…). */
export const ONLINE_NOTICE: Record<EcpayOutcome, string> = {
  paid: '付款成功，訂單已成立。',
  issued: '已取得繳費資訊，請在期限內繳費；繳費後系統會自動確認，不需要回報。',
  failed: '付款沒有完成，訂單仍保留到付款期限，可以重新選擇付款方式。',
  pending: '正在確認付款結果，確認後訂單會自動更新，請稍後重新整理。',
  error: '無法確認付款結果，請稍後重新整理「我的訂單」；如已扣款，系統確認後會自動更新。',
};
/**
 * LINE / Facebook / Instagram's built-in browser (from its user agent), or null. The payment page may not open there
 * (ECPay's notes: on iOS the in-app browser cannot post the order to the payment page), so the buyer is told to open the
 * site in a browser first.
 */
export function inAppBrowser(userAgent: string): string | null {
  if (/\bLine\//i.test(userAgent)) return 'LINE';
  if (/\b(FBAN|FBAV|FB_IAB|FBIOS)\b/.test(userAgent)) return 'Facebook';
  if (/\bInstagram\b/.test(userAgent)) return 'Instagram';
  return null;
}
export const inAppHint = (app: string) =>
  `您目前在 ${app} 內開啟本網站，線上付款頁面可能無法開啟。請改以瀏覽器開啟（Safari / Chrome）後再付款。`;
/** The same for a points-mall redemption's shipping fee. */
export const MALL_ONLINE_NOTICE: Record<EcpayOutcome, string> = { ...ONLINE_NOTICE, paid: '運費付款成功，系統會自動扣點並安排出貨。' };

@Injectable({ providedIn: 'root' })
export class EcpayPaymentApi {
  private http = inject(HttpClient);
  private document = inject(DOCUMENT);
  private base = environment.apiUrl + '/commerce/ecpay';
  /** Open methods; empty when 綠界金流 is off (or not reachable). Loaded once. */
  readonly methods = signal<EcpayMethodOption[]>([]);
  readonly stage = signal(false);
  /** 後台 › 付款方式: 銀行轉帳 offered next to the online methods (only ever false while some online method is open). */
  readonly bankTransfer = signal(true);
  /** Shown beside the online payment choices inside LINE / Facebook / Instagram; null in a normal browser. */
  readonly inAppHint: string | null = ((app) => (app ? inAppHint(app) : null))(inAppBrowser(this.document.defaultView?.navigator?.userAgent || ''));
  private loading: Promise<void> | null = null;

  load(): Promise<void> {
    this.loading ??= firstValueFrom(this.http.get<{ enabled: boolean; stage?: boolean; methods: EcpayMethodOption[]; bankTransfer?: boolean }>(this.base + '/methods'))
      .then((r) => { this.methods.set(r.enabled ? (r.methods || []).filter((m) => isEcpayMethod(m.code)) : []); this.stage.set(!!r.stage); this.bankTransfer.set(!this.methods().length || r.bankTransfer !== false); })
      .catch(() => { this.methods.set([]); this.loading = null; });
    return this.loading;
  }

  forOrder(orderId: string) {
    return firstValueFrom(this.http.get<{ items: EcpayPayment[] }>(this.base + '/orders/' + encodeURIComponent(orderId))).then((r) => r.items || []);
  }

  /** Ask ECPay about the order's newest unpaid payment (after coming back without a result). */
  refresh(orderId: string) {
    return firstValueFrom(this.http.post<{ checked: boolean; status?: string }>(this.base + '/orders/' + encodeURIComponent(orderId) + '/refresh', {}));
  }

  /** 向綠界查詢 (admin): ask ECPay about one payment and apply the answer. */
  query(paymentId: string) {
    return firstValueFrom(this.http.post<{ item: EcpayPayment; applied: boolean; reason: string | null }>(
      this.base + '/admin/payments/' + encodeURIComponent(paymentId) + '/query', {}));
  }
  /** Admin: payments paid at ECPay but not on any order, still to be settled by hand. */
  unapplied() { return firstValueFrom(this.http.get<{ items: EcpayPayment[] }>(this.base + '/admin/unapplied')); }
  /** Admin: write down how such a payment was settled (e.g. refunded in ECPay's back office). */
  settle(paymentId: string, note: string) {
    return firstValueFrom(this.http.post<{ item: EcpayPayment }>(this.base + '/admin/payments/' + encodeURIComponent(paymentId) + '/settle', { note }));
  }

  /**
   * Start an online payment and take the browser to ECPay. The page that asked stays locked ("正在前往付款頁面…")
   * until `onReturn` is called: 'back' when the buyer comes back with 上一頁 (the browser restores the locked page
   * from its back/forward cache), 'stalled' when the browser is still here after `waitMs` (the form post was blocked,
   * e.g. inside an app's browser). Either way the page unlocks its buttons and reads the order again.
   */
  async start(orderId: string, method: EcpayMethod, onReturn?: (why: 'back' | 'stalled') => void, waitMs = 20000): Promise<void> {
    const r = await firstValueFrom(this.http.post<{ action: string; fields: Record<string, string> }>(
      this.base + '/orders/' + encodeURIComponent(orderId) + '/start', { method }));
    if (!/^https:\/\/payment(-stage)?\.ecpay\.com\.tw\//.test(r.action)) throw Error('付款頁面位址不正確，請聯絡客服。');
    if (onReturn) this.watchReturn(onReturn, waitMs);
    this.post(r.action, r.fields);
  }
  /** 儲值金 (091): an online top-up by a 儲值方案; the browser goes to ECPay like an order payment. */
  async startTopup(planId: string, method: EcpayMethod, onReturn?: (why: 'back' | 'stalled') => void, waitMs = 20000): Promise<void> {
    const r = await firstValueFrom(this.http.post<{ action: string; fields: Record<string, string> }>(
      environment.apiUrl + '/commerce/stored-value/topups', { planId: Number(planId), method }));
    if (!/^https:\/\/payment(-stage)?\.ecpay\.com\.tw\//.test(r.action)) throw Error('付款頁面位址不正確，請聯絡客服。');
    if (onReturn) this.watchReturn(onReturn, waitMs);
    this.post(r.action, r.fields);
  }
  private watchReturn(onReturn: (why: 'back' | 'stalled') => void, waitMs: number) {
    const win = this.document.defaultView;
    if (!win) return;
    const finish = (why: 'back' | 'stalled') => { win.clearTimeout(timer); win.removeEventListener('pageshow', back); onReturn(why); };
    const back = (e: PageTransitionEvent) => { if (e.persisted) finish('back'); };
    const timer = win.setTimeout(() => finish('stalled'), waitMs);
    win.addEventListener('pageshow', back);
  }

  /** A plain form post (ECPay takes the order as a browser form, not as JSON). */
  private post(action: string, fields: Record<string, string>) {
    const form = this.document.createElement('form');
    form.method = 'POST'; form.action = action; form.style.display = 'none';
    for (const [name, value] of Object.entries(fields)) {
      const input = this.document.createElement('input');
      input.type = 'hidden'; input.name = name; input.value = String(value);
      form.appendChild(input);
    }
    this.document.body.appendChild(form);
    form.submit();
  }
}
