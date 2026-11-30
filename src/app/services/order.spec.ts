import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';

import { OrderService } from './order';

describe('OrderService', () => {
  let service: OrderService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],});
    service = TestBed.inject(OrderService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
  it('uses SKU cancellation with a stable request key while legacy cancellation retains its API', () => {
    const http = TestBed.inject(HttpTestingController);
    service.cancelOrder(7, '買錯商品', true).subscribe();
    const first = http.expectOne(r => r.url.endsWith('/v2/orders/7/cancel'));
    const key = first.request.headers.get('Idempotency-Key');
    expect(key).toBeTruthy(); expect(first.request.body).toEqual({ reason: '買錯商品' });
    first.flush({ cancelled: true });
    service.cancelOrder(7, '買錯商品', true).subscribe();
    const second = http.expectOne(r => r.url.endsWith('/v2/orders/7/cancel'));
    expect(second.request.headers.get('Idempotency-Key')).toBe(key); second.flush({ cancelled: true });
    service.cancelOrder(8, '買錯商品').subscribe();
    const legacy = http.expectOne(r => r.url.endsWith('/orders/8/status'));
    expect(legacy.request.method).toBe('PUT'); legacy.flush({}); http.verify();
  });
  it('sends the selected category with cookies, never a caller-controlled member id',()=>{
    service.getMyOrders('cancelled').subscribe();
    const http=TestBed.inject(HttpTestingController);
    const req=http.expectOne(r=>r.url.endsWith('/orders/my'));
    expect(req.request.params.get('category')).toBe('cancelled');expect(req.request.params.has('user_id')).toBe(false);expect(req.request.withCredentials).toBe(true);
    req.flush([]);http.verify();
  });
  it('loads owned detail through the existing API with credentials',()=>{
    service.getOrder(7).subscribe();const http=TestBed.inject(HttpTestingController);
    const req=http.expectOne(r=>r.url.endsWith('/orders/7'));expect(req.request.method).toBe('GET');expect(req.request.withCredentials).toBe(true);req.flush({id:7});http.verify();
  });
});
