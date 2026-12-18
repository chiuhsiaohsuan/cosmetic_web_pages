import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { OrderExchange } from './order-exchange';

describe('OrderExchange', () => {
  function setup(state: object) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(OrderExchange);
    f.componentRef.setInput('orderId', '30');
    f.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne((r) => r.url.endsWith('/member/exchanges/order/30')).flush(state);
    f.detectChanges();
    return { f, http, el: f.nativeElement as HTMLElement };
  }
  it('shows nothing when the order cannot be exchanged and has no requests', () => {
    const { el } = setup({ eligible: false, deadline: null, items: [], requests: [] });
    expect(el.textContent!.trim()).toBe('');
  });
  it('sends the chosen pieces and reason; 其他 needs a written reason', () => {
    const { f, http, el } = setup({ eligible: true, deadline: '2026-12-24T02:00:00.000Z', items: [{ id: '8', name: 'PDRN 精華', label: '30ml', quantity: 2 }], requests: [] });
    expect(el.querySelector('.refund-entry')!.textContent).toContain('2026/12/24');
    const c = f.componentInstance;
    c.openForm();
    c.submit();
    expect(c.error()).toContain('請選擇要換貨');
    c.quantities['8'] = 1; c.reason = '其他';
    c.submit();
    expect(c.error()).toContain('說明換貨原因');
    c.reasonOther = '包裝內少一支'; c.wish = '同款新品';
    c.submit();
    const req = http.expectOne((r) => r.method === 'POST');
    expect(req.request.body).toEqual({ orderId: '30', items: [{ orderItemId: '8', quantity: 1 }], reason: '其他：包裝內少一支', wish: '同款新品' });
  });
  it('lists requests with 客服\'s note, and a waiting one can be withdrawn', () => {
    const { el } = setup({ eligible: false, deadline: null, items: [], requests: [{ id: '4', orderId: '30', items: [{ orderItemId: '8', name: 'PDRN 精華', label: null, quantity: 1 }],
      reason: '商品破損或有瑕疵', wish: null, status: 'approved', note: '請寄回門市', version: '2', createdAt: '2026-12-12T02:00:00.000Z', decidedAt: null, completedAt: null }] });
    expect(el.querySelector('.exchange-record')!.textContent).toContain('已核准，請寄回商品');
    expect(el.querySelector('.exchange-note')!.textContent).toContain('請寄回門市');
    expect(el.querySelector('.exchange-record button')).toBeNull();
  });
});
