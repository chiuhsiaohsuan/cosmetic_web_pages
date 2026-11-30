import { Injectable, InjectionToken, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { map, throwError } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { PointsService } from './points';

export const POINTS_MALL_REFUND_CASES_UI = new InjectionToken<boolean>(
  'POINTS_MALL_REFUND_CASES_UI',
  { providedIn: 'root', factory: () => false },
);

export type RefundCaseClassification = 'redeemed' | 'reserved';
export interface RefundCaseEntry {
  classification: RefundCaseClassification;
  holdOrderId: string | null;
  points: number;
  reason: string;
}
export interface RefundReconciliationCase {
  refundId: string;
  orderId: string;
  userId: string;
  sourceLotId: string;
  unresolvedPoints: number;
  remainingPoints: number;
  createdAt: string;
}
export interface RefundCasesCapabilities {
  readEnabled: boolean;
  lookupEnabled: boolean;
  resolutionEnabled: boolean;
}
export interface RefundCaseResolution {
  refundId: string;
  unresolvedPoints: number;
  classifiedPoints: number;
  remainingPoints: number;
  status: 'open' | 'resolved';
  balanceChanged: false;
  replayed?: boolean;
}
export type RefundCaseLookup =
  | { status: 'not_found' | 'unresolved'; retryAllowed: false }
  | { status: 'committed'; result: RefundCaseResolution; retryAllowed: false };

const INT_MAX = 2147483647;
const UINT64_MAX = 18446744073709551615n;
const positiveId = (value: unknown, maximum: bigint): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= maximum;
const positiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= INT_MAX;
function utcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value))
    return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 23) === value.slice(0, 23);
}

export function validateRefundCase(value: RefundReconciliationCase): RefundReconciliationCase {
  if (!value || !positiveId(value.refundId, UINT64_MAX) ||
      !positiveId(value.orderId, BigInt(INT_MAX)) ||
      !positiveId(value.userId, BigInt(INT_MAX)) ||
      !positiveId(value.sourceLotId, UINT64_MAX) ||
      !positiveInt(value.unresolvedPoints) || !positiveInt(value.remainingPoints) ||
      value.remainingPoints > value.unresolvedPoints || !utcTimestamp(value.createdAt))
    throw Error('Invalid refund reconciliation case');
  return value;
}

export function validateRefundCasesCapabilities(
  value: RefundCasesCapabilities,
): RefundCasesCapabilities {
  if (!value || typeof value.readEnabled !== 'boolean' ||
      typeof value.lookupEnabled !== 'boolean' || typeof value.resolutionEnabled !== 'boolean' ||
      value.resolutionEnabled && (!value.readEnabled || !value.lookupEnabled))
    throw Error('Invalid refund case capabilities');
  return value;
}

export function refundCaseFeatures(value: unknown): { enabled: boolean } {
  try {
    const capabilities = validateRefundCasesCapabilities(value as RefundCasesCapabilities);
    return {
      enabled: capabilities.readEnabled || capabilities.lookupEnabled || capabilities.resolutionEnabled,
    };
  } catch {
    return { enabled: false };
  }
}

export function validateRefundCaseResolution(value: RefundCaseResolution): RefundCaseResolution {
  if (!value || !positiveId(value.refundId, UINT64_MAX) ||
      !positiveInt(value.unresolvedPoints) || !positiveInt(value.classifiedPoints) ||
      value.classifiedPoints > value.unresolvedPoints ||
      !Number.isSafeInteger(value.remainingPoints) || value.remainingPoints < 0 ||
      value.remainingPoints !== value.unresolvedPoints - value.classifiedPoints ||
      value.status !== (value.remainingPoints === 0 ? 'resolved' : 'open') ||
      value.balanceChanged !== false ||
      value.replayed !== undefined && typeof value.replayed !== 'boolean')
    throw Error('Invalid refund case resolution');
  return value;
}

export function validateRefundCaseLookup(value: RefundCaseLookup): RefundCaseLookup {
  if (!value || value.retryAllowed !== false ||
      !['not_found', 'unresolved', 'committed'].includes(value.status))
    throw Error('Invalid refund case request lookup');
  if (value.status !== 'committed') {
    if ('result' in value) throw Error('Invalid empty refund case lookup');
    return value;
  }
  validateRefundCaseResolution(value.result);
  return value;
}

@Injectable({ providedIn: 'root' })
export class PointsMallRefundCasesApi {
  readonly enabled = inject(POINTS_MALL_REFUND_CASES_UI);
  private http = inject(HttpClient);
  private points = inject(PointsService);
  private base = environment.apiUrl + '/admin/points/mall/refund-cases';
  private opts = { withCredentials: true };

  capabilities() {
    if (!this.enabled) return throwError(() => Error('Refund case UI is not approved'));
    return this.points.scoped(this.http.get<RefundCasesCapabilities>(
      environment.apiUrl + '/points/mall/refund-cases/capabilities', this.opts,
    ).pipe(map(validateRefundCasesCapabilities)));
  }

  listOpen() {
    if (!this.enabled) return throwError(() => Error('Refund case UI is not approved'));
    return this.points.scoped(this.http.get<{ items: RefundReconciliationCase[] }>(this.base, this.opts)
      .pipe(map(value => {
        if (!value || !Array.isArray(value.items) || value.items.length > 100)
          throw Error('Invalid refund case list');
        return { items: value.items.map(validateRefundCase) };
      })));
  }

  lookup(key: string) {
    if (!this.enabled || !validKey(key))
      return throwError(() => Error('Invalid refund case request key'));
    return this.points.scoped(this.http.get<RefundCaseLookup>(
      this.base + '/resolutions/by-request/' + encodeURIComponent(key), this.opts,
    ).pipe(map(validateRefundCaseLookup)));
  }

  resolve(refundId: string, entry: RefundCaseEntry, key: string) {
    if (!this.enabled || !positiveId(refundId, UINT64_MAX) || !validEntry(entry) || !validKey(key))
      return throwError(() => Error('Invalid refund case classification'));
    return this.points.scoped(this.http.post<RefundCaseResolution>(
      this.base + '/' + encodeURIComponent(refundId) + '/resolutions',
      { entries: [entry] },
      { ...this.opts, headers: { 'Idempotency-Key': key } },
    ).pipe(map(validateRefundCaseResolution)));
  }
}

function validKey(value: string): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9-]{16,100}$/.test(value);
}

function validEntry(value: RefundCaseEntry): boolean {
  return !!value && (value.classification === 'redeemed' && value.holdOrderId === null ||
    value.classification === 'reserved' && positiveId(value.holdOrderId, BigInt(INT_MAX))) &&
    positiveInt(value.points) && typeof value.reason === 'string' &&
    value.reason.trim().length > 0 && value.reason.trim().length <= 500 &&
    !/[\u0000-\u001f\u007f]/.test(value.reason);
}
