import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AdminPointsMall, MallSetting } from './points-mall';
import { AuthService } from '../../services/auth';
const item: MallSetting = {
  productId: '1701',
  name: '商城獨立商品',
  description: 'Synthetic',
  stock: 4,
  fulfillmentType: 'physical',
  pointsCost: 40,
  status: 'active',
  perOrderLimit: 2,
  shippingMode: 'free',
  shippingFee: null,
  freeShippingMinPoints: null,
  startsAt: '2026-01-01T00:00:00.000Z',
  endsAt: '2027-01-01T00:00:00.123Z',
};
describe('independent mall inventory management', () => {
  const modalMethod=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal');
  beforeAll(()=>Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','');}}));
  afterAll(()=>{if(modalMethod)Object.defineProperty(HTMLDialogElement.prototype,'showModal',modalMethod);else delete (HTMLDialogElement.prototype as any).showModal;});
  it('sends a selected image and typed configuration together without replacing the inventory contract',()=>{
    const c=setup().componentInstance;c.open(item);c.imageFile=new File(['synthetic'], 'image.png',{type:'image/png'});c.save();
    const r=http.expectOne(req=>req.method==='PUT');expect(r.request.body instanceof FormData).toBe(true);
    const body=r.request.body as FormData;expect(JSON.parse(String(body.get('data')))).toMatchObject({expectedStock:4,stock:4,fulfillmentType:'physical'});expect(body.get('image')).toBeInstanceOf(File);
    r.flush({});http.expectOne(req=>req.url.endsWith('/points/items')).flush({items:[item]});
  });
  it('removes the fulfillment selector without reclassifying an existing restricted item',()=>{
    const f=setup(),c=f.componentInstance;c.open({...item,fulfillmentType:'manual_review'});f.detectChanges();
    expect(f.nativeElement.querySelector('select[name="fulfillment"]')).toBeNull();expect(c.draft.fulfillmentType).toBe('manual_review');
    expect(f.nativeElement.querySelector('button[aria-label="關閉商城商品編輯"]')).not.toBeNull();c.close();expect(c.imageFile).toBeNull();
  });
  it('commit-unknown blocks resubmission instead of creating another SKU',()=>{
    const c=setup().componentInstance;c.open();c.draft={...c.draft,name:'新商品',pointsCost:10,perOrderLimit:1};c.save();http.expectOne(r=>r.method==='POST').flush({code:'POINTS_COMMIT_UNKNOWN'},{status:503,statusText:'unknown'});expect(c.uncertain()).toBe(true);expect(c.message()).toBe('');c.save();http.expectNone(r=>r.method==='POST');
  });
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AdminPointsMall],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  function setup() {
    const f = TestBed.createComponent(AdminPointsMall);
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/points/items')).flush({ items: [item] });
    return f;
  }
  it('creates a separate SKU with zero stock by default and never reads the general product API', () => {
    const f = setup(),
      c = f.componentInstance;
    c.open();
    expect(c.draft.stock).toBe(0);
    expect(c.draft.name).toBe('');
    http.expectNone((r) => r.url.includes('/products'));
    c.draft = { ...c.draft, name: '新兌換品', pointsCost: 20, perOrderLimit: 2 };
    c.save();
    const request = http.expectOne((r) => r.method === 'POST');
    expect(request.request.url).toContain('/points/catalog');
    expect(request.request.body.stock).toBe(0);
    expect(request.request.body.productId).toBeUndefined();
    request.flush({ item: { productId: '1703' } });
    http.expectOne((r) => r.url.endsWith('/points/items')).flush({ items: [] });
  });
  it('requires an explicit allocation reason and sends expected stock when editing', () => {
    const c = setup().componentInstance;
    c.open(item);
    c.draft.stock = 8;
    c.save();
    http.expectNone((r) => r.method === 'PUT');
    c.draft.stockReason = '商城活動分配';
    c.save();
    const req = http.expectOne((r) => r.method === 'PUT');
    expect(req.request.url).toContain('/catalog/1701');
    expect(req.request.body).toMatchObject({
      stock: 8,
      expectedStock: 4,
      stockReason: '商城活動分配',
      startsAt: item.startsAt,
      endsAt: item.endsAt,
    });
    req.flush({});
    http
      .expectOne((r) => r.url.endsWith('/points/items'))
      .flush({ items: [{ ...item, stock: 8 }] });
  });
  it('up/down changes preserve stock and full period precision', () => {
    const c = setup().componentInstance;
    c.changeStatus(item);
    c.save();
    const r = http.expectOne((r) => r.method === 'PUT');
    expect(r.request.body).toMatchObject({
      status: 'paused',
      stock: 4,
      expectedStock: 4,
      endsAt: item.endsAt,
    });
    r.flush({});
    http.expectOne((r) => r.url.endsWith('/points/items')).flush({ items: [] });
  });
  it('a concurrent stock conflict never reports success or overwrites by retry', () => {
    const c = setup().componentInstance;
    c.open(item);
    c.save();
    http
      .expectOne((r) => r.method === 'PUT')
      .flush({ message: '商城庫存已變更' }, { status: 409, statusText: 'conflict' });
    expect(c.message()).toBe('');
    expect(c.editor()).toBe(true);
    http.expectNone((r) => r.method !== 'GET');
  });
  it('rejects missing periods, reversed dates and fractional inventory without a write', () => {
    const c = setup().componentInstance;
    const missing: any = { ...item };
    delete missing.startsAt;
    c.open(missing);
    expect(c.editor()).toBe(false);
    c.open(item);
    c.draft.stock = 1.5;
    c.save();
    http.expectNone((r) => r.method !== 'GET');
    c.draft.stock = 4;
    c.start = '2028-01-01T00:00';
    c.save();
    expect(c.error()).toContain('結束');
  });
  it('legacy shared settings are readonly and identity switches clear independent stock data', () => {
    const c = setup().componentInstance;
    c.loadLegacy();
    http
      .expectOne((r) => r.url.endsWith('/legacy-items'))
      .flush({ items: [{ productId: '701', name: '舊共用' }] });
    expect(c.legacy()?.length).toBe(1);
    c.open(item);
    TestBed.inject(AuthService).setUser({ id: 2, role: 'member' });
    expect(c.items()).toEqual([]);
    expect(c.legacy()).toBeNull();
    expect(c.editor()).toBe(false);
    http.expectNone((r) => r.method !== 'GET');
  });
});
