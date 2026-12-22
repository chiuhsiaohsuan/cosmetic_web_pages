import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AdminLogisticsBatch } from './admin-logistics-batch';
import { PendingLogistics } from '../../services/order';
import { dialogs } from '../../shared/dialog';

const item = (orderId: string, over: Partial<PendingLogistics> = {}): PendingLogistics => ({
  orderId, createdAt: '2026-12-09 10:00:00', redemption: false, ready: true, stage: 'to_book',
  service: 'UNIMARTC2C', carrier: '7-ELEVEN 交貨便', storePickup: true, store: { id: '131386', name: '測試門市', address: '臺北市' },
  booked: false, trackingNumber: '', status: '', statusKind: null, statusAt: null, receiverName: '王小明', needsNewStore: false, ...over,
});

describe('admin 綠界批次出貨', () => {
  let h: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AdminLogisticsBatch], providers: [provideHttpClient(), provideHttpClientTesting()] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());
  const mount = async (items: PendingLogistics[]) => {
    const f = TestBed.createComponent(AdminLogisticsBatch);
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/orders/logistics/pending')).flush({ items });
    await f.whenStable(); f.detectChanges();
    return f;
  };

  it('lists the orders; those to book are picked; unpaid ones cannot be picked', async () => {
    const f = await mount([item('41'), item('42', { stage: 'unpaid', ready: false }), item('43', { stage: 'booked', booked: true, trackingNumber: 'D3' })]);
    const c = f.componentInstance;
    expect(c.toBook().map((i) => i.orderId)).toEqual(['41']);
    expect(f.nativeElement.querySelectorAll('tbody input[type=checkbox]').length).toBe(2);
    expect(f.nativeElement.textContent).toContain('建立物流單（1 筆）');
    c.toggle('43'); f.detectChanges();
    expect(c.printGroups()).toEqual([{ carrier: '7-ELEVEN 交貨便', ids: ['43'] }]);
  });

  it('the 待建單 tab leaves out orders booked earlier but keeps the ones just booked for printing', async () => {
    const f = TestBed.createComponent(AdminLogisticsBatch);
    f.componentRef.setInput('embedded', true);
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/orders/logistics/pending')).flush({ items: [item('41'), item('43', { stage: 'booked', booked: true, trackingNumber: 'D3' })] });
    await f.whenStable(); f.detectChanges();
    const c = f.componentInstance;
    expect(c.shown().map((i) => i.orderId)).toEqual(['41']);
    expect(f.nativeElement.textContent).not.toContain('已建立，待寄件');
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const done = c.book();
    await Promise.resolve(); await Promise.resolve();
    h.expectOne((r) => r.url.endsWith('/orders/logistics/book-batch')).flush({ results: [{ orderId: '41', ok: true, trackingNumber: 'D1' }], booked: 1 });
    await Promise.resolve(); await Promise.resolve();
    h.expectOne((r) => r.url.endsWith('/orders/logistics/pending')).flush({ items: [item('41', { stage: 'booked', booked: true, trackingNumber: 'D1' }), item('43', { stage: 'booked', booked: true, trackingNumber: 'D3' })] });
    await done; f.detectChanges();
    expect(c.shown().map((i) => i.orderId)).toEqual(['41']);
    expect(c.printGroups()).toEqual([{ carrier: '7-ELEVEN 交貨便', ids: ['41'] }]);
  });

  it('批次列印託運單 lists only booked orders, all picked, with no booking button', async () => {
    const f = TestBed.createComponent(AdminLogisticsBatch);
    f.componentRef.setInput('mode', 'print');
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/orders/logistics/pending')).flush({ items: [item('41'), item('43', { stage: 'booked', booked: true }), item('45', { stage: 'booked', booked: true, service: 'FAMIC2C', carrier: '全家店到店' })] });
    await f.whenStable(); f.detectChanges();
    const c = f.componentInstance;
    expect(c.shown().map((i) => i.orderId)).toEqual(['43', '45']);
    expect(c.printGroups().map((g) => g.ids)).toEqual([['43'], ['45']]);
    const text = f.nativeElement.textContent;
    expect(text).toContain('批次列印託運單');
    expect(text).not.toContain('建立物流單（');
  });

  it('books the picked orders with one 郵局 weight and shows each result', async () => {
    const f = await mount([item('41'), item('44', { service: 'POST', carrier: '中華郵政', storePickup: false, store: null, address: '臺北市' })]);
    const c = f.componentInstance;
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    await c.book();
    expect(c.message()).toContain('包裹重量');
    c.weightKg = 1.5;
    let changed = 0; c.changed.subscribe(() => changed++);
    const done = c.book();
    await Promise.resolve(); await Promise.resolve();
    const req = h.expectOne((r) => r.url.endsWith('/orders/logistics/book-batch'));
    expect(req.request.body).toEqual({ orderIds: ['41', '44'], weightKg: 1.5 });
    req.flush({ results: [{ orderId: '41', ok: true, trackingNumber: 'D1' }, { orderId: '44', ok: false, message: '收件地址格式錯誤' }], booked: 1 });
    await Promise.resolve(); await Promise.resolve();
    h.expectOne((r) => r.url.endsWith('/orders/logistics/pending')).flush({ items: [] });
    await done;
    expect(c.results().length).toBe(2); expect(c.message()).toContain('已建立 1 筆'); expect(changed).toBe(1);
  });

  it('prints one carrier per page', async () => {
    const f = await mount([item('43', { stage: 'booked', booked: true }), item('45', { stage: 'booked', booked: true, service: 'FAMIC2C', carrier: '全家店到店' })]);
    const c = f.componentInstance;
    c.toggle('43'); c.toggle('45');
    expect(c.printGroups().map((g) => g.carrier)).toEqual(['7-ELEVEN 交貨便', '全家店到店']);
    vi.spyOn(window, 'open').mockReturnValue(null);
    const done = c.print(['43']);
    h.expectOne((r) => r.url.endsWith('/orders/logistics/print-batch')).flush({ action: 'https://logistics-stage.ecpay.com.tw/Express/PrintUniMartC2COrderInfo', fields: { MerchantID: '2000933' } });
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    await done;
    expect(submit).toHaveBeenCalled();
  });
});
