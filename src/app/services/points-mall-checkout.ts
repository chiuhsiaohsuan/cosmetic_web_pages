import { Injectable, inject } from '@angular/core';
import { ContentLayout } from '../shared/product-content-v2';
import { HttpClient } from '@angular/common/http';
import { CanMatchFn } from '@angular/router';
import { catchError, map, of, timeout } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { PointsService } from './points';

// All amounts, fees, deadlines and allowed actions come from the API. The UI only renders them.
export interface CheckoutItem { skuId: string; name: string; quantity: number; pointsEach: number; }
export interface CheckoutShipment {
  carrierName: string | null; carrierCode: string | null; trackingNumber: string | null; trackingUrl: string | null;
  logisticsStatus: string; shippedAt: string | null; dispatchVersion?: string;
}
export interface CheckoutPayment { paymentId: string; status: string; amount: string; accountLast5: string; transferredAt: string | null; reviewDueAt: string | null; }
export interface CheckoutOrder {
  orderId: string; orderStatus: string; paymentState: string; paymentId: string | null; totalPoints: number; shippingFee: string;
  createdAt: string | null; paymentDueAt: string | null; reviewDueAt: string | null; serverNow: string; actions: string[]; items: CheckoutItem[];
  destination?: Record<string, unknown>; linkedOrderId?: string | null; shippingRefundRequired: boolean; cashRefundConfirmed: false;
  payments: CheckoutPayment[]; shippedAt?: string | null; shipment?: CheckoutShipment | null;
  /** The 綠界物流 service this redemption ships with (booked on the admin order page). */
  ecpay?: string;
  /** 合併付款 group number (its shipping fee is paid with the other orders of the checkout). */
  groupId?: string | null;
  /** 綠界金流 on the shipping fee: 'open' = a number to pay / a payment under way, 'paid' = received, being settled. */
  onlinePayment?: 'open' | 'paid' | null;
}
export interface CheckoutQuote { request: Record<string, unknown>; totalPoints: number; shippingFee: string; paymentRequired: boolean; reservation: false; serverNow: string; }
export interface CheckoutProduct { skuId: string; name: string; label: string; pointsEach: number; stock: number; perOrderLimit: number; minTier?: 'white' | 'blue' | 'red'; }
/** Guest-visible mall item (public catalog). */
export interface PublicMallItem { skuId: string; familyId: string; name: string; label: string; description: string; contentLayout?: ContentLayout | null; imageId: string | null; pointsEach: number; stock: number; perOrderLimit: number; startsAt: string | null; endsAt: string | null;
  /** 限定兌換 (084): lowest member tier allowed to redeem. */
  minTier?: 'white' | 'blue' | 'red'; }
export interface CheckoutCapabilities { protocol: string; enabled: boolean; delivery: { code: string; label: string; fee: string; destination: string; ecpay?: string }[]; bankTransferInstructions?: string | null; fulfillment?: boolean; }
export interface ExpirableList { serverNow: string; nextBefore: string | null; due: { orderId: string; ownerId: string; totalPoints: number; shippingFee: string; paymentDueAt: string }[]; reviewOverdue: { orderId: string; paymentId: string; reviewDueAt: string }[]; }
export interface BatchResult { results: { orderId: string; status: 'expired' | 'skipped' | 'failed' | 'not_attempted'; code?: string; replayed?: boolean; outcome?: string; requestKey: string }[]; counts: { requested: number; expired: number; skipped: number; failed: number; notAttempted: number }; complete: boolean; }
export type CheckoutAction = 'submit' | 'cancel' | 'confirm' | 'reject' | 'refund' | 'expire' | 'delivery' | 'ship';
export const CHECKOUT_ACTIONS: readonly string[] = ['redeem', 'submit', 'cancel', 'confirm', 'reject', 'refund', 'expire', 'delivery', 'ship'];

