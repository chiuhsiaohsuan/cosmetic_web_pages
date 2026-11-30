import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject } from 'rxjs';
import { CartService } from './cart';
import { AuthService } from './auth';
import { environment } from '../../enviroments/enviroment';
describe('guest and member cart pricing and isolation', () => {
  let http: HttpTestingController, cart: CartService, user: any, status: BehaviorSubject<boolean>;
  const product = {
    id: 7,
    name: 'Synthetic',
    price: 1000,
    member_price: 800,
    stock: 10,
    quantity: 2,
  };
  const row = (quantity = 2) => ({
    id: 70,
    product_id: 7,
    name: 'Synthetic',
    price: 800,
    regular_price: 1000,
    member_price: 800,
    quantity,
  });
  const url = environment.apiUrl + '/cart';
  beforeEach(() => {
    user = null;
    status = new BehaviorSubject(false);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { loginStatus$: status, getUser: () => user } },
      ],
    });
    cart = TestBed.inject(CartService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  function login(id = 1) {
    user = { id, role: 'member' };
    status.next(true);
    cart.loadCart(id);
  }
  it('guest and member decimal totals use cents with no floating accumulation',()=>{
    cart.addToCart({...product,price:'29.99',member_price:'19.99',quantity:2});
    expect(cart.regularTotal()).toBe(59.98);
    expect(cart.totalPrice()).toBe(59.98);
    cart.isMember.set(true);
    expect(cart.memberTotal()).toBe(39.98);
    expect(cart.memberDiscount()).toBe(20);
    expect(cart.lineTotal({...product,price:'29.99',member_price:'19.99',quantity:2})).toBe('39.98');
  });
  it('guest can shop at general price without a network write', () => {
    cart.addToCart(product);
    expect(cart.totalPrice()).toBe(2000);
    expect(cart.potentialSavings()).toBe(400);
    expect(cart.memberDiscount()).toBe(0);
    http.expectNone((r) => r.url.includes('/cart'));
    cart.increaseQuantity(7);
    expect(cart.totalPrice()).toBe(3000);
    cart.removeFromCart(7);
    expect(cart.cartItems()).toEqual([]);
  });
  it('guest can recover from stock warnings by reducing quantity',()=>{
    cart.addToCart({...product,stock:2});cart.increaseQuantity(7);expect(cart.error()).toContain('庫存不足');cart.decreaseQuantity(7);expect(cart.error()).toBe('');expect(cart.totalQuantity()).toBe(1);
  });
  it('member cart displays regular total less explicit member discount', () => {
    login();
    http.expectOne(url + '/1').flush([row()]);
    expect(cart.regularTotal()).toBe(2000);
    expect(cart.totalPrice()).toBe(1600);
    expect(cart.memberDiscount()).toBe(400);
  });
  it('login merges quantities with absolute server cart amounts and reloads canonical prices', () => {
    cart.addToCart(product);
    login();
    http.expectOne(url + '/1').flush([row(1)]);
    const merge = http.expectOne(url + '/set-items');
    expect(merge.request.body).toEqual({ items: [{ product_id: 7, quantity: 3 }] });
    merge.flush({});
    http.expectOne(url + '/1').flush([row(3)]);
    expect(cart.totalQuantity()).toBe(3);
    expect(cart.totalPrice()).toBe(2400);
    expect(cart.error()).toBe('');
  });
  it('uncertain merge does not auto retry; reading matching absolute quantities resolves it', () => {
    cart.addToCart(product);
    login();
    http.expectOne(url + '/1').flush([]);
    http.expectOne(url + '/set-items').error(new ProgressEvent('error'));
    expect(cart.error()).toContain('不會自動重送');
    http.expectNone(url + '/set-items');
    cart.loadCart(1);
    http.expectOne(url + '/1').flush([row()]);
    expect(cart.hasGuestMerge()).toBe(false);
    expect(cart.totalQuantity()).toBe(2);
    http.expectNone(url + '/set-items');
  });
  it('failed merge can be explicitly repeated with the same absolute quantity', () => {
    cart.addToCart(product);
    login();
    http.expectOne(url + '/1').flush([row(1)]);
    http
      .expectOne(url + '/set-items')
      .flush({ message: 'synthetic failure' }, { status: 500, statusText: 'error' });
    cart.loadCart(1);
    http.expectOne(url + '/1').flush([row(1)]);
    expect(cart.canRetryMerge()).toBe(true);
    cart.mergeGuest();
    const retry = http.expectOne(url + '/set-items');
    expect(retry.request.body.items[0].quantity).toBe(3);
    retry.flush({});
    http.expectOne(url + '/1').flush([row(3)]);
  });
  it('switching identity discards stale private responses and guest merge state', () => {
    login(1);
    const old = http.expectOne(url + '/1');
    login(2);
    expect(cart.cartItems()).toEqual([]);
    old.flush([row()]);
    expect(cart.cartItems()).toEqual([]);
    http.expectOne(url + '/2').flush([]);
    expect(cart.totalPrice()).toBe(0);
  });
  it('logout never converts a member cart into a public guest cart', () => {
    login();
    const request = http.expectOne(url + '/1');
    user = null;
    status.next(false);
    request.flush([row()]);
    expect(cart.cartItems()).toEqual([]);
    expect(cart.isMember()).toBe(false);
  });
  it('switching accounts while a quantity write is pending does not leave the new account busy',()=>{
    login();http.expectOne(url+'/1').flush([row()]);cart.increaseQuantity(70);
    const oldWrite=http.expectOne(url+'/update/70');expect(cart.busy()).toBe(true);
    login(2);expect(cart.busy()).toBe(false);expect(cart.cartItems()).toEqual([]);
    oldWrite.flush({});http.expectNone(url+'/1');http.expectOne(url+'/2').flush([]);expect(cart.cartItems()).toEqual([]);
  });
});
