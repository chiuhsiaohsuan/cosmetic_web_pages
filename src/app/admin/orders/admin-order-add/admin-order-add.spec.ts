import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { AdminOrderAdd } from './admin-order-add';
import { CategoryService } from '../../../services/category';
import { ProductService } from '../../../services/product';
import { AdminMemberService } from '../../../services/admin-member';
import { AdminOrderService } from '../../../services/admin-order';
describe('admin order creation inside order management', () => {
  const createOrder = vi.fn((..._args: any[]) => of({}));
  function setup() {
    TestBed.configureTestingModule({
      imports: [AdminOrderAdd],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: CategoryService,
          useValue: { adminList: () => of([{ id: 1, group_id: 1 }]), groups: () => of([]) },
        },
        {
          provide: ProductService,
          useValue: {
            getProducts: () =>
              of([{ id: 701, category_id: 1, name: 'Synthetic', price: 100, stock: 2 }]),
          },
        },
        { provide: AdminMemberService, useValue: { getUsers: () => of([]) } },
        { provide: AdminOrderService, useValue: { createOrder } },
      ],
    });
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const f = TestBed.createComponent(AdminOrderAdd);
    f.detectChanges();
    return f.componentInstance;
  }
  beforeEach(() => createOrder.mockClear());
  it('clears a stale product selection when changing classification', () => {
    const c = setup();
    c.orderForm.patchValue({ selectedProductId: 701 as any });
    c.changeProductFilter('group', '2');
    expect(c.filteredProducts()).toEqual([]);
    expect(c.orderForm.value.selectedProductId).toBeNull();
  });
  it('rejects fractional quantity and cumulative stock overflow', () => {
    const c = setup();
    c.orderForm.patchValue({ selectedProductId: 701 as any, selectedQuantity: 1.5 });
    c.addItem();
    expect(c.items()).toEqual([]);
    c.orderForm.patchValue({ selectedQuantity: 2 });
    c.addItem();
    expect(c.items()[0].quantity).toBe(2);
    c.orderForm.patchValue({ selectedProductId: 701 as any, selectedQuantity: 1 });
    c.addItem();
    expect(c.items()[0].quantity).toBe(2);
  });
  it('builds county/district/detail address and sends only product IDs and quantities to the existing transaction API', () => {
    const c = setup();
    c.orderForm.patchValue({
      receiver_name: 'Synthetic',
      receiver_phone: '0900000000',
      receiver_address: '合成路一號',
      selectedProductId: 701 as any,
      selectedQuantity: 1,
    });
    c.addItem();
    c.createOrder();
    expect(createOrder).not.toHaveBeenCalled();
    c.changeCounty(c.counties[0]);
    c.district.set(c.districts()[0].district);
    c.createOrder();
    expect(createOrder).toHaveBeenCalledOnce();
    const body: any = createOrder.mock.calls[0][0];
    expect(body.receiver_address).toBe(c.county() + c.district() + '合成路一號');
    expect(body.items).toEqual([{ product_id: 701, quantity: 1 }]);
    c.changeCounty(c.counties[1]);
    expect(c.district()).toBe('');
  });
});
