import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import type { OrderCategory } from '../orders/order-category';

export interface OrderItem {
  snapshot_status?: 'captured'|'legacy_unknown';
  sku_snapshot?: {familyId:string;skuId:string;name:string;label:string;code?:string;options?:unknown;unitPrice:string;productKind:string;fulfillmentKind:string}|null;
  product_id: number;
  product_name: string;
  quantity: number;
  price: number;
  subtotal: number;
}

export interface Shipment {
  shipped_at_basis?: 'UTC' | null;
  delivered_at_basis?: 'UTC' | null;
  status_updated_at_basis?: 'UTC' | null;
  id: number;
  order_id: number;
  carrier_name: string;
  carrier_code: string;
  tracking_number: string;
  tracking_url: string;
  logistics_status: '待交寄' | '運送中' | '配送中' | '已送達' | '配送異常' | '退回';
  shipped_at: string | null;
  delivered_at: string | null;
  status_updated_at: string | null;
  source: 'manual' | 'integration';
  created_at: string;
  updated_at: string;
}
/** 綠界物流 on an order (schema 061): store or address, parcel number, latest status; admin-only fields optional. */
export interface OrderLogistics {
  service: 'UNIMARTC2C' | 'FAMIC2C' | 'HILIFEC2C' | 'TCAT' | 'POST';
  carrier: string;
  storePickup: boolean;
  store: { id: string; name: string; address: string } | null;
  booked: boolean;
  trackingNumber: string;
  status: string;
  statusKind: 'shipped' | 'arriving' | 'delivered' | 'returned' | 'problem' | null;
  statusAt: string | null;
  receiverName?: string; receiverPhone?: string; zip?: string | null; address?: string | null;
  logisticsId?: string | null; merchantTradeNo?: string | null; statusCode?: number | null; bookedAt?: string | null;
  lastError?: string | null; /** 綠界 has no such parcel: automatic status checks stopped. */ notFound?: boolean; needsNewStore?: boolean; canBook?: boolean; version?: string;
  /** The pickup store closed and the member picked this one; it waits for ECPay (or the shop). */
  requestedStore?: { id: string; name: string; address: string | null } | null;
  storeChangedAt?: string | null; storeUpdateByApi?: boolean;
}
/** Answer to a new pickup store: changed now, or kept until the shop finishes it (back_office = 萊爾富). */
export interface StoreChange { changed: boolean; pending: null | 'shop' | 'back_office'; logistics: OrderLogistics }
/** An order waiting for its 綠界 parcel, for the batch list. */
export interface PendingLogistics extends OrderLogistics {
  orderId: string; createdAt: string; redemption: boolean; ready: boolean; stage: 'to_book' | 'booked' | 'unpaid';
}
export interface Order {
  /** 綠界金流: paid online (or an ATM account / 超商代碼 still waiting); a 合併付款 group shares one payment. */
  online_payment?: { method: string; methodName: string; status: 'paid' | 'awaiting_payment'; group: boolean } | null;
  /** 合併付款: orders of one checkout paid together (group number = smallest order id). */
  payment_group?: { groupId: string; orderIds: string[]; total: string; parts?: { orderId: string; kind: 'cash' | 'points_shipping'; amount: string }[] } | null;
  logistics?: OrderLogistics | null;
  shipped_at_basis?: 'UTC' | null;
  dispatch_version?: string | null;
  payments?: Array<{id: number; payer_name: string; account_last5: string; amount: number; status: string; submitted_at: string; confirmed_at: string | null}>;
  payment_method?: 'bank_transfer' | 'cash_on_delivery' | 'points';
  order_type?: 'cash' | 'points_redemption';
  /** Mixed checkout: the other order shipped together (cash order ↔ points redemption). */
  linked_order_id?: string | null;
  /** Delivery method the customer chose at checkout (null for older orders). */
  delivery?: { code: string; label: string; destination: 'address' | 'store' } | null;
  redemption?: { product_name_snapshot: string | null; quantity: number; points_each: number; points_spent: number; debit_txn_id: string; shipping_mode: string; shipping_fee: number; shipping_payment_status: string } | null;
  shipments?: Shipment[];
  customer_received_at?: string | null;
  id: number;
  user_id: number | null;
  user_name?: string;
  /** 'guest' for 訪客結帳 orders. */
  buyer_role?: string;

  receiver_name: string;
  receiver_phone: string;
  receiver_email: string;
  receiver_address: string;

  total_amount: number;

  order_status: string;
  payment_status: string;

  created_at: string;
  paid_at: string | null;

  shipped_at: string | null;
  completed_at: string | null;

  cancel_reason: string | null;
  cancelled_at: string | null;

  items: OrderItem[];
}

@Injectable({
  providedIn: 'root',
})
export class OrderService {
  private http = inject(HttpClient);
  private skuCancelKeys = new Map<string, string>();

  private apiUrl = `${environment.apiUrl}/orders`;

  // 取得我的訂單
  getMyOrders(category: OrderCategory = 'all') {
    return this.http.get<Order[]>(`${this.apiUrl}/my`, {
      withCredentials: true,
      params: { category },
    });
  }

  getOrder(id: number) {
    return this.http.get<Order>(`${this.apiUrl}/${id}`, { withCredentials: true });
  }

  // 更新訂單狀態
  updateStatus(id: number, orderStatus: string) {
    return this.http.put(
      `${this.apiUrl}/${id}/status`,
      {
        order_status: orderStatus,
      },
      {
        withCredentials: true,
      },
    );
  }

  // 取消訂單
  cancelOrder(orderId: number, reason: string, skuOrder = false) {
    if (skuOrder) {
      const request = JSON.stringify([orderId, reason]);
      if (!this.skuCancelKeys.has(request)) this.skuCancelKeys.set(request, crypto.randomUUID());
      return this.http.post(`${environment.apiUrl}/v2/orders/${orderId}/cancel`, { reason }, {
        withCredentials: true, headers: { 'Idempotency-Key': this.skuCancelKeys.get(request)! },
      });
    }
    return this.http.put(
      `${this.apiUrl}/${orderId}/status`,
      {
        order_status: '已取消',
        cancel_reason: reason,
      },
      {
        withCredentials: true,
      },
    );
  }
}
