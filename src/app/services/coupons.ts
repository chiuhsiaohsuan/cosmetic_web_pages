import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

/** 優惠券 (schema 063). */
export type DiscountType = 'amount' | 'percent' | 'free_shipping';
/** 適用對象 (087): 商品, 療程 (單堂與包堂) or 商品與療程. */
export type CouponScope = 'goods' | 'treatment' | 'all';
export const SCOPE_LABEL: Record<CouponScope, string> = { goods: '商品', treatment: '療程', all: '商品與療程' };
/** 不限時間 (087): an open-ended coupon or wallet entry ends in year 9999. */
export const openEnded = (iso: string | null | undefined) => !!iso && iso >= '9999-01-01';
export interface CouponTerms { discountType: DiscountType; amountOff: number | null; percentOff: number | null; maxDiscount: number | null; minAmount: number | null; scope?: CouponScope; scopeLabel?: string; }
export type WalletStatus = 'available' | 'used' | 'expired' | 'disabled';
export interface WalletCoupon extends CouponTerms {
  id: string; name: string; source: 'birthday' | 'first_order' | 'first_treatment' | 'manual' | 'referral_welcome' | 'referral_reward' | 'code' | 'tier_upgrade'; status: WalletStatus;
  validFrom: string; validUntil: string; usedOrderId: string | null;
}
export interface Wallet { available: WalletCoupon[]; others: WalletCoupon[]; }
/** 可使用的優惠券: one of the member's coupons checked against this order (usable with what it takes off, or why not). */
export interface CouponOption extends CouponTerms {
  memberCouponId: string; name: string; validUntil: string; usable?: boolean; discount?: string; freeShipping?: boolean; message?: string;
}
/** What checkout sends with the quote. */
export type CouponChoice = { code: string } | { memberCouponId: string };
/** The coupon a quote applied (money as strings). */
export interface AppliedCoupon { couponId: string; memberCouponId: string | null; name: string; code: string | null; discountType: DiscountType; discount: string; shippingWaived: string; }

export type CouponKind = 'code' | 'member';
export type AutoIssue = 'none' | 'birthday' | 'first_order' | 'first_treatment' | 'referral_welcome' | 'referral_reward' | 'tier_blue' | 'tier_red';
/** 使用對象: 藍鑽以上 / 紅鑽 are 會員等級 (084). */
export type CouponAudience = 'all' | 'members' | 'blue' | 'red';
export interface AdminCoupon extends CouponTerms {
  id: string; name: string; campaignTag: string; kind: CouponKind; scope?: CouponScope; code: string | null; autoIssue: AutoIssue; audience: CouponAudience;
  validDays: number | null; totalLimit: number | null; perBuyerLimit: number | null; startsAt: string; endsAt: string; noEnd?: boolean;
  isEnabled: boolean; version: string; used: number; issued: number;
  /** 未取消訂單的成效：筆數、折抵（含免運）與訂單金額，皆為整數元。 */
  orders: number; discountTotal: number; salesTotal: number;
}
export interface CouponInput {
  kind: CouponKind; scope: CouponScope; name: string; campaignTag?: string; code?: string; audience?: CouponAudience; autoIssue?: AutoIssue; discountType: DiscountType;
  amountOff?: number | null; percentOff?: number | null; maxDiscount?: number | null; minAmount?: number | null;
  validDays?: number | null; totalLimit?: number | null; perBuyerLimit?: number | null; startsAt: string; endsAt?: string; noEnd?: boolean; isEnabled: boolean; version?: string;
}
export interface CouponUsage {
  page: number; more: boolean; issued: number; issuedUsed: number;
  items: { orderId: string; status: 'active' | 'released'; discount: number; shippingWaived: number; buyer: string; createdAt: string; releasedAt: string | null }[];
}
export interface IssueResult { given: number; already: number; notFound: string[]; }

export const SOURCE_LABEL: Record<WalletCoupon['source'], string> = { birthday: '生日券', first_order: '首購券', first_treatment: '療程首次體驗券', manual: '會員優惠券', referral_welcome: '推薦好友禮', referral_reward: '推薦好友獎勵', code: '優惠代碼', tier_upgrade: '等級升級禮' };
export const AUTO_LABEL: Record<AutoIssue, string> = { none: '後台手動發放', birthday: '生日券（生日月份自動發放）', first_order: '首購券（自動發給尚未購物的會員）', first_treatment: '療程首次體驗券（自動發給尚未購買療程的會員，限單堂）',
  referral_welcome: '推薦好友・新會員券（以推薦碼註冊時發放）', referral_reward: '推薦好友・推薦人券（好友第一筆訂單完成時發放）',
  tier_blue: '藍鑽升級禮（升級為藍鑽會員時發放）', tier_red: '紅鑽升級禮（升級為紅鑽會員時發放）' };
export const AUDIENCE_LABEL: Record<CouponAudience, string> = { all: '所有人（含訪客）', members: '限會員', blue: '限藍鑽以上會員', red: '限紅鑽會員' };

const money = (n: number) => 'NT$' + n.toLocaleString('en-US');
/** 15 → 「85 折」, 10 → 「9 折」 (the price paid, as Taiwanese shops say it). */
export function zhe(percentOff: number): string {
  const paid = 100 - percentOff;
  return (paid % 10 === 0 ? String(paid / 10) : String(paid)) + ' 折';
}
/** One line for what a coupon gives: 「折 NT$100・滿 NT$1,000 可用」. */
export function couponTerms(t: CouponTerms): string {
  const what = t.discountType === 'amount' ? `折 ${money(t.amountOff ?? 0)}`
    : t.discountType === 'percent' ? `${zhe(t.percentOff ?? 0)}${t.maxDiscount ? `（最多折 ${money(t.maxDiscount)}）` : ''}`
    : '免運費';
  return t.minAmount ? `${what}・滿 ${money(t.minAmount)} 可用` : what;
}

@Injectable({ providedIn: 'root' })
export class CouponsApi {
  private http = inject(HttpClient);
  private base = environment.apiUrl;
  wallet() { return this.http.get<Wallet>(`${this.base}/member/coupons`); }
  /** 新增優惠碼: keeps a typed 優惠代碼 with the member's coupons. */
  claim(code: string) { return this.http.post<CouponTerms & { name: string; validUntil: string }>(`${this.base}/member/coupons/claim`, { code }); }
  adminList() { return this.http.get<{ items: AdminCoupon[] }>(`${this.base}/admin/coupons`); }
  create(v: CouponInput) { return this.http.post<{ id: string }>(`${this.base}/admin/coupons`, v); }
  update(id: string, v: CouponInput) { return this.http.put<{ id: string }>(`${this.base}/admin/coupons/${id}`, v); }
  /** Deletes a switched-off coupon (064); its record stays for orders and given coupons, and is no longer listed. */
  remove(id: string, version: string) { return this.http.delete<{ deleted: true }>(`${this.base}/admin/coupons/${id}`, { params: { version } }); }
  issue(id: string, emails: string, batchId: string) { return this.http.post<IssueResult>(`${this.base}/admin/coupons/${id}/issue`, { emails, batchId }); }
  /** 會員等級 (084): every active member of this tier and up. */
  issueToTier(id: string, tier: 'white' | 'blue' | 'red', batchId: string) { return this.http.post<IssueResult>(`${this.base}/admin/coupons/${id}/issue`, { tier, batchId }); }
  usage(id: string, page: number) { return this.http.get<CouponUsage>(`${this.base}/admin/coupons/${id}/usage`, { params: { page } }); }
}
