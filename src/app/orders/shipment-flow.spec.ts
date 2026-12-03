import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { Orders } from './orders';
import { AdminOrders } from '../admin/orders/admin-orders';
import { Order, OrderService } from '../services/order';
import { AdminOrderService } from '../services/admin-order';

const legacy: Order = {
  id: 1,
  user_id: 1,
  receiver_name: 'Test',
  receiver_phone: '123',
  receiver_email: 'a@example.com',
  receiver_address: 'Local',
  total_amount: 100,
  order_status: '已成立',
  payment_status: '已付款',
  created_at: '2026-10-01',
  paid_at: null,
  shipped_at: null,
  completed_at: null,
  cancel_reason: null,
  cancelled_at: null,
  items: [],
};
describe('member shipment display', () => {
  it('renders old orders without shipment data or empty tracking links', async () => {
    await TestBed.configureTestingModule({
      imports: [Orders],
      providers: [
        provideRouter([]),
        { provide: OrderService, useValue: { getMyOrders: () => of([legacy]) } },
      ],
    }).compileComponents();
    const f = TestBed.createComponent(Orders);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('尚無配送資料');
    expect(f.nativeElement.querySelector('a[target="_blank"]')).toBeNull();
  });
  it('labels manual data and opens tracking with noopener', async () => {
    const order = {
      ...legacy,
      shipments: [
        {
          id: 1,
          carrier_name: 'Carrier',
          tracking_number: 'T1',
          tracking_url: 'https://carrier.example.test/track',
          logistics_status: '待交寄',
          status_updated_at: '2026-10-01',
          source: 'manual',
        },
      ],
    };
    await TestBed.configureTestingModule({
      imports: [Orders],
      providers: [
        provideRouter([]),
        { provide: OrderService, useValue: { getMyOrders: () => of([order]) } },
      ],
    }).compileComponents();
    const f = TestBed.createComponent(Orders);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('人工更新，非物流即時資訊');
    const link = f.nativeElement.querySelector('a[target="_blank"]');
    expect(link.rel).toContain('noopener');
    expect(link.href).toBe('https://carrier.example.test/track');
  });
});
describe('admin shipment actions', () => {
  const list = { data: [], total: 0, totalPages: 1 };
  it('keeps server state when save fails and displays an error', async () => {
    await TestBed.configureTestingModule({
      imports: [AdminOrders],
      providers: [provideRouter([]),
        {
          provide: AdminOrderService,
          useValue: {
            getOrders: () => of(list),
            saveShipment: () => throwError(() => ({ error: { message: '儲存失敗' } })),
          },
        },
      ],
    }).compileComponents();
    const f = TestBed.createComponent(AdminOrders),
      c = f.componentInstance;
    c.selectedOrder.set(legacy);
    c.saveDelivery();
    expect(c.selectedOrder()).toBe(legacy);
    expect(c.saving()).toBe(false);
    expect(c.shipmentMessage()).toBe('儲存失敗');
  });
  it('does not bypass confirmation through the legacy dispatch action without saved delivery data', async () => {
    let calls = 0;
    const pending = new Subject();
    await TestBed.configureTestingModule({
      imports: [AdminOrders],
      providers: [provideRouter([]),
        {
          provide: AdminOrderService,
          useValue: {
            getOrders: () => of(list),
            dispatch: () => {
              calls++;
              return pending;
            },
          },
        },
      ],
    }).compileComponents();
    const c = TestBed.createComponent(AdminOrders).componentInstance;
    c.selectedOrder.set(legacy);
    c.saveDelivery(true);
    c.saveDelivery(true);
    expect(calls).toBe(0);
    expect(c.saving()).toBe(false);
    expect(c.shipmentMessage()).toContain('請先填寫並儲存');
    pending.complete();
  });
});
