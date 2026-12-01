import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { MallCartStore } from './mall-cart';
import { AuthService } from '../services/auth';

const item = { skuId: '42', familyId: '7', name: '護手霜', label: '標準', description: '', imageId: '9', pointsEach: 300, stock: 5, perOrderLimit: 2, startsAt: null, endsAt: null };

describe('points cart', () => {
  let h: HttpTestingController;
  let user: object | null = { id: 6, role: 'member' };
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: AuthService, useValue: { getUser: () => user, loginStatus$: of(true) } }] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());

  it('keeps items per member, caps quantities at the per-order limit, and guests cannot add', () => {
    const cart = TestBed.inject(MallCartStore);
    expect(cart.add(item, 1)).toBe(true);
    cart.add(item, 5);
    expect(cart.items()[0].quantity).toBe(2);
    expect(cart.totalPoints()).toBe(600);
    expect(JSON.parse(localStorage.getItem('mall-cart:6')!)[0].skuId).toBe('42');
    user = null; cart.sync();
    expect(cart.items()).toEqual([]);
    expect(cart.add(item, 1)).toBe(false);
    user = { id: 6, role: 'member' };
  });

  it('a linked redemption carries the general order and no shipping fee of its own', async () => {
    const cart = TestBed.inject(MallCartStore);
    cart.add(item, 1);
    const pending = cart.redeem('post', { recipientName: '王' }, '501');
    const quote = h.expectOne((r) => r.url.endsWith('/member/points/mall/quote'));
    quote.flush({ request: { items: [{ skuId: '42', quantity: 1 }], destination: { recipientName: '王' }, deliveryCode: 'post', expectedShippingFee: '80.00' },
      totalPoints: 300, shippingFee: '80.00', paymentRequired: true, reservation: false, serverNow: '' });
    await Promise.resolve(); await Promise.resolve();
    const redeem = h.expectOne((r) => r.url.endsWith('/member/points/mall/redemptions'));
    expect(redeem.request.body).toEqual(expect.objectContaining({ linkedOrderId: '501', expectedShippingFee: '0.00', deliveryCode: 'post' }));
    redeem.flush({ orderId: '900', paymentState: 'linked_hold' });
    expect((await pending).orderId).toBe('900');
    expect(cart.items()).toEqual([]);
  });
});
