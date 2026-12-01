import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from './auth';
import {
  POINTS_MALL_REFUND_CASES_UI,
  PointsMallRefundCasesApi,
  RefundCaseResolution,
  RefundReconciliationCase,
  refundCaseFeatures,
  validateRefundCase,
  validateRefundCaseLookup,
  validateRefundCaseResolution,
} from './points-mall-refund-cases';

const row: RefundReconciliationCase = {
  refundId: '51',
  orderId: '22',
  userId: '7',
  sourceLotId: '91',
  unresolvedPoints: 10,
  remainingPoints: 4,
  createdAt: '2026-11-17T00:00:00.000000Z',
};
const resolution: RefundCaseResolution = {
  refundId: '51',
  unresolvedPoints: 10,
  classifiedPoints: 10,
  remainingPoints: 0,
  status: 'resolved',
  balanceChanged: false,
};

describe('refund reconciliation case API', () => {
  let api: PointsMallRefundCasesApi;
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: POINTS_MALL_REFUND_CASES_UI, useValue: true },
        {
          provide: AuthService,
          useValue: { loginStatus$: new BehaviorSubject(false), getUser: () => ({ id: 9 }) },
        },
      ],
    });
    api = TestBed.inject(PointsMallRefundCasesApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify({ ignoreCancelled: true }));

  it('validates case identifiers, amounts, timestamps, and resolution invariants', () => {
    expect(validateRefundCase(row)).toBe(row);
    expect(validateRefundCaseResolution(resolution)).toBe(resolution);
    expect(validateRefundCaseLookup({
      status: 'committed', retryAllowed: false, result: resolution,
    }).status).toBe('committed');
    expect(() => validateRefundCase({ ...row, orderId: '2147483648' })).toThrow();
    expect(() => validateRefundCase({ ...row, remainingPoints: 11 })).toThrow();
    expect(() => validateRefundCase({ ...row, createdAt: '2026-02-31T00:00:00.000000Z' })).toThrow();
    expect(() => validateRefundCaseResolution({ ...resolution, balanceChanged: true } as never)).toThrow();
    expect(() => validateRefundCaseResolution({ ...resolution, remainingPoints: 1 })).toThrow();
    expect(() => validateRefundCaseLookup({
      status: 'not_found', retryAllowed: true,
    } as never)).toThrow();
  });

  it('requires the server capability response to explicitly enable compatible operations', () => {
    let result: unknown, failure: unknown;
    api.capabilities().subscribe({ next: value => result = value, error: error => failure = error });
    http.expectOne(request => request.url.endsWith('/refund-cases/capabilities')).flush({
      readEnabled: true, lookupEnabled: true, resolutionEnabled: true,
    });
    expect(result).toEqual({ readEnabled: true, lookupEnabled: true, resolutionEnabled: true });
    api.capabilities().subscribe({ error: error => failure = error });
    http.expectOne(request => request.url.endsWith('/refund-cases/capabilities')).flush({
      readEnabled: false, lookupEnabled: true, resolutionEnabled: true,
    });
    expect(failure).toBeTruthy();
    expect(refundCaseFeatures({
      readEnabled: true, lookupEnabled: true, resolutionEnabled: false,
    })).toEqual({ enabled: true });
    expect(refundCaseFeatures({
      readEnabled: false, lookupEnabled: false, resolutionEnabled: true,
    })).toEqual({ enabled: false });
  });

  it('loads only validated cases with cookie credentials', () => {
    let result: unknown;
    api.listOpen().subscribe(value => result = value);
    const request = http.expectOne(request => request.url.endsWith('/refund-cases'));
    expect(request.request.withCredentials).toBe(true);
    request.flush({ items: [row] });
    expect(result).toEqual({ items: [row] });
  });

  it('looks up the original key without issuing a mutation', () => {
    let result: unknown;
    api.lookup('refund-case-lookup-0001').subscribe(value => result = value);
    const request = http.expectOne(value => value.url.endsWith(
      '/refund-cases/resolutions/by-request/refund-case-lookup-0001',
    ));
    expect(request.request.method).toBe('GET');
    request.flush({ status: 'not_found', retryAllowed: false });
    expect(result).toEqual({ status: 'not_found', retryAllowed: false });
    http.expectNone(value => value.method === 'POST');
  });

  it('submits one validated classification with its original idempotency key', () => {
    let result: unknown;
    api.resolve('51', {
      classification: 'reserved',
      holdOrderId: '23',
      points: 6,
      reason: 'matched original reservation',
    }, 'refund-case-resolution-0001').subscribe(value => result = value);
    const request = http.expectOne(value => value.url.endsWith('/refund-cases/51/resolutions'));
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Idempotency-Key')).toBe('refund-case-resolution-0001');
    expect(request.request.body.entries).toEqual([{
      classification: 'reserved',
      holdOrderId: '23',
      points: 6,
      reason: 'matched original reservation',
    }]);
    request.flush({ ...resolution, status: 'open', classifiedPoints: 6, remainingPoints: 4 });
    expect(result).toEqual({ ...resolution, status: 'open', classifiedPoints: 6, remainingPoints: 4 });
  });

  it('rejects invalid client input before making a request', () => {
    let failure: unknown;
    api.resolve('51', {
      classification: 'reserved',
      holdOrderId: null,
      points: 2,
      reason: 'invalid hold',
    }, 'refund-case-resolution-0002').subscribe({ error: error => failure = error });
    expect(failure).toBeTruthy();
    http.expectNone(value => value.method === 'POST');
  });
});
