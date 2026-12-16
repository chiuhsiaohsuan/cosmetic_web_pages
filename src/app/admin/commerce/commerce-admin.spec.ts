import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { AdminPayments } from './admin-payments';
import { AdminRefunds } from './admin-refunds';
import { AdminServices } from './admin-services';
import { dialogs } from '../../shared/dialog';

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
  // 綠界金流: an opened order's online payments, not part of these scenarios unless a test answers them.
  afterEach(() => { h.match((r) => r.url.includes('/commerce/ecpay/')).forEach((r) => r.flush({ items: [] })); h.verify(); });

  it('payments: separates reported transfers from orders still waiting, and confirms with the bank time', async () => {
    const f = TestBed.createComponent(AdminPayments), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [
      row({ order_id: 7, payment_status: '待確認', reported_at: iso(-1) }), row({ order_id: 8 }), row({ order_id: 9, payment_status: '已付款', order_status: '已成立' }),
    ] });
    await flush(); f.detectChanges();
    expect(c.reported().map((o) => o.lead.order_id)).toEqual([7]);
    expect(c.waiting().map((o) => o.lead.order_id)).toEqual([8]);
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

  it('payments: 綠界金流 — the order online payments, a warning while a number is open, and 向綠界查詢', async () => {
    const f = TestBed.createComponent(AdminPayments), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [
      row({ order_id: 8, online_payment: { method: 'ATM', methodName: 'ATM 轉帳', status: 'awaiting_payment', group: false } }),
    ] });
    await flush(); f.detectChanges();
    c.choose('waiting'); f.detectChanges();
    expect(f.nativeElement.querySelector('.row-head .kind').textContent.trim()).toBe('商品');
    expect(f.nativeElement.querySelector('.row-head .pay-name').textContent).toBe('ATM 轉帳');
    expect(f.nativeElement.querySelector('.row-head .pay-note').textContent).toBe('待繳費');
    const opening = c.open(c.waiting()[0]);
    h.expectOne((r) => r.url.endsWith('/commerce/orders/8')).flush({ order: row({ order_id: 8 }), items: [], refunds: [], payments: [] });
    const atm = { id: '5', method: 'ATM', methodName: 'ATM 轉帳', amount: 1000, status: 'awaiting_payment', bankCode: '812', vAccount: '9103522175887271',
      paymentNo: null, expireAt: iso(48), paidAt: null, cardLast4: null, createdAt: iso(-1), merchantTradeNo: 'CV8T1A2B3C', tradeNo: '2612151200001', simulated: false };
    h.expectOne((r) => r.url.endsWith('/commerce/ecpay/orders/8')).flush({ items: [atm] });
    await opening; await flush(); f.detectChanges();
    const text = () => f.nativeElement.textContent as string;
    expect(text()).toContain('9103522175887271'); expect(text()).toContain('CV8T1A2B3C'); expect(text()).toContain('待繳費');
    expect(text()).toContain('會員已取得 ATM 繳費帳號');
    const querying = c.queryOnline(c.online()[0]);
    h.expectOne((r) => r.url.endsWith('/commerce/ecpay/admin/payments/5/query') && r.method === 'POST')
      .flush({ item: { ...atm, status: 'paid', paidAt: iso(0), applied: true }, applied: true, reason: null });
    await flush();
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [] });
    await querying;
    expect(c.notice()).toBe('綠界回覆已付款，訂單已確認收款。');
    expect(c.openId()).toBeNull();
  });

  it('payments: one row per 合併付款 group with its total and parts; search by 訂單編號 reads that order and its group', async () => {
    const f = TestBed.createComponent(AdminPayments), c = f.componentInstance;
    f.detectChanges();
    const g = { groupId: '60', orderIds: ['60', '61', '62'], total: '2550.00',
      parts: [{ orderId: '60', kind: 'cash', amount: '870.00' }, { orderId: '61', kind: 'cash', amount: '1600.00' }, { orderId: '62', kind: 'points_shipping', amount: '80.00' }] };
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [
      row({ order_id: 61, kind: 'service', total_amount: '1600.00', reported_at: iso(-1), payment_group: g }),
      row({ order_id: 60, total_amount: '870.00', reported_at: iso(-1), payment_group: g }),
      row({ order_id: 59, reported_at: iso(-2) }),
    ] });
    await flush(); f.detectChanges();
    expect(c.reported().map((r) => r.key)).toEqual(['g60', '59']);
    const head = f.nativeElement.querySelector('.row-head') as HTMLElement;
    expect(head.querySelector('.group-id')!.textContent).toBe('合併 #60');
    expect(head.querySelector('.ids')!.textContent).toBe('#60、#61、#62');
    expect([...head.querySelectorAll('.kind-tag')].map((t) => t.textContent)).toEqual(['療程', '商品', '兌換']);
    expect(head.querySelector('.amount')!.textContent).toContain('NT$ 2,550');

    const opening = c.open(c.reported()[0]);
    h.expectOne((r) => r.url.endsWith('/commerce/orders/60')).flush({ order: row({ order_id: 60, reported_at: iso(-1) }), payment_group: g,
      items: [{ id: '1', product_name_snapshot: '玫瑰保濕精華液', quantity: 1 }], refunds: [], payments: [] });
    h.expectOne((r) => r.url.endsWith('/commerce/orders/61')).flush({ order: row({ order_id: 61, kind: 'service', reported_at: iso(-1) }), payment_group: g,
      items: [{ id: '2', product_name_snapshot: '臉部保養療程', quantity: 1 }], refunds: [], payments: [] });
    await opening; f.detectChanges();
    const body = f.nativeElement.querySelector('.row-body') as HTMLElement;
    expect([...body.querySelectorAll('.group-parts li')].map((li) => li.textContent!.replace(/\s+/g, ''))).toEqual(['#60商品NT$870', '#61療程NT$1,600', '#62兌換單運費NT$80']);
    expect(body.textContent).toContain('玫瑰保濕精華液'); expect(body.textContent).toContain('臉部保養療程');
    expect(body.querySelector('button[type=submit]')!.textContent).toContain('確認整筆收款（3 張訂單）');

    c.searchText = '#61';
    const searching = c.search();
    const req = h.expectOne((r) => r.url.endsWith('/commerce/orders') && r.params.get('orderId') === '61');
    req.flush({ items: [row({ order_id: 61, kind: 'service', payment_status: '已付款', order_status: '已成立', payment_group: g }),
      row({ order_id: 60, payment_status: '已付款', order_status: '已成立', payment_group: g })] });
    await searching; f.detectChanges();
    expect(c.rows().length).toBe(1);
    expect(f.nativeElement.querySelector('.row-head .when').textContent.trim()).toBe('已收款');
    c.clearSearch();
    h.expectOne((r) => r.url.endsWith('/commerce/orders') && !r.params.has('orderId')).flush({ items: [] });
  });

  it('refunds: shows how the order was paid; a card payment of a group is refunded in part at ECPay', async () => {
    const f = TestBed.createComponent(AdminRefunds), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/commerce/admin/refunds')).flush({ items: [
      { id: '3', order_id: '60', goods_amount: '870.00', shipping_amount: '0.00', reason: '不想要了', status: 'requested', created_at: iso(-1), items: [] }] });
    await flush(); f.detectChanges();
    c.toggle(c.pending()[0]);
    const g = { groupId: '60', orderIds: ['60', '61'], total: '2470.00' };
    h.expectOne((r) => r.url.endsWith('/commerce/orders/60')).flush({ order: row({ order_id: 60, total_amount: '870.00', payment_status: '已付款' }), payment_group: g, items: [], refunds: [], payments: [] });
    h.expectOne((r) => r.url.endsWith('/commerce/ecpay/orders/60')).flush({ items: [
      { id: '9', method: 'Credit', methodName: '信用卡', amount: 2470, status: 'paid', group: true, cardLast4: '2222', paidAt: iso(-20), tradeNo: '2612151455001', merchantTradeNo: 'G60T1' }] });
    await flush(); f.detectChanges();
    const text = (f.nativeElement.textContent as string).replace(/\s+/g, '');
    expect(text).toContain('信用卡（卡號末四碼2222）');
    expect(text).toContain('2612151455001');
    expect(text).toContain('#60：這筆款項也包含#61，整筆NT$2,470；本訂單NT$870');
    expect(text).toContain('部分退刷NT$870（不是整筆）');
    expect(text).toContain('請先在綠界廠商後台完成退刷');
  });

  it('refunds: 線上刷退 sends the card refund (after confirming) and reloads; an unanswered attempt hides it', async () => {
    const f = TestBed.createComponent(AdminRefunds), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/commerce/admin/refunds')).flush({ cardRefund: true, items: [
      { id: '3', order_id: '60', goods_amount: '300.00', shipping_amount: 0, reason: '過敏', status: 'requested', created_at: iso(-1), items: [] }] });
    await flush(); f.detectChanges();
    c.toggle(c.pending()[0]);
    h.expectOne((r) => r.url.endsWith('/commerce/orders/60')).flush({ order: row({ order_id: 60, total_amount: '560.00', payment_status: '已付款' }), payment_group: null, items: [], refunds: [], payments: [] });
    h.expectOne((r) => r.url.endsWith('/commerce/ecpay/orders/60')).flush({ items: [
      { id: '9', method: 'Credit', methodName: '信用卡', amount: 560, status: 'paid', group: false, cardLast4: '2222', paidAt: iso(-20), tradeNo: '2612151455001', merchantTradeNo: 'P60T1' }] });
    await flush(); f.detectChanges();
    const text = (f.nativeElement.textContent as string).replace(/\s+/g, '');
    expect(text).toContain('刷退NT$300並完成退款');
    expect(text).toContain('這是部分退款');
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const sending = c.cardRefund(c.pending()[0]);
    await flush();
    expect(confirm.mock.calls[0][0]).toContain('末四碼 2222');
    const post = h.expectOne((r) => r.method === 'POST' && r.url.endsWith('/commerce/admin/refunds/3/card-refund'));
    post.flush({ refundId: '3', status: 'approved', cardRefund: { actions: 'R', reference: '綠界刷退 2612151455001' } });
    await flush();
    h.expectOne((r) => r.url.endsWith('/commerce/admin/refunds')).flush({ cardRefund: true, items: [
      { id: '3', order_id: '60', goods_amount: '300.00', shipping_amount: 0, reason: '過敏', status: 'requested', items: [], card_refund: { status: 'sending', amount: 300, actions: null, rtnMsg: null } }] });
    await sending; f.detectChanges();
    expect(c.notice()).toContain('已刷退並登錄完成');
    c.source.set({ detail: {} as never, online: { method: 'Credit', amount: 560 } as never });
    expect(c.canCardRefund(c.pending()[0])).toBe(false);
  });

  it('refunds: a part of a card payment made today says from which day it can be refunded online, and waits', async () => {
    const f = TestBed.createComponent(AdminRefunds), c = f.componentInstance;
    const tomorrow = new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10);
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/commerce/admin/refunds')).flush({ cardRefund: true, items: [
      { id: '3', order_id: '60', goods_amount: '300.00', shipping_amount: 0, reason: '過敏', status: 'requested', created_at: iso(-1), items: [], card_refund_from: tomorrow }] });
    await flush(); f.detectChanges();
    expect(f.nativeElement.querySelector('.row-head .wait-tag').textContent).toBe('明天可刷退');
    c.toggle(c.pending()[0]);
    h.expectOne((r) => r.url.endsWith('/commerce/orders/60')).flush({ order: row({ order_id: 60, total_amount: '560.00', payment_status: '已付款' }), payment_group: null, items: [], refunds: [], payments: [] });
    h.expectOne((r) => r.url.endsWith('/commerce/ecpay/orders/60')).flush({ items: [
      { id: '9', method: 'Credit', methodName: '信用卡', amount: 560, status: 'paid', group: false, cardLast4: '2222', paidAt: iso(0), tradeNo: '2612151455001', merchantTradeNo: 'P60T1' }] });
    await flush(); f.detectChanges();
    const button = [...f.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) => b.textContent!.includes('刷退 NT$')) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(f.nativeElement.textContent).toContain(tomorrow.slice(5).replace('-', '/') + ' 起才能線上刷退');
    await c.cardRefund(c.pending()[0]);
    h.expectNone((r) => r.url.endsWith('/card-refund'));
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
