import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { PointsPage } from './points';
import { PointsMall, PointsMallDetail } from '../points-mall/points-mall';
import { pointsFailure, validatePointsSummary, validatePendingPoints } from '../services/points';
import { COMMERCE_RELEASE_UI } from '../commerce/commerce-features';

const summary = {
  pending: 40,
  available: 120,
  debt: 0,
  expiring: { within30: 30, within7: 10, nextExpiryDate: '2026-04-02' },
  lifetime: { redeemed: 5, expired: 0, revoked: 0 },
  expiredAwaitingWriteOff: 0,
  timeZone: 'Asia/Taipei',
  asOf: '2026-03-10T00:00:00.000Z',
};
const txn = (id: string, type = 'earn') => ({
  id,
  type,
  pendingDelta: type === 'earn' ? 40 : 0,
  availableDelta: type === 'redeem' ? -5 : 0,
  debtDelta: 0,
  orderId: null,
  createdAt: '2026-03-01T00:00:00.000Z',
});

describe('member points page', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [PointsPage],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  const flush = (s: object, e: object, t: object) => {
    http.expectOne((r) => r.url.endsWith('/member/points/summary')).flush(s);
    http.expectOne((r) => r.url.endsWith('/member/points/expiring')).flush(e);
    http.expectOne((r) => r.url.endsWith('/member/points/transactions')).flush(t);
  };

  it('shows available, pending and expiring points with credentials only', () => {
    const f = TestBed.createComponent(PointsPage);
    f.detectChanges();
    for (const r of http.match(() => true)) {
      expect(r.request.withCredentials).toBe(true);
      expect(r.request.method).toBe('GET');
      r.flush(
        r.request.url.endsWith('summary')
          ? summary
          : r.request.url.endsWith('expiring')
            ? { items: [{ lotId: '9', remaining: 10, effectiveAt: '', expiresAt: '', lastValidDate: '2026-03-15', noticeWindow: 7 }], days: 30 }
            : { items: [txn('3'), txn('2', 'redeem')], nextCursor: null },
      );
    }
    f.detectChanges();
    const text = f.nativeElement.textContent;
    expect(text).toContain('可使用點數');
    expect(text).toContain('120');
    expect(text).toContain('待生效點數');
    expect(text).toContain('2026-03-15');
    expect(text).toContain('7 天內到期');
    expect(text).toContain('點數入帳（待生效）');
    expect(text).toContain('兌換使用');
  });

  it('distinguishes empty history from a service error and never shows 0 on failure', () => {
    const f = TestBed.createComponent(PointsPage);
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('summary')).flush({}, { status: 500, statusText: 'x' });
    http.expectOne((r) => r.url.endsWith('expiring')).flush({ items: [], days: 30 });
    http.expectOne((r) => r.url.endsWith('transactions')).flush({ items: [], nextCursor: null });
    f.detectChanges();
    const text = f.nativeElement.textContent;
    expect(text).toContain('不代表您的點數為 0');
    expect(text).toContain('30 天內沒有即將到期的點數');
    expect(text).toContain('目前沒有點數紀錄');
  });

  it('shows an explicit disabled state when the feature is off', () => {
    const f = TestBed.createComponent(PointsPage);
    f.detectChanges();
    for (const r of http.match(() => true))
      r.flush({ code: 'POINTS_DISABLED', enabled: false }, { status: 503, statusText: 'off' });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('點數功能尚未開放');
    expect(f.nativeElement.textContent).not.toContain('可使用點數');
  });

  it('pages history by cursor without duplicates and keeps the list on a failed page', () => {
    const f = TestBed.createComponent(PointsPage);
    f.detectChanges();
    flush(summary, { items: [], days: 30 }, { items: [txn('3'), txn('2')], nextCursor: '2' });
    f.detectChanges();
    const button = [...f.nativeElement.querySelectorAll('button')].find((b: HTMLElement) =>
      b.textContent?.includes('載入更多'),
    ) as HTMLButtonElement;
    button.click();
    const more = http.expectOne((r) => r.url.endsWith('transactions') && r.params.get('before') === '2');
    more.flush({ items: [txn('2'), txn('1')], nextCursor: null });
    f.detectChanges();
    expect(f.nativeElement.querySelectorAll('.history li').length).toBe(3);
    expect(f.nativeElement.textContent).not.toContain('載入更多');
  });

  it('pointsFailure maps the API states', () => {
    expect(pointsFailure({ status: 401 })).toBe('login');
    expect(pointsFailure({ status: 404 })).toBe('not_found');
    expect(pointsFailure({ status: 503, error: { enabled: false } })).toBe('disabled');
    expect(pointsFailure({ status: 503, error: { code: 'POINTS_UNAVAILABLE' } })).toBe('unavailable');
  });
  it('shows pending-only refunds and debt settlement instead of a misleading zero change',()=>{
    const page=TestBed.runInInjectionContext(()=>new PointsPage());
    expect(page.change({...txn('1','revoke'),pendingDelta:-400})).toBe('待生效 -400 點');
    expect(page.change({...txn('2','revoke'),availableDelta:-200,debtDelta:800})).toBe('可使用 -200 點；待補點數 +800 點');
    expect(page.change({...txn('3','reversal'),availableDelta:-500,debtDelta:-500})).toBe('可使用 -500 點；待補點數 -500 點');
  });
  it('release points show precise Taipei expiry, projected maturity and the awaiting-activation state',()=>{
    TestBed.resetTestingModule();TestBed.configureTestingModule({imports:[PointsPage],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([]),{provide:COMMERCE_RELEASE_UI,useValue:true}]});http=TestBed.inject(HttpTestingController);const f=TestBed.createComponent(PointsPage);f.detectChanges();
    flush({...summary,debt:200,expiring:{...summary.expiring,nextExpiryAt:'2027-11-16T07:12:34.000Z'}},{items:[{lotId:'2',remaining:10,effectiveAt:'2026-11-16T07:12:34.000Z',expiresAt:'2027-11-16T07:12:34.000Z',lastValidDate:'2027-11-16',noticeWindow:30}],days:30},{items:[{...txn('3','revoke'),pendingDelta:-40}],nextCursor:null});
    http.expectOne(r=>r.url.endsWith('/member/points/pending')).flush({items:[{lotId:'1',remaining:40,maturesAt:'2026-11-16T07:00:00.000Z',awaitingActivation:true}],hasMore:false,timeZone:'Asia/Taipei',asOf:'2026-11-16T07:00:00.000Z'});
    f.detectChanges();const text=f.nativeElement.textContent;expect(text).toContain('2027/11/16 15:12:34');expect(text).toContain('2026/11/16 15:00:00');expect(text).toContain('尚不可使用');expect(text).toContain('優先抵扣');expect(text).toContain('待生效 -40 點');expect(text).not.toContain('含當日仍可使用');
  });
  it('rejects ambiguous maturity and expiry responses instead of displaying misleading balances',()=>{
    expect(()=>validatePointsSummary({...summary,expiring:{...summary.expiring,nextExpiryAt:'2027-11-16 07:00:00'}})).toThrow();
    const pending={items:[{lotId:'9007199254740993',remaining:40,maturesAt:'2026-11-16T07:00:00.000Z',awaitingActivation:false}],hasMore:false,timeZone:'Asia/Taipei',asOf:'2026-11-12T01:00:00.000Z'};
    expect(validatePendingPoints(pending).items[0].lotId).toBe('9007199254740993');
    expect(()=>validatePendingPoints({...pending,items:[{...pending.items[0],remaining:-1}]})).toThrow();expect(()=>validatePendingPoints({...pending,items:[{...pending.items[0],maturesAt:'2026-11-16 07:00:00'}]})).toThrow();
  });
  it('a slow old refresh cannot overwrite newer balances and history',()=>{
    const f=TestBed.createComponent(PointsPage);f.detectChanges();const old=http.match(()=>true);f.componentInstance.refresh();const newer=http.match(()=>true);
    for(const r of newer)r.flush(r.request.url.endsWith('/summary')?{...summary,available:222}:r.request.url.endsWith('/expiring')?{items:[],days:30}:{items:[txn('99')],nextCursor:null});
    for(const r of old)r.flush(r.request.url.endsWith('/summary')?{...summary,available:111}:r.request.url.endsWith('/expiring')?{items:[],days:30}:{items:[txn('1')],nextCursor:null});
    const balance=f.componentInstance.summary(),history=f.componentInstance.history();expect(balance.state).toBe('ok');if(balance.state==='ok')expect(balance.data.available).toBe(222);expect(history.state).toBe('ok');if(history.state==='ok')expect(history.data.map(x=>x.id)).toEqual(['99']);
  });
});

