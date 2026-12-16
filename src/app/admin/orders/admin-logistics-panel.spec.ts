import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AdminLogisticsPanel } from './admin-logistics-panel';
import { Order, OrderLogistics } from '../../services/order';
import { dialogs } from '../../shared/dialog';
import { logisticsStageLabel } from './logistics-stage';

const logistics = (over: Partial<OrderLogistics> = {}): OrderLogistics => ({
  service: 'UNIMARTC2C', carrier: '7-ELEVEN 交貨便', storePickup: true, store: { id: '131386', name: '測試門市', address: '臺北市測試路一號' },
  booked: false, trackingNumber: '', status: '', statusKind: null, statusAt: null, receiverName: '王小明', receiverPhone: '0987654321',
  zip: null, address: null, logisticsId: null, lastError: null, needsNewStore: false, canBook: true, version: '1', ...over,
});
const order = (over: Partial<Order> = {}) => ({ id: 41, order_status: '已成立', payment_status: '已付款', payment_method: 'bank_transfer',
  shipments: [], logistics: logistics(), ...over }) as unknown as Order;

describe('admin 綠界物流 panel', () => {
  let h: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AdminLogisticsPanel], providers: [provideHttpClient(), provideHttpClientTesting()] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());
  const mount = (o: Order) => {
    const f = TestBed.createComponent(AdminLogisticsPanel);
    f.componentRef.setInput('order', o);
    f.detectChanges();
    return f;
  };

  it('books after confirmation, sending the version and only changed fields', async () => {
    const f = mount(order()), c = f.componentInstance;
    let changed = 0; c.changed.subscribe(() => changed++);
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    expect(f.nativeElement.textContent).toContain('建立綠界物流單');
    c.form.storeId = '222222';
    const done = c.book();
    await Promise.resolve(); await Promise.resolve();
    const req = h.expectOne((r) => r.url.endsWith('/orders/41/logistics/book'));
    expect(req.request.body).toEqual({ expectedVersion: '1', storeId: '222222' });
    req.flush(logistics({ booked: true, trackingNumber: 'D88697983005' }));
    await done;
    expect(c.message()).toContain('D88697983005');
    expect(changed).toBe(1);
    expect(confirm).toHaveBeenCalled();
  });

  it('step bar and next step follow the parcel: book, drop off (no label once dispatched), arrived, picked up', () => {
    const steps = (f: ReturnType<typeof mount>) => [...f.nativeElement.querySelectorAll('.logistics-steps li')].map((li: Element) => (li.className.includes('current') ? '>' : li.className.includes('done') ? '+' : '-') + li.textContent?.trim());
    const book = mount(order());
    expect(steps(book)).toEqual(['>建立物流單', '-超商寄件', '-運送中', '-已取件']);
    const drop = mount(order({ logistics: logistics({ booked: true, trackingNumber: 'D1' }) }));
    expect(steps(drop)[1]).toBe('>超商寄件');
    expect(drop.nativeElement.querySelector('.logistics-next').textContent).toContain('將包裹拿至 7-ELEVEN 寄件');
    expect(drop.nativeElement.textContent).toContain('交貨便代碼');
    const shipped = [{ id: 1, shipped_at: '2026-12-09T03:00:00Z', source: 'ecpay', logistics_status: '運送中' }];
    const arrived = mount(order({ shipments: shipped, logistics: logistics({ booked: true, trackingNumber: 'D1', statusKind: 'arriving', status: '已到店' }) } as never));
    expect(steps(arrived)[2]).toBe('>已到店');
    expect(arrived.nativeElement.textContent).not.toContain('列印託運單');
    expect(arrived.nativeElement.textContent).toContain('綠界回報交寄後自動確認');
    const done = mount(order({ shipments: [{ ...shipped[0], logistics_status: '已送達', delivered_at: '2026-12-10T03:00:00Z' }], logistics: logistics({ booked: true, trackingNumber: 'D1', statusKind: 'delivered' }) } as never));
    expect(steps(done).every((x) => x.startsWith('+'))).toBe(true);
    expect(logisticsStageLabel(order())).toBe('待建立物流單');
    expect(logisticsStageLabel(order({ logistics: logistics({ booked: true }) }))).toBe('待寄件（超商）');
    expect(logisticsStageLabel(order({ logistics: null } as never))).toBe('');
  });
  it('unpaid orders cannot be booked; 中華郵政 needs a weight', async () => {
    const unpaid = mount(order({ payment_status: '未付款' }));
    expect(unpaid.nativeElement.textContent).toContain('確認收款後即可建立物流單');
    const post = mount(order({ logistics: logistics({ service: 'POST', carrier: '中華郵政', storePickup: false, store: null, zip: '110', address: '臺北市信義區市府路一號' }) }));
    await post.componentInstance.book();
    expect(post.componentInstance.message()).toContain('包裹重量');
  });

  it('booked: label and status buttons; a problem parcel can be booked again', () => {
    const f = mount(order({ logistics: logistics({ booked: true, trackingNumber: 'D1', status: '退貨', statusKind: 'problem' }) }));
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('列印託運單'); expect(f.nativeElement.querySelector('button[aria-label="更新物流狀態"]')?.textContent?.trim()).toBe('↻'); expect(text).toContain('重新建立物流單');
  });

  const closed = (over: Partial<OrderLogistics> = {}) => logistics({ booked: true, trackingNumber: 'D1', status: '取件門市關轉，請重選門市',
    statusKind: 'problem', needsNewStore: true, canBook: false, storeUpdateByApi: true, version: '3', ...over });
  it('store closed: waits for the member; no second parcel is offered', () => {
    const f = mount(order({ logistics: closed() })), text = f.nativeElement.textContent as string;
    expect(text).toContain('已通知會員重新選擇門市');
    const buttons = [...f.nativeElement.querySelectorAll('button')].map((b) => (b as HTMLElement).textContent);
    expect(buttons.some((t) => /建立/.test(t ?? ''))).toBe(false); expect(text).not.toContain('向綠界更新取件門市');
  });
  it('store closed: the member picked a store; the shop asks ECPay to move the parcel', async () => {
    const f = mount(order({ logistics: closed({ requestedStore: { id: '222222', name: '新門市', address: '新北市' } }) })), c = f.componentInstance;
    let changed = 0; c.changed.subscribe(() => changed++);
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    expect(f.nativeElement.textContent).toContain('會員已改選');
    const done = c.changeStore(false);
    await Promise.resolve(); await Promise.resolve();
    const req = h.expectOne((r) => r.url.endsWith('/orders/41/logistics/store'));
    expect(req.request.body).toEqual({ expectedVersion: '3' });
    req.flush({ changed: true, pending: null, logistics: closed({ needsNewStore: false, store: { id: '222222', name: '新門市', address: '新北市' } }) });
    await done;
    expect(c.message()).toContain('新門市'); expect(changed).toBe(1);
  });
  it('store closed at 萊爾富: changed in ECPay back office, then recorded here', async () => {
    const f = mount(order({ logistics: closed({ service: 'HILIFEC2C', storeUpdateByApi: false, requestedStore: { id: '1234', name: '萊爾富新店', address: null } }) })), c = f.componentInstance;
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('綠界廠商後台'); expect(text).not.toContain('向綠界更新取件門市');
    const done = c.changeStore(true);
    await Promise.resolve(); await Promise.resolve();
    const req = h.expectOne((r) => r.url.endsWith('/orders/41/logistics/store'));
    expect(req.request.body).toEqual({ expectedVersion: '3', manual: true });
    req.flush({ message: '物流資料已被更新，請重新整理後再試' }, { status: 409, statusText: 'Conflict' });
    await done;
    expect(c.message()).toContain('重新整理');
  });
});