const MESSAGES: Record<string, string> = {
  OUT_OF_STOCK: '庫存不足，請調整數量後重新核對。', POINTS_INSUFFICIENT: '可使用點數不足。',
  REDEMPTION_LIMIT: '超過單筆兌換上限。', MEMBER_LIMIT: '已達此商品的會員兌換上限。', REDEMPTION_PERIOD_CLOSED: '商品不在兌換期間內。', POINTS_TIER_REQUIRED: '此商品限定會員等級兌換，您目前的等級尚無法兌換。',
  POINTS_OFFER_UNAVAILABLE: '商品目前無法兌換，請重新整理商品列表。',
  POINTS_OFFER_CHANGED: '商品點數或版本已變更，請重新核對。', POINTS_SHIPPING_FEE_CHANGED: '運費已變更，請重新核對。',
  POINTS_CART_INVALID: '請至少選擇一項商品（最多 50 項）。', POINTS_CART_DUPLICATE_SKU: '商品重複，請重新選擇。',
  POINTS_DELIVERY_INVALID: '請選擇有效的配送方式。',
  POINTS_CHECKOUT_CONFLICT: '訂單狀態已變更，已重新讀取最新資料。', POINTS_ORDER_NOT_FOUND: '找不到此訂單。', POINTS_MALL_NOT_FOUND: '找不到此訂單。',
  POINTS_ORDER_TERMINAL: '訂單已出貨或已結束，無法再執行此操作。',
  POINTS_MALL_PAYMENT_DEADLINE_PASSED: '匯款回報期限已到，無法提交。', POINTS_MALL_PAYMENT_NOT_DUE: '尚未到期，不能逾期關閉。',
  POINTS_MALL_PAYMENT_DETAILS_INVALID: '匯款金額、時間或帳號末五碼不正確。', POINTS_MALL_TIME_INVALID: '時間不正確，請確認匯款時間不晚於現在。',
  POINTS_MALL_TRANSFER_MANUAL_REVIEW_REQUIRED: '匯款時間須介於訂單成立與匯款期限之間，且不可晚於現在；請修正時間，若確實如此請聯絡客服。',
  POINTS_MALL_PAYMENT_MANUAL_REVIEW_REQUIRED: '此訂單需由管理員核帳，無法直接取消。',
  POINTS_MALL_ONLINE_PAYMENT_OPEN: '已取得繳費資訊或付款正在處理中，繳費期限前不能取消；如不需要，不繳費即可，期限過後訂單會取消。',
  POINTS_MALL_GROUP_CANCEL: '此兌換單與其他訂單合併付款，需整筆一起取消，請到「我的訂單」取消。',
  POINTS_MALL_IDEMPOTENCY_CONFLICT: '同一請求內容不一致，請重新讀取後再操作。',
  POINTS_REFUND_NOT_DEBITED: '此訂單尚未扣點，不能退款。',
  POINTS_REFUND_SOURCE_RECOVERY_REQUIRED: '此退款需要額外處理，目前不支援。', POINTS_HOLD_REFUND_CORRECTION_REQUIRED: '此退款需要額外處理，目前不支援。',
  POINTS_SHIPMENT_NOT_READY: '訂單尚未完成扣點或核帳，不能出貨。', POINTS_SHIPMENT_DATA_INCOMPLETE: '請先儲存物流公司與託運單號。',
  POINTS_SHIPMENT_VERSION_CONFLICT: '配送資料已被更新，已重新讀取，請再次核對。', POINTS_SHIPMENT_STATE_INVALID: '配送狀態不允許此操作。',
  POINTS_SHIPMENT_INPUT_INVALID: '配送資料格式不正確（查件網址須為 HTTPS）。', POINTS_FULFILLMENT_NOT_OPEN: '出貨功能尚未開放。',
  POINTS_BATCH_INVALID: '請選擇 1 至 50 筆訂單。', POINTS_BATCH_DUPLICATE_ORDER: '批次中有重複訂單。',
  POINTS_MALL_FORBIDDEN: '目前登入身分無法執行此操作。',
  LOGISTICS_RECIPIENT_INVALID: '收件人不符物流規定：姓名須為 2～5 個中文字或 4～10 個英文字母，手機須為 09 開頭的 10 碼。',
  LOGISTICS_STORE_REQUIRED: '請用「選擇門市」從超商地圖選取取貨門市。', POINTS_CHECKOUT_NOT_OPEN: '點數交易尚未開放。',
};
export function checkoutMessage(e: any): string {
  const code = e?.error?.code;
  if (code && MESSAGES[code]) return MESSAGES[code];
  if (e?.status === 401) return '登入已過期，請重新登入。';
  if (e?.status === 403) return MESSAGES['POINTS_MALL_FORBIDDEN'];
  if (e?.status >= 400 && e?.status < 500) return '資料格式不正確，請檢查欄位後再試。';
  return '系統暫時無法確認結果。';
}
// 4xx responses are definite: the server rolled the transaction back and the key can be discarded.
export const definiteFailure = (e: any) => Number.isInteger(e?.status) && e.status >= 400 && e.status < 500;
export const checkoutState = (s: string) => ({ awaiting_payment: '待匯款', awaiting_review: '待人工核帳', paid: '運費已核帳', paid_online: '運費已線上付款',
  no_payment_required: '免運已成立', cancelled: '已取消', expired: '已逾期',
  linked_hold: '點數保留中・等待一般訂單付款', linked_released: '一般訂單取消・點數已退回' } as Record<string, string>)[s] || s;