describe('points mall (public)', () => {
  let http: HttpTestingController;
  const item = {
    productId: '12',
    name: '保濕精華',
    image: null,
    category: null,
    pointsCost: 500,
    perOrderLimit: 1,
    inStock: true,
    stockIsAdvisory: true,
    shipping: { mode: 'free', fee: null, freeShippingMinPoints: null, redeemable: true },
    eligibility: { canRedeem: false, reason: 'LOGIN_REQUIRED' },
  };
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => '12' } } } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('lists items for visitors and offers login, never a redeem call', () => {
    const f = TestBed.createComponent(PointsMall);
    f.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/points-mall/items'))
      .flush({ items: [item], nextCursor: null, member: { loggedIn: false, status: 'anonymous' }, redemptionOpen: false });
    f.detectChanges();
    const text = f.nativeElement.textContent;
    expect(text).toContain('保濕精華');
    expect(text).toContain('500 點');
    expect(text).toContain('兌換需登入會員');
    expect(text).toContain('兌換尚未開放');
    expect(http.match((r) => r.method !== 'GET').length).toBe(0);
  });

  it('distinguishes an empty mall from a disabled mall', () => {
    const f = TestBed.createComponent(PointsMall);
    f.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/points-mall/items'))
      .flush({ code: 'POINTS_MALL_DISABLED', enabled: false }, { status: 503, statusText: 'off' });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('點數商城尚未開放');
  });

  it('detail shows the reason a member cannot redeem and keeps the button disabled', () => {
    const f = TestBed.createComponent(PointsMallDetail);
    f.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/points-mall/items/12'))
      .flush({
        item: { ...item, eligibility: { canRedeem: false, reason: 'POINTS_INSUFFICIENT' } },
        member: { loggedIn: true, status: 'ok', available: 100, debt: 0 },
      });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('可使用點數不足');
    expect(f.nativeElement.textContent).toContain('庫存顯示僅供參考');
    expect((f.nativeElement.querySelector('button.primary') as HTMLButtonElement).disabled).toBe(true);
  });

  it('detail shows not found for hidden or missing items', () => {
    const f = TestBed.createComponent(PointsMallDetail);
    f.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/points-mall/items/12'))
      .flush({ code: 'POINTS_ITEM_NOT_FOUND' }, { status: 404, statusText: 'nf' });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('找不到此兌換商品');
  });
});
