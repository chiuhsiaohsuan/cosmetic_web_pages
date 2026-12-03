import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { Order, Shipment } from './order';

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