export function orderStatusLabel(o: Pick<CheckoutOrder, 'orderStatus' | 'paymentState'>): { text: string; tone: string } {
  if (o.orderStatus === '已出貨') return { text: '已出貨', tone: 'done' };
  if (o.orderStatus === '已取消') return { text: o.paymentState === 'expired' ? '逾期未匯款・已取消' : '已取消', tone: 'muted' };
  if (o.paymentState === 'awaiting_payment') return { text: '待匯款', tone: 'warn' };
  if (o.paymentState === 'linked_hold') return { text: '等待一般訂單付款', tone: 'info' };
  if (o.paymentState === 'awaiting_review') return { text: '待人工核帳', tone: 'info' };
  if (['paid', 'paid_online', 'no_payment_required'].includes(o.paymentState)) return { text: checkoutState(o.paymentState) + '・待出貨', tone: 'ok' };
  return { text: checkoutState(o.paymentState), tone: 'muted' };
}
export const actionLabel = (a: string) => ({ submit: '提交匯款資訊', cancel: '取消訂單', confirm: '確認核帳', reject: '退回報帳',
  refund: '未出貨整單退款', expire: '逾期關閉', delivery: '儲存配送資料', ship: '確認出貨' } as Record<string, string>)[a] || a;
export const safeTrackingUrl = (u: string | null | undefined) => { try { return u && new URL(u).protocol === 'https:' ? u : null; } catch { return null; } };

@Injectable({ providedIn: 'root' })
export class PointsMallCheckoutApi {
  private http = inject(HttpClient); private points = inject(PointsService);
  private base(admin = false) { return environment.apiUrl + (admin ? '/admin' : '/member') + '/points/mall'; }
  publicCatalog(before: string | null = null) { return this.http.get<{ data: PublicMallItem[]; nextBefore: string | null }>(environment.apiUrl + '/points-mall/public/catalog', { params: before ? { before } : {} }); }
  publicItem(skuId: string) { return this.http.get<PublicMallItem>(environment.apiUrl + '/points-mall/public/items/' + encodeURIComponent(skuId)); }
  publicImage(id: string | null) { return id ? environment.apiUrl + '/points-mall/public/assets/' + encodeURIComponent(id) : '/catalog-placeholder.svg'; }
  capabilities() { return this.http.get<CheckoutCapabilities>(environment.apiUrl + '/points-mall/checkout-capabilities').pipe(timeout(5000)); }
  catalog(before: string | null = null) { return this.points.scoped(this.http.get<{ data: CheckoutProduct[]; nextBefore: string | null }>(this.base() + '/catalog', { params: before ? { before } : {} })); }
  quote(body: unknown) { return this.points.scoped(this.http.post<CheckoutQuote>(this.base() + '/quote', body).pipe(timeout(15000))); }
  list(admin: boolean, state: string | null = null, before: string | null = null) {
    return this.points.scoped(this.http.get<{ data: CheckoutOrder[]; nextBefore: string | null; serverNow: string }>(this.base(admin) + '/orders', { params: { ...(state ? { state } : {}), ...(before ? { before } : {}) } }));
  }
  order(id: string, admin = false) { return this.points.scoped(this.http.get<CheckoutOrder>(this.base(admin) + '/orders/' + encodeURIComponent(id))); }
  write(admin: boolean, action: string, body: unknown, key: string, orderId?: string) {
    const url = this.base(admin) + (action === 'redeem' ? '/redemptions' : '/orders/' + encodeURIComponent(orderId!) + '/' + action);
    return this.points.scoped(this.http.post<Record<string, unknown>>(url, body, { headers: { 'Idempotency-Key': key } }).pipe(timeout(15000)));
  }
  expirable(before: string | null = null) { return this.points.scoped(this.http.get<ExpirableList>(this.base(true) + '/expirable', { params: before ? { before } : {} })); }
  expireBatch(orderIds: string[], key: string) {
    return this.points.scoped(this.http.post<BatchResult>(this.base(true) + '/expire-batch', { orderIds }, { headers: { 'Idempotency-Key': key } }).pipe(timeout(60000)));
  }
  lookup(admin: boolean, action: string, key: string) {
    return this.points.scoped(this.http.get<{ status: string; retryAllowed: false; result?: Record<string, unknown> }>(this.base(admin) + '/' + action + '/by-request/' + encodeURIComponent(key)).pipe(timeout(10000)));
  }
}
// Opened only by the server: capabilities must report checkout-v2 enabled (production flag + preflight).
// Any error or a closed flag falls back to the existing (write-closed) pages.
export const checkoutMatch: CanMatchFn = () => {
  return inject(PointsMallCheckoutApi).capabilities().pipe(map(c => c.protocol === 'checkout-v2' && c.enabled === true), catchError(() => of(false)));
};
