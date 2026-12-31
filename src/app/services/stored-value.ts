import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

/** 療程儲值金 (schema 091). */
export interface StoredValuePlan { id: string; name: string; payAmount: number; bonusAmount: number; active: boolean; sortOrder: number; version: string;
  /** 上架期間 (092): Taipei dates, both inclusive; null = no limit. period: today before / inside / after them. */
  startDate?: string | null; endDate?: string | null; period?: 'upcoming' | 'current' | 'ended' }
/** A plan as the public treatment page sees it. */
export interface PublicStoredValuePlan { id: string; name: string; payAmount: number; bonusAmount: number; endDate: string | null }
export type StoredValueEntryKind = 'topup' | 'spend' | 'spend_return' | 'refund_return' | 'withdraw';
export interface StoredValueEntry { id: string; kind: StoredValueEntryKind; principal: number; bonus: number; amount: number; balance: number; orderId: string | null; orderNo: string | null; note: string | null; createdAt: string }
export interface StoredValueTopup {
  id: string; planName: string | null; payAmount: number; bonusAmount: number; method: 'Credit' | 'ATM' | 'CVS' | 'shop';
  status: 'started' | 'awaiting_payment' | 'paid' | 'failed'; bankCode: string | null; vAccount: string | null; paymentNo: string | null;
  cardLast4: string | null; note: string | null; expireAt: string | null; paidAt: string | null; createdAt: string; expired: boolean;
}
export interface StoredValueBalance { principal: number; bonus: number; total: number }
export interface StoredValueView extends Partial<StoredValueBalance> { available: boolean; plans?: StoredValuePlan[]; entries?: StoredValueEntry[]; topups?: StoredValueTopup[] }
/** What an order took from the balance (null when none). */
export interface OrderStoredValue { used: number; principal: number; bonus: number; due: number }
export interface StoredValueAccountRow { userId: string; memberNo: string | null; name: string; principal: number; bonus: number; total: number; updatedAt: string | null }
export interface StoredValueAccountDetail extends StoredValueBalance { userId: string; memberNo: string | null; name: string; entries: StoredValueEntry[]; topups: StoredValueTopup[] }

/** How each entry reads in 儲值紀錄. */
export const ENTRY_LABEL: Record<StoredValueEntryKind, string> = {
  topup: '儲值', spend: '支付療程', spend_return: '訂單取消退回', refund_return: '療程退款退回', withdraw: '退還儲值金',
};
export const TOPUP_METHOD_LABEL: Record<StoredValueTopup['method'], string> = { Credit: '信用卡', ATM: 'ATM 轉帳', CVS: '超商代碼', shop: '門市儲值' };
/** 付款方式 of an order paid (in whole or part) with the balance. */
export function storedValuePayLabel(sv: OrderStoredValue | null | undefined, other: string): string {
  if (!sv || !sv.used) return other;
  return sv.due > 0 ? '儲值金＋' + other : '儲值金';
}

@Injectable({ providedIn: 'root' })
export class StoredValueApi {
  private http = inject(HttpClient);
  private base = environment.apiUrl + '/commerce';
  private key() { return new HttpHeaders({ 'Idempotency-Key': crypto.randomUUID() }); }

  view() { return firstValueFrom(this.http.get<StoredValueView>(this.base + '/stored-value')); }
  /** 療程頁: the plans on sale today (public, visitors too). */
  publicPlans() { return firstValueFrom(this.http.get<{ items: PublicStoredValuePlan[] }>(this.base + '/stored-value/plans')); }
  /** Back from 綠界 (or opening the page with a top-up open): ask 綠界 about it. */
  refresh() { return firstValueFrom(this.http.post<{ checked: boolean; status?: string }>(this.base + '/stored-value/refresh', {})); }
  /** Pay an unpaid treatment order with the balance (all of it, or as much as there is). */
  useForOrder(orderId: string) {
    return firstValueFrom(this.http.post<{ orderId: string; used: number; due: number; paid: boolean; balance: number }>(
      this.base + '/orders/' + encodeURIComponent(orderId) + '/stored-value', {}, { headers: this.key() }));
  }

  // 後台
  plans() { return firstValueFrom(this.http.get<{ available: boolean; items: StoredValuePlan[] }>(this.base + '/admin/stored-value/plans')); }
  savePlan(body: Partial<Omit<StoredValuePlan, 'version'>> & { expectedVersion?: string }) { return firstValueFrom(this.http.post<{ id: string }>(this.base + '/admin/stored-value/plans', body)); }
  accounts(q = '') {
    return firstValueFrom(this.http.get<{ available: boolean; totals?: { principal: number; bonus: number; members: number }; items: StoredValueAccountRow[] }>(
      this.base + '/admin/stored-value/accounts', { params: q ? { q } : {} }));
  }
  account(userId: string) { return firstValueFrom(this.http.get<StoredValueAccountDetail>(this.base + '/admin/stored-value/accounts/' + encodeURIComponent(userId))); }
  shopTopup(userId: string, body: { planId?: number; payAmount?: number; bonusAmount?: number; note?: string }) {
    return firstValueFrom(this.http.post<{ topupId: string; balance: StoredValueBalance }>(this.base + '/admin/stored-value/accounts/' + encodeURIComponent(userId) + '/topup', body, { headers: this.key() }));
  }
  withdraw(userId: string, body: { note: string; expectedPrincipal: number; expectedBonus: number }) {
    return firstValueFrom(this.http.post<{ refundedPrincipal: number; forfeitedBonus: number }>(this.base + '/admin/stored-value/accounts/' + encodeURIComponent(userId) + '/withdraw', body, { headers: this.key() }));
  }
}
