import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { Order, OrderLogistics, PendingLogistics, Shipment, StoreChange } from './order';

export type OrderStatus = '待付款' | '已成立' | '已出貨' | '已完成' | '已取消';

export interface AdminOrderListResponse {
  data: Order[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Orders per delivery method under the same filters (without the delivery filter); code 'none' = not recorded. */
  deliveries?: { code: string; label: string; total: number }[];
}

/** 代收對帳 checked against 綠界 (one query per parcel): what 綠界 collected and paid out for each order. */
export interface CodCheckItem {
  orderId: string; amount: number; collectionAmount: number | null; allocateAmount: number | null; allocateDate: string | null; chargeFee: number | null;
  state: 'allocated' | 'pending' | 'mismatch' | 'missing' | 'error'; message?: string;
}
export interface CodCheck {
  from: string; to: string; checked: number; skipped: number; allocated: number; fees: number;
  counts: Record<CodCheckItem['state'], number>; items: CodCheckItem[];
}
export interface OrderExportRow {
  orderNo: string; createdAt: string; orderStatus: string; paymentMethod: string; paymentStatus: string; paidAt: string; shippedAt: string; completedAt: string;
  buyer: string; memberName: string; receiverName: string; receiverPhone: string; receiverEmail: string; delivery: string; address: string;
  items: string; quantity: number; goods: number; shippingFee: number; discount: number; total: number; coupon: string; cancelReason: string;
}
export interface CodCollection {
  from: string;
  to: string;
  count: number;
  total: number;
  items: { orderId: string; orderNo?: string | null; receiverName: string; amount: number; collectedAt: string; subtype: string; logisticsId: string; storeName: string; trackingNumber: string; carrier: string }[];
}

@Injectable({
  providedIn: 'root',
})
export class AdminOrderService {
  saveShipment(
    id: number,
    data: Pick<
      Shipment,
      'carrier_name' | 'carrier_code' | 'tracking_number' | 'tracking_url' | 'logistics_status'
    >,
  ) {
    return this.http.put(`${this.apiUrl}/${id}/shipment`, data, { withCredentials: true });
  }
  /** 綠界物流: book the parcel (optionally with corrected receiver / store / address and parcel details). */
  bookLogistics(id: number, body: Record<string, string | number>) {
    return this.http.post<OrderLogistics>(`${this.apiUrl}/${id}/logistics/book`, body, { withCredentials: true });
  }
  /** The signed label form the browser posts to ECPay. */
  logisticsLabel(id: number) {
    return this.http.post<{ action: string; fields: Record<string, string> }>(`${this.apiUrl}/${id}/logistics/print`, {}, { withCredentials: true });
  }
  refreshLogistics(id: number) {
    return this.http.post<OrderLogistics>(`${this.apiUrl}/${id}/logistics/refresh`, {}, { withCredentials: true });
  }
  /** The pickup store closed: ask ECPay again for the member's new store, or record one changed in ECPay's back office. */
  changeLogisticsStore(id: number, body: { expectedVersion: string; manual?: boolean }) {
    return this.http.post<StoreChange>(`${this.apiUrl}/${id}/logistics/store`, body, { withCredentials: true });
  }
  /** 代收對帳: 超商取貨付款 orders picked up between two Taipei dates (YYYY-MM-DD). */
  /** 訂單匯出: orders placed in a Taipei date range, one row each. */
  exportOrders(q: { from: string; to: string; payment: string; status: string }) {
    const s = new URLSearchParams(q).toString();
    return this.http.get<{ items: OrderExportRow[] }>(`${this.apiUrl}/export?${s}`, { withCredentials: true });
  }
  codCollections(from: string, to: string) {
    return this.http.get<CodCollection>(`${this.apiUrl}/cod-collections?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { withCredentials: true });
  }
  codReconcile(from: string, to: string) {
    return this.http.post<CodCheck>(`${this.apiUrl}/cod-collections/reconcile`, { from, to }, { withCredentials: true });
  }
  pendingLogistics() {
    return this.http.get<{ items: PendingLogistics[] }>(`${this.apiUrl}/logistics/pending`, { withCredentials: true });
  }
  bookLogisticsBatch(body: { orderIds: string[]; weightKg?: number; specification?: string }) {
    return this.http.post<{ results: { orderId: string; ok: boolean; trackingNumber?: string; message?: string }[]; booked: number }>(
      `${this.apiUrl}/logistics/book-batch`, body, { withCredentials: true });
  }
  logisticsLabels(orderIds: string[]) {
    return this.http.post<{ action: string; fields: Record<string, string> }>(`${this.apiUrl}/logistics/print-batch`, { orderIds }, { withCredentials: true });
  }
  dispatch(id: number, expectedDispatchVersion: string) {
    return this.http.post(`${this.apiUrl}/${id}/dispatch`, { expected_dispatch_version: expectedDispatchVersion }, { withCredentials: true });
  }

  private apiUrl = `${environment.adminApiUrl}/orders`;

  constructor(private http: HttpClient) {}

  getOrders(page = 1, limit = 10, scope = 'all', type = 'all', orderId='', delivery = '') {
    return this.http.get<AdminOrderListResponse>(`${this.apiUrl}?page=${page}&limit=${limit}&scope=${scope}${type === 'all' ? '' : '&type=' + type}${orderId?'&order_id='+encodeURIComponent(orderId):''}${delivery ? '&delivery=' + encodeURIComponent(delivery) : ''}`, {
      withCredentials: true,
    });
  }

  getOrder(id: number) {
    return this.http.get<Order>(`${this.apiUrl}/${id}`, {
      withCredentials: true,
    });
  }

  updateStatus(
    orderId: number,
    data: {
      order_status?: OrderStatus;
      payment_status?: string;
      cancel_reason?: string;
    },
  ) {
    return this.http.put(`${this.apiUrl}/${orderId}/status`, data, {
      withCredentials: true,
    });
  }

  createOrder(
    data: {
      user_id?: number | null;
      receiver_name: string;
      receiver_phone: string;
      receiver_address: string;
      items: Array<{
        product_id: number;
        quantity: number;
      }>;
    },
    requestKey: string,
  ) {
    return this.http.post(`${this.apiUrl}`, data, {
      headers: { 'Idempotency-Key': requestKey },
      withCredentials: true,
    });
  }
}
