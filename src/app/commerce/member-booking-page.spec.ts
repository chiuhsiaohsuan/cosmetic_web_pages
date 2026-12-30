import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter, ActivatedRoute } from '@angular/router';
import { MemberBookingPage } from './member-booking-page';
import { LIFF_BOOKING_CLIENT } from './liff-booking-client';
import { environment } from '../../enviroments/enviroment';
describe('member and LIFF booking UI (offline mocks only)', () => {
  let http: HttpTestingController, route: any, line: any;
  const base = environment.apiUrl + '/commerce/booking-requests';
  beforeEach(() => {
    route = { snapshot: { data: {} } };
    line = {
      reauthenticate: vi.fn(),
      connect: vi.fn(async () => {}),
      headers: vi.fn(() => ({
        'X-Booking-Client': 'liff',
        'X-Line-Id-Token': 'synthetic.payload.signature',
      })),
    };
    TestBed.configureTestingModule({
      imports: [MemberBookingPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: route },
        { provide: LIFF_BOOKING_CLIENT, useValue: line },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('loads the course hub from paid orders and actual booking rights, never from payment alone',async()=>{
    route.snapshot.data={treatments:true};const p=page(),load=p.load();
    http.expectOne(base+'/capabilities').flush({enabled:true});await Promise.resolve();await Promise.resolve();
    http.expectOne(base).flush({items:[{id:'1',order_id:'12',status:'pending'}]});await Promise.resolve();await Promise.resolve();
    http.expectOne(base+'/orders').flush({items:[{id:'11',name:'舒緩護理'}]});
    await new Promise(resolve=>setTimeout(resolve,0));
    http.expectOne(environment.apiUrl+'/commerce/orders').flush({items:[
      {order_id:'11',kind:'service',payment_status:'已付款',order_status:'已成立'},
      {order_id:'12',kind:'service',payment_status:'已付款'},
      {order_id:'13',kind:'service',payment_status:'已付款',appointment_status:'scheduled'},
      {order_id:'14',kind:'service',payment_status:'已付款',appointment_status:'completed'},
      {order_id:'15',kind:'service',payment_status:'待確認'},
      {order_id:'16',kind:'physical',payment_status:'已付款'},
      {order_id:'17',kind:'service',payment_status:'已付款',refund_state:'full'},
      {order_id:'18',kind:'service',payment_status:'已付款'},
    ]});await load;
    expect(p.treatments().length).toBe(5);expect(p.treatmentTab()).toBe('available');
    expect(p.liffEnabled()).toBe(false);
    expect(line.connect).not.toHaveBeenCalled();expect(line.headers).not.toHaveBeenCalled();
    expect(p.visibleTreatments().map(o=>o.order_id)).toEqual(['11']);expect(p.treatmentName(p.visibleTreatments()[0])).toBe('舒緩護理');
    for(const [tab,id] of [['pending','12'],['scheduled','13'],['completed','14']]){p.treatmentTab.set(tab);expect(p.visibleTreatments().map(o=>o.order_id)).toEqual([id]);}
    expect(p.treatmentState({order_id:'18'})).toBe('unavailable');
    http.expectNone(r=>r.method!=='GET');
  });
  const page = () => TestBed.runInInjectionContext(() => new MemberBookingPage());
  it('disabled capability never initializes LINE or fetches new tables', async () => {
    const p = page(),
      load = p.load();
    http.expectOne(base + '/capabilities').flush({ enabled: false, liffEnabled: false });
    await load;
    expect(p.enabled()).toBe(false);
    expect(line.connect).not.toHaveBeenCalled();
    http.expectNone(base);
  });
  it('LIFF entry waits for explicit LINE verification after website capability approval', async () => {
    route.snapshot.data = { liff: true };
    const p = page(),
      load = p.load();
    http
      .expectOne(base + '/capabilities')
      .flush({ enabled: true, liffEnabled: true, liffId: '1234567890-test' });
    await load;
    http.expectNone(base);
    expect(line.connect).not.toHaveBeenCalled();
    const connect = p.connectLine();
    await Promise.resolve();
    await Promise.resolve();
    const list = http.expectOne(base);
    expect(p.lineReady()).toBe(false);
    expect(p.busy()).toBe(true);
    await p.connectLine();
    expect(line.connect).toHaveBeenCalledTimes(1);
    expect(list.request.headers.get('X-Line-Id-Token')).toBe('synthetic.payload.signature');
    list.flush({ items: [] });
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(base + '/orders').flush({ items: [] });
    await connect;
    expect(line.connect).toHaveBeenCalledWith('1234567890-test');
    expect(p.lineReady()).toBe(true);
    expect(p.busy()).toBe(false);
    expect(p.lineProgress()).toBe('');
  });
  it('rejected LINE identity stays unverified and blocks booking without retry', async () => {
    route.snapshot.data = { liff: true };
    const p = page(), load = p.load();
    http.expectOne(base + '/capabilities').flush({ enabled:true,liffEnabled:true,liffId:'1234567890-test' });
    await load;
    const connect = p.connectLine();
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base).flush({code:'LIFF_TOKEN_INVALID'},{status:401,statusText:'Unauthorized'});
    await connect;
    expect(p.lineReady()).toBe(false);
    expect(p.refreshRequired()).toBe(true);
    expect(p.error()).toContain('官網會員登入仍保留');
    expect(p.lineReauthRequired()).toBe(true);
    p.reauthenticateLine();
    expect(line.reauthenticate).toHaveBeenCalledTimes(1);
    expect(p.notice()).toBe('');
    await p.submit();
    http.expectNone(r=>r.method==='POST');
    http.expectNone(base+'/orders');
  });
  it('member submits only order/slot identifiers and unknown stops resending', async () => {
    const p = page();
    p.orderId = '30';
    p.slotId = '2';
    const pending = p.submit(),
      req = http.expectOne(base);
    expect(req.request.body).toEqual({ orderId: '30', slotId: '2' });
    expect(req.request.headers.has('X-Line-Id-Token')).toBe(false);
    expect(req.request.headers.has('X-Booking-Client')).toBe(false);
    expect(line.connect).not.toHaveBeenCalled();expect(line.headers).not.toHaveBeenCalled();
    const key = req.request.headers.get('Idempotency-Key');
    req.flush({ outcome: 'unknown' }, { status: 503, statusText: 'Unknown' });
    await pending;
    expect(p.unknown()).toBe(true);
    expect(p.pendingKey).toBe(key);
    await p.submit();
    http.expectNone(base);
  });
  it('cross-account binding rejection is shown without retry or false success', async () => {
    route.snapshot.data = { liff: true };
    const p = page();
    p.orderId = '30';
    p.slotId = '2';
    const pending = p.submit(),
      req = http.expectOne(base);
    req.flush(
      { code: 'LIFF_BINDING_MISMATCH', message: 'LINE 綁定不符' },
      { status: 403, statusText: 'Forbidden' },
    );
    await pending;
    expect(p.error()).toBe('LINE 綁定不符');
    expect(p.notice()).toBe('');
    expect(p.unknown()).toBe(false);
    http.expectNone(base);
  });
  it('expired request has no cancellation button and displays Taipei times', async () => {
    const fixture = TestBed.createComponent(MemberBookingPage);
    fixture.detectChanges();
    http.expectOne(base + '/capabilities').flush({ enabled: false, liffEnabled: false });
    await fixture.whenStable();
    const p = fixture.componentInstance;
    p.historyStatus.set('expired');
    p.enabled.set(true);
    p.requests.set([
      {
        id: '1',
        order_id: '30',
        status: 'expired',
        starts_at: '2026-11-14T01:00:00.000Z',
        ends_at: '2026-11-14T02:00:00.000Z',
        expires_at: '2026-11-13T01:00:00.000Z',
      },
    ]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('暫占已到期');
    expect(fixture.nativeElement.textContent).toContain('09:00');
    expect(fixture.nativeElement.querySelector('.request-card .cancel-button')).toBeNull();
    expect(fixture.nativeElement.querySelector('.request-card .danger-button')).toBeNull();
    expect(line.connect).not.toHaveBeenCalled();
  });
  it('keeps statuses separate with accurate counts and preserves all original requests', async () => {
    const fixture=TestBed.createComponent(MemberBookingPage);fixture.detectChanges();
    http.expectOne(base+'/capabilities').flush({enabled:false});await fixture.whenStable();
    const p=fixture.componentInstance;
    p.enabled.set(true);p.dataLoaded.set(true);
    const rows=['pending','approved','cancelled','cancelled','expired','rejected'].map((status,i)=>({id:String(i+1),order_id:'30',status,starts_at:'2026-11-26T06:00:00Z',ends_at:'2026-11-26T07:00:00Z',expires_at:'2026-11-26T06:00:00Z'}));
    p.requests.set(rows);fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.request-card').length).toBe(1);
    expect(p.historyCounts()).toMatchObject({pending:1,approved:1,cancelled:2,expired:1,rejected:1,all:6});
    fixture.nativeElement.querySelector('[data-filter="cancelled"]').click();fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.request-card').length).toBe(2);
    expect(p.filteredRequests().every(r=>r.status==='cancelled')).toBe(true);
    expect(fixture.nativeElement.querySelector('.cancel-button')).toBeNull();
    fixture.nativeElement.querySelector('[data-filter="all"]').click();fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.request-card').length).toBe(6);
    p.requests.set(rows.filter(r=>r.status!=='approved'));p.historyStatus.set('approved');fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.history-empty').textContent).toContain('目前沒有「已確認」');
    expect(p.requests().length).toBe(5);
    http.expectNone(r=>r.method!=='GET');
  });
  it('shows loading instead of claiming the service is closed before capabilities arrive', async () => {
    const fixture = TestBed.createComponent(MemberBookingPage);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loading-card')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.empty-card')).toBeNull();
    http.expectOne(base + '/capabilities').flush({ enabled: false });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loading-card')).toBeNull();
    expect(fixture.nativeElement.querySelector('.empty-card')).not.toBeNull();
  });
  it('selecting course and time cards only reads slots and never submits an application', async () => {
    const fixture = TestBed.createComponent(MemberBookingPage);
    fixture.detectChanges();
    http.expectOne(base + '/capabilities').flush({ enabled: false });
    await fixture.whenStable();
    const p = fixture.componentInstance;
    p.enabled.set(true);
    p.orders.set([{ id: '30', name: '舒緩保濕護理' }]);
    p.dataLoaded.set(true);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('input[name="booking-course"]').click();
    fixture.detectChanges();
    http
      .expectOne(base + '/orders/30/slots')
      .flush({
        items: [
          {
            id: '2',
            startsAt: '2026-11-26T06:00:00.000Z',
            endsAt: '2026-11-26T07:00:00.000Z',
            remaining: 1,
          },
        ],
      });
    await fixture.whenStable();
    await vi.waitFor(() => expect(p.slots()).toHaveLength(1));
    fixture.detectChanges();
    fixture.nativeElement.querySelector('input[name="booking-slot"]').click();
    fixture.detectChanges();
    expect(p.orderId).toBe('30');
    expect(p.slotId).toBe('2');
    expect(fixture.nativeElement.querySelector('.submit-button').disabled).toBe(false);
    expect(fixture.nativeElement.querySelector('.booking-summary').textContent).toContain('14:00');
    http.expectNone((r) => r.method === 'POST');
  });
  it('cancelling requires a second explicit action before sending the original versioned request', async () => {
    const fixture = TestBed.createComponent(MemberBookingPage);
    fixture.detectChanges();
    http.expectOne(base + '/capabilities').flush({ enabled: false });
    await fixture.whenStable();
    const p = fixture.componentInstance;
    p.enabled.set(true);
    p.requests.set([
      {
        id: '501',
        order_id: '30',
        version: '8',
        status: 'pending',
        starts_at: '2026-11-26T06:00:00.000Z',
        ends_at: '2026-11-26T07:00:00.000Z',
        expires_at: '2026-11-26T06:00:00.000Z',
      },
    ]);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.cancel-button').click();
    fixture.detectChanges();
    http.expectNone((r) => r.method === 'POST');
    expect(fixture.nativeElement.querySelector('.cancel-confirm').textContent).toContain(
      '取消後將釋放時段',
    );
    fixture.nativeElement.querySelector('.danger-button').click();
    const request = http.expectOne(base + '/501/cancel');
    expect(request.request.body).toEqual({ expectedVersion: '8' });
    request.flush({ message: '申請已變更' }, { status: 409, statusText: 'Conflict' });
    await fixture.whenStable();
    expect(p.requests()[0].status).toBe('pending');
    expect(p.unknown()).toBe(false);
    http.expectNone(base);
  });
  it('rate-limit denial is shown as a known failure and never automatically resends', async () => {
    const p = page();
    p.orderId = '30';
    p.slotId = '2';
    const pending = p.submit(),
      req = http.expectOne(base);
    req.flush(
      { code: 'BOOKING_RATE_LIMIT', message: '操作過於頻繁，請稍後再試' },
      { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '45' } },
    );
    await pending;
    expect(p.unknown()).toBe(false);
    expect(p.error()).toContain('操作過於頻繁');
    expect(p.notice()).toBe('');
    http.expectNone(base);
  });
  it('keeps an acknowledged submission locked when refresh fails and resumes only after a complete read', async () => {
    const p = page();
    p.orderId = '30';
    p.slotId = '2';
    p.requests.set([{ id: 'old', order_id: '40', status: 'pending' }]);
    p.orders.set([{ id: '30' }]);
    const pending = p.submit();
    http.expectOne(base).flush({ id: '501', status: 'pending', replayed: false });
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(base).flush({ items: [{ id: '501', order_id: 30, status: 'pending' }] });
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(base + '/orders').flush({}, { status: 503, statusText: 'Unavailable' });
    await pending;
    expect(p.notice()).toContain('操作已完成');
    expect(p.unknown()).toBe(false);
    expect(p.pendingKey).toBeNull();
    expect(p.refreshRequired()).toBe(true);
    expect(p.requests()[0].id).toBe('old');
    expect(p.orders()).toEqual([{ id: '30' }]);
    await p.submit();
    await p.cancel({ id: 'old', version: '1' });
    await p.chooseOrder();
    http.expectNone(base);
    http.expectNone(base + '/old/cancel');
    http.expectNone(base + '/orders/30/slots');
    const load = p.load();
    http.expectOne(base + '/capabilities').flush({ enabled: true });
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(base).flush({ items: [{ id: '501', order_id: 30, status: 'pending' }] });
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(base + '/orders').flush({ items: [{ id: '30' }, { id: '31' }] });
    await load;
    expect(p.refreshRequired()).toBe(false);
    expect(p.requests()[0].id).toBe('501');
    expect(p.orders()).toEqual([{ id: '31' }]);
    expect(p.orderId).toBe('');
    expect(p.slotId).toBe('');
  });
  it('acknowledged cancellation with malformed refresh does not pretend cancellation failed', async () => {
    const p = page(),
      pending = p.cancel({ id: '501', version: '8' });
    http.expectOne(base + '/501/cancel').flush({ status: 'cancelled', replayed: false });
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(base).flush({ items: null });
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(base + '/orders').flush({ items: [] });
    await pending;
    expect(p.refreshRequired()).toBe(true);
    expect(p.unknown()).toBe(false);
    expect(p.notice()).toContain('操作已完成');
    await p.cancel({ id: '501', version: '8' });
    http.expectNone(base + '/501/cancel');
  });
  it('failed initial read blocks mutations and does not automatically retry', async () => {
    const p = page(),
      load = p.load();
    http.expectOne(base + '/capabilities').flush({}, { status: 503, statusText: 'Unavailable' });
    await load;
    expect(p.refreshRequired()).toBe(true);
    p.orderId = '30';
    p.slotId = '2';
    await p.submit();
    http.expectNone(base);
  });
  it('090: a confirmed appointment can be moved (a 改期申請) or cancelled until the hours before it', async () => {
    const p = page(), load = p.load();
    http.expectOne(base + '/capabilities').flush({ enabled: true });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base).flush({ memberChangeHours: 24, items: [
      { id: '7', order_id: '13', status: 'approved', appointment_state: 'scheduled' },
      { id: '6', order_id: '14', status: 'approved', appointment_state: 'cancelled' },
      { id: '5', order_id: '15', status: 'approved', appointment_state: 'moved' },
      { id: '4', order_id: '16', status: 'pending', reschedule_from: '2027-01-05T02:00:00.000Z' },
    ] });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base + '/orders').flush({ items: [] });
    await load;
    expect(p.changeHours()).toBe(24);
    expect(p.requests().map((r) => p.requestLabel(r))).toEqual(['已確認預約', '預約已取消', '已改期', '改期確認中']);
    const soon = new Date(Date.now() + 23 * 3600000).toISOString(), later = new Date(Date.now() + 72 * 3600000).toISOString();
    const o = { order_id: '13', appointment_status: 'scheduled', appointment_version: '2', starts_at: later };
    expect(p.canChange(o)).toBe(true);
    expect(p.canChange({ ...o, starts_at: soon })).toBe(false);
    expect(p.canChange({ ...o, appointment_status: 'completed' })).toBe(false);
    expect(p.pendingChange({ order_id: '16' })?.id).toBe('4');
    const reading = p.startReschedule(o);
    http.expectOne(base + '/orders/13/slots?reschedule=1').flush({ items: [{ id: '9', startsAt: later, endsAt: later, remaining: 1 }] });
    await reading;
    expect(p.isChanging(o, 'reschedule')).toBe(true);
    expect(p.changeSlots().length).toBe(1);
    await p.submitReschedule(o);
    expect(p.error()).toBe('請選擇新的到訪時段。');
    p.startCancel(o);
    expect(p.isChanging(o, 'cancel')).toBe(true);
    const cancelling = p.cancelAppointment(o);
    const post = http.expectOne(base + '/appointments/13/cancel');
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({ expectedVersion: '2' });
    expect(post.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(p.changeTarget()).toBeNull();
    post.flush({ appointmentId: '20', status: 'cancelled' });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base).flush({ memberChangeHours: 24, items: [] });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base + '/orders').flush({ items: [] });
    await cancelling;
    expect(p.notice()).toBe('預約已取消，這堂療程可以再重新預約。');
  });
  it('090: the 改期申請 sends the new slot with reschedule; nothing is offered when the shop switched it off', async () => {
    const p = page(), load = p.load();
    http.expectOne(base + '/capabilities').flush({ enabled: true });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base).flush({ items: [] });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base + '/orders').flush({ items: [] });
    await load;
    const o = { order_id: '13', appointment_status: 'scheduled', appointment_version: '2', starts_at: new Date(Date.now() + 72 * 3600000).toISOString() };
    expect(p.changeHours()).toBe(0);
    expect(p.canChange(o)).toBe(false);
    p.changeHours.set(24);
    p.changeTarget.set({ orderId: '13', mode: 'reschedule' });
    p.changeSlotId = '9';
    const sending = p.submitReschedule(o);
    const post = http.expectOne(base);
    expect(post.request.body).toEqual({ orderId: '13', slotId: '9', reschedule: true });
    post.flush({ id: '30', status: 'pending' });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base).flush({ memberChangeHours: 24, items: [] });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(base + '/orders').flush({ items: [] });
    await sending;
    expect(p.notice()).toBe('已送出改期申請，服務人員確認前原預約仍為您保留。');
  });
});
