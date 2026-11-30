import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { AdminPayments } from './admin-payments';
import { AdminRefunds } from './admin-refunds';
import { AdminServices } from './admin-services';

const iso = (offsetHours: number) => new Date(Date.now() + offsetHours * 3600_000).toISOString();
const row = (over: object) => ({ id: 1, order_id: 1, kind: 'physical', order_status: '待付款', payment_status: '未付款', total_amount: '1000.00',
  receiver_name: '王小美', created_at: iso(-5), payment_due_at: iso(5), reported_at: null, bank_received_at: null, refund_state: 'none', ...over });
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('admin commerce pages', () => {
  let h: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());

  it('payments: separates reported transfers from orders still waiting, and confirms with the bank time', async () => {
    const f = TestBed.createComponent(AdminPayments), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [
      row({ order_id: 7, payment_status: '待確認', reported_at: iso(-1) }), row({ order_id: 8 }), row({ order_id: 9, payment_status: '已付款', order_status: '已成立' }),
    ] });
    await flush(); f.detectChanges();
    expect(c.reported().map((o) => o.order_id)).toEqual([7]);
    expect(c.waiting().map((o) => o.order_id)).toEqual([8]);
    expect(f.nativeElement.textContent).toContain('待核對');

    const opening = c.open(c.reported()[0]);
    h.expectOne((r) => r.url.endsWith('/commerce/orders/7')).flush({ order: row({ order_id: 7, reported_at: iso(-1) }), items: [], refunds: [],
      payments: [{ id: 1, payer_name: '王小美', account_last5: '12345', amount: '1000.00', status: '待確認' }] });
    await opening;
    const t = new Date(Date.now() - 3600_000 + 8 * 3600_000).toISOString().slice(0, 16);
    c.bankReceivedAt = t;
    const confirming = c.confirm();
    await flush();
    const post = h.expectOne((r) => r.url.endsWith('/admin/orders/7/confirm-payment'));
    expect(post.request.headers.has('Idempotency-Key')).toBe(true);
    post.flush({ orderId: '7', status: 'paid' });
    await flush();
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [] });
    await confirming;
    expect(c.notice()).toContain('#7 已確認收款');
  });

  it('payments: refuses a bank time after the payment deadline without calling the server', async () => {
    const f = TestBed.createComponent(AdminPayments), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [row({ order_id: 7, reported_at: iso(-1), payment_due_at: iso(-2) })] });
    await flush();
    const opening = c.open(c.reported()[0]);
    h.expectOne((r) => r.url.endsWith('/commerce/orders/7')).flush({ order: row({ order_id: 7, payment_due_at: iso(-2) }), items: [], refunds: [], payments: [] });
    await opening;
    c.bankReceivedAt = new Date(Date.now() - 3600_000 + 8 * 3600_000).toISOString().slice(0, 16);
    await c.confirm();
    expect(c.error()).toContain('超過付款期限');
  });

  it('refunds: approving requires a refund reference', async () => {
    const f = TestBed.createComponent(AdminRefunds), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/admin/refunds')).flush({ items: [{ id: '3', order_id: '7', goods_amount: '500.00', shipping_amount: 60, reason: '過敏', status: 'requested' }] });
    await flush(); f.detectChanges();
    expect(c.pending().length).toBe(1);
    await c.approve(c.pending()[0]);
    expect(c.error()).toContain('退款憑證');
    h.expectNone((r) => r.url.includes('/decision'));
  });

  it('services: offers only 療程 categories, uploads the image, creates the treatment and opens it in the editor', async () => {
    const f = TestBed.createComponent(AdminServices), c = f.componentInstance;
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush({
      divisions: [{ id: '1', code: 'beauty', name: '美妝', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
        { id: '2', code: 'treatment', name: '療程', sort_order: 3, is_active: true, show_in_nav: true, version: '1' }],
      groups: [{ id: '10', division_id: '1', name: '保養', slug: 'beauty-care', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
        { id: '11', division_id: '2', name: '護理', slug: 'treatment-care', sort_order: 0, is_active: true, show_in_nav: true, version: '1' }],
      categories: [{ id: '20', division_id: '1', group_id: '10', name: '精華液', slug: 'beauty-serum', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
        { id: '21', division_id: '2', group_id: '11', name: '臉部護理', slug: 'treatment-face', sort_order: 0, is_active: true, show_in_nav: true, version: '1' }] });
    await flush(); f.detectChanges();
    expect(c.categories()).toEqual([{ id: '21', label: '護理 / 臉部護理' }]);
    Object.assign(c.form, { name: '保濕護理 60 分鐘', categoryId: '21', price: '1800', memberPrice: '1500' });
    (c as unknown as { image: File }).image = new File(['x'], 'a.png', { type: 'image/png' });
    const creating = c.create();
    await flush();
    h.expectOne((r) => r.url.endsWith('/assets')).flush({ assetId: '55', status: 'staged' });
    await flush();
    const post = h.expectOne((r) => r.method === 'POST' && r.url.endsWith('/admin/services'));
    expect(post.request.body).toEqual(expect.objectContaining({ name: '保濕護理 60 分鐘', categoryId: '21', mainAssetId: '55', price: '1800', memberPrice: '1500' }));
    expect(post.request.body.code).toMatch(/^SV[0-9A-Z]+$/);
    post.flush({ productId: '9', familyId: '4' });
    await creating;
    expect(navigate).toHaveBeenCalledWith(['/admin/products/families', '4'], expect.objectContaining({ state: { notice: expect.stringContaining('療程已建立') } }));
  });
});
