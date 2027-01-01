import { DestroyRef, Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { Observable, distinctUntilChanged, map, skip, takeUntil } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from './auth';
import type { RecipientAddress } from '../member/member-api';

export interface RedemptionInput { productId: string; quantity: number; addressId: string; }
export interface RedemptionQuote {
  productId: string; productName: string; quantity: number; pointsEach: number; pointsRequired: number;
  available: number; estimatedRemaining: number; address: RecipientAddress;
  shipping: { mode: string; fee: number | null; paymentStatus: string | null; blocker: string | null };
  blockers: string[]; submissionEnabled: false;
}
export interface RedemptionReceipt { orderId: number; type: 'points_redemption'; pointsSpent: number; debitTxnId: string; shippingFee: number; shippingPaymentStatus: string; }
export interface RedemptionHistory { items: Array<{ orderId: number; fulfillmentFlow?: 'legacy' | 'shipping_bank_v1'; productName: string; quantity: number; pointsSpent: number; orderStatus: string; shippingFee: number; shippingPaymentStatus: string; createdAt: string }>; nextCursor: string | null; }

export interface PointsSummary {
  pending: number;
  available: number;
  debt: number;
  expiring: { within30: number; within7: number; nextExpiryDate: string | null; nextExpiryAt?: string | null };
  lifetime: { redeemed: number; expired: number; revoked: number };
  expiredAwaitingWriteOff: number;
  timeZone: string;
  asOf: string;
}
export function validatePointsSummary(value: PointsSummary): PointsSummary {
  const values = [value?.pending, value?.available, value?.debt, value?.expiredAwaitingWriteOff,
    value?.expiring?.within30, value?.expiring?.within7,
    value?.lifetime?.redeemed, value?.lifetime?.expired, value?.lifetime?.revoked];
  if (!values.every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('Invalid integer points summary');
  if(value.expiring.nextExpiryAt!=null&&!isUtcInstant(value.expiring.nextExpiryAt))throw Error('Invalid point expiry instant');
  return value;
}
function isUtcInstant(value:unknown):value is string{return typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
export interface ExpiringLot {
  lotId: string;
  remaining: number;
  effectiveAt: string;
  expiresAt: string;
  lastValidDate: string;
  noticeWindow: number | null;
}
export interface PointsExpiring {
  items: ExpiringLot[];
  days: number;
}
export interface PendingPointsLot {lotId:string;remaining:number;maturesAt:string;awaitingActivation:boolean;}
export interface PendingPointsPage {items:PendingPointsLot[];hasMore:boolean;timeZone:string;asOf:string;}
export function validatePendingPoints(value:PendingPointsPage):PendingPointsPage{
 if(!Array.isArray(value?.items)||value.items.length>100||typeof value.hasMore!=='boolean'||value.timeZone!=='Asia/Taipei'||!isUtcInstant(value.asOf)||value.items.some(l=>typeof l.lotId!=='string'||! /^[1-9]\d{0,19}$/.test(l.lotId)||BigInt(l.lotId)>18446744073709551615n||!Number.isSafeInteger(l.remaining)||l.remaining<1||!isUtcInstant(l.maturesAt)||typeof l.awaitingActivation!=='boolean'))throw Error('Invalid pending points batches');return value;
}
export interface PointsTransaction {
  id: string;
  type: string;
  pendingDelta: number;
  availableDelta: number;
  debtDelta: number;
  orderId: string | null;
  createdAt: string;
  /** 獎勵點數 (094): why the points were given. */
  reward?: 'survey' | 'referral' | 'referral_welcome' | 'manual' | 'review' | null;
}
export interface PointsTransactionPage {
  items: PointsTransaction[];
  nextCursor: string | null;
}
export interface MallStanding {
  loggedIn: boolean;
  status: 'anonymous' | 'disabled' | 'ok' | 'unavailable';
  available?: number;
  debt?: number;
}
export interface MallItem {
  fulfillmentType?:string;
  productId: string;
  name: string;
  image: string | null;
  category: string | null;
  pointsCost: number;
  perOrderLimit: number;
  inStock: boolean;
  stockIsAdvisory: boolean;
  shipping: {
    mode: string;
    fee: number | null;
    freeShippingMinPoints: number | null;
    redeemable: boolean;
  };
  eligibility: { canRedeem: boolean; reason: string | null };
}
export interface MallList {
  items: MallItem[];
  nextCursor: string | null;
  member: MallStanding;
  redemptionOpen: boolean;
}
export interface MallDetail {
  item: MallItem;
  member: MallStanding;
}

// Distinguishes "feature off" and "service error" from a genuine empty or zero result.
export type PointsFailure = 'disabled' | 'login' | 'not_found' | 'unavailable';
export function pointsFailure(error: unknown): PointsFailure {
  const e = error as HttpErrorResponse;
  if (e?.status === 401) return 'login';
  if (e?.status === 404) return 'not_found';
  if (e?.status === 503 && e.error?.enabled === false) return 'disabled';
  return 'unavailable';
}

@Injectable({ providedIn: 'root' })
export class PointsService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  readonly identityChanges = this.auth.loginStatus$.pipe(map(logged => logged ? String(this.auth.getUser()?.id ?? '') : 'anonymous'), distinctUntilChanged(), skip(1));
  watchIdentity(clear: () => void, destroyRef: DestroyRef) { this.identityChanges.pipe(takeUntilDestroyed(destroyRef)).subscribe(clear); }
  scoped<T>(request: Observable<T>) { return request.pipe(takeUntil(this.identityChanges)); }

  private member = environment.apiUrl + '/member/points';
  private mall = environment.apiUrl + '/points-mall';
  private opts = { withCredentials: true };
  // No submission method exists until live redemption is separately authorized.
  redemptionAddresses() { return this.scoped(this.http.get<RecipientAddress[]>(environment.apiUrl + '/member/addresses', this.opts)); }
  redemptionQuote(input: RedemptionInput) { return this.scoped(this.http.post<RedemptionQuote>(this.member + '/redemptions/quote', input, this.opts)); }
  redemptionResult(key: string) { return this.scoped(this.http.get<{ status: 'committed' | 'not_found'; retryAllowed?: false; result?: RedemptionReceipt }>(this.member + '/redemptions/by-request/' + encodeURIComponent(key), this.opts)); }
  redemptionHistory(before?: string | null) { return this.scoped(this.http.get<RedemptionHistory>(this.member + '/redemptions', { ...this.opts, params: before ? new HttpParams().set('before', before) : new HttpParams() })); }

  summary() {
    return this.scoped(this.http.get<PointsSummary>(this.member + '/summary', this.opts).pipe(map(validatePointsSummary)));
  }
  pending(){return this.scoped(this.http.get<PendingPointsPage>(this.member+'/pending',this.opts).pipe(map(validatePendingPoints)));}
  expiring(days = 30) {
    return this.scoped(this.http.get<PointsExpiring>(this.member + '/expiring', {
      ...this.opts,
      params: new HttpParams().set('days', String(days)),
    }));
  }
  transactions(before?: string | null) {
    let params = new HttpParams();
    if (before) params = params.set('before', before);
    return this.scoped(this.http.get<PointsTransactionPage>(this.member + '/transactions', {
      ...this.opts,
      params,
    }));
  }
  mallItems(after?: string | null) {
    let params = new HttpParams();
    if (after) params = params.set('after', after);
    return this.scoped(this.http.get<MallList>(this.mall + '/items', { ...this.opts, params }));
  }
  mallItem(productId: string) {
    return this.scoped(this.http.get<MallDetail>(
      this.mall + '/items/' + encodeURIComponent(productId),
      this.opts,
    ));
  }
}
