import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../../services/auth';
import { POINTS_MALL_REFUND_CASES_UI } from '../../services/points-mall-refund-cases';
import { PointsMallRefundCases } from './refund-cases';

const item = {
  refundId: '51',
  orderId: '22',
  userId: '7',
  sourceLotId: '91',
  unresolvedPoints: 10,
  remainingPoints: 10,
  createdAt: '2026-11-17T00:00:00.000000Z',
};
const capabilities = { readEnabled: true, lookupEnabled: true, resolutionEnabled: true };

describe('admin refund reconciliation cases', () => {
  let http: HttpTestingController;
  let login: BehaviorSubject<boolean>;
  beforeEach(() => {
    login = new BehaviorSubject(false);
    TestBed.configureTestingModule({
      imports: [PointsMallRefundCases],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: POINTS_MALL_REFUND_CASES_UI, useValue: true },
        {
          provide: AuthService,
          useValue: { loginStatus$: login.asObservable(), getUser: () => ({ id: 9 }) },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify({ ignoreCancelled: true }));

  function page(rows = [item], caps = capabilities) {
    const fixture = TestBed.createComponent(PointsMallRefundCases);
    fixture.detectChanges();
    http.expectOne(request => request.url.endsWith('/refund-cases/capabilities'))
      .flush(caps);
    http.expectOne(request => request.url.endsWith('/refund-cases')).flush({ items: rows });
    fixture.detectChanges();
    return fixture;
  }

  it('only displays a disabled state when server capabilities are closed', () => {
    const fixture = TestBed.createComponent(PointsMallRefundCases);
    fixture.detectChanges();
    http.expectOne(request => request.url.endsWith('/refund-cases/capabilities'))
      .flush({ readEnabled: false, lookupEnabled: false, resolutionEnabled: false });
    fixture.detectChanges();
    expect(fixture.componentInstance.items()).toEqual([]);
    expect(fixture.componentInstance.canWrite()).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('尚未開放');
    http.expectNone(request => request.url.endsWith('/refund-cases'));
  });

  it('reviews a partial reserved attribution, submits once, and reflects remaining points', () => {
    const fixture = page();
    const component = fixture.componentInstance;
    component.select(item);
    component.changeClassification('reserved');
    component.holdOrderId.set('23');
    component.pointsAmount.set('4');
    component.reason.set('比對原始預留明細');
    component.reviewEntry();
    expect(component.review()?.entry).toEqual({
      classification: 'reserved',
      holdOrderId: '23',
      points: 4,
      reason: '比對原始預留明細',
    });
    component.submit();
    const request = http.expectOne(value => value.url.endsWith('/refund-cases/51/resolutions'));
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Idempotency-Key')).toMatch(/^[a-z0-9-]{16,100}$/i);
    expect(request.request.body.entries[0].points).toBe(4);
    request.flush({
      refundId: '51', unresolvedPoints: 10, classifiedPoints: 4, remainingPoints: 6,
      status: 'open', balanceChanged: false,
    });
    http.expectOne(value => value.url.endsWith('/refund-cases')).flush({
      items: [{ ...item, remainingPoints: 6 }],
    });
    fixture.detectChanges();
    expect(component.unknown()).toBe(false);
    expect(component.pointsAmount()).toBe('6');
    expect(component.reason()).toBe('');
    expect(component.message()).toContain('會員欠點未變更');
    expect(fixture.nativeElement.textContent).toContain('剩餘未分類');
  });

  it('rejects invalid case attribution locally without posting', () => {
    const fixture = page();
    const component = fixture.componentInstance;
    component.select(item);
    component.changeClassification('reserved');
    component.pointsAmount.set('11');
    component.reason.set('沒有預留證據');
    component.reviewEntry();
    expect(component.review()).toBeNull();
    expect(component.error()).toContain('不得超過案件剩餘額');
    component.submit();
    http.expectNone(request => request.method === 'POST');
  });

  it('keeps classification disabled when the server only approves read and lookup', () => {
    const fixture = page([item], {
      readEnabled: true, lookupEnabled: true, resolutionEnabled: false,
    });
    const component = fixture.componentInstance;
    component.select(item);
    component.pointsAmount.set('2');
    component.reason.set('已核對');
    component.reviewEntry();
    component.submit();
    expect(component.canWrite()).toBe(false);
    expect(component.review()).toBeNull();
    http.expectNone(request => request.method === 'POST');
  });

  it('freezes an uncertain submission and only clears it after matching original-key lookup', () => {
    const fixture = page();
    const component = fixture.componentInstance;
    component.select(item);
    component.pointsAmount.set('10');
    component.reason.set('已核對原始兌換流水');
    component.reviewEntry();
    component.submit();
    const post = http.expectOne(value => value.url.endsWith('/refund-cases/51/resolutions'));
    const originalKey = post.request.headers.get('Idempotency-Key')!;
    post.flush({ outcome: 'unknown' }, { status: 503, statusText: 'Unknown' });
    expect(component.unknown()).toBe(true);

    component.lookup();
    http.expectOne(value => value.url.endsWith('/resolutions/by-request/' + originalKey))
      .flush({ status: 'not_found', retryAllowed: false });
    expect(component.unknown()).toBe(true);
    http.expectNone(value => value.method === 'POST');

    component.lookup();
    http.expectOne(value => value.url.endsWith('/resolutions/by-request/' + originalKey))
      .flush({
        status: 'committed',
        retryAllowed: false,
        result: {
          refundId: '51', unresolvedPoints: 10, classifiedPoints: 10, remainingPoints: 0,
          status: 'resolved', balanceChanged: false,
        },
      });
    http.expectOne(value => value.url.endsWith('/refund-cases')).flush({ items: [] });
    fixture.detectChanges();
    expect(component.unknown()).toBe(false);
    expect(component.review()).toBeNull();
    expect(component.message()).toContain('未重送交易');
    http.expectNone(value => value.method === 'POST');
  });

  it('clears case data and pending request state when administrator identity changes', () => {
    const fixture = page();
    const component = fixture.componentInstance;
    component.select(item);
    component.pointsAmount.set('10');
    component.reason.set('已核對');
    component.reviewEntry();
    component.submit();
    http.expectOne(value => value.url.endsWith('/refund-cases/51/resolutions'))
      .flush({}, { status: 503, statusText: 'Unknown' });
    expect(component.unknown()).toBe(true);
    login.next(true);
    expect(component.items()).toEqual([]);
    expect(component.unknown()).toBe(false);
    expect(component.review()).toBeNull();
    expect(component.identityChanged()).toBe(true);
  });
});
