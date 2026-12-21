import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../services/auth';
import {
  NotificationStore,
  withHeading,
  NotificationBell,
  NotificationList,
  MemberNotification,
} from './notifications';
const n: MemberNotification = {
  id: '1',
  kind: 'order_created',
  category: 'order',
  title: '訂單已成立',
  summary: '請查看訂單',
  createdAt: '2026-10-22T00:00:00Z',
  readAt: null,
  orderId: '7',
};
describe('persistent notification UI and account isolation', () => {
  let login: BehaviorSubject<boolean>, user: any, http: HttpTestingController, auth: any;
  beforeEach(() => {
    login = new BehaviorSubject(false);
    user = null;
    auth = { loginStatus$: login, getUser: () => user, isLogin: () => !!user };
    TestBed.configureTestingModule({
      imports: [NotificationBell, NotificationList],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: AuthService, useValue: auth },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  const snap = (items = [n]) => ({
    items,
    unreadCount: items.filter((v) => !v.readAt).length,
    throughId: items[0]?.id ?? null,
    nextCursor: null,
  });
  function signed() {
    const store = TestBed.inject(NotificationStore);
    user = { id: 1 };
    login.next(true);
    http.expectOne((r) => r.url.endsWith('/notifications')).flush(snap());
    return store;
  }
  it('never requests private notifications for anonymous visitors', () => {
    TestBed.inject(NotificationStore);
    http.expectNone((r) => r.url.includes('notifications'));
  });
  it('loads only authenticated data with credentials and clears on logout', () => {
    const s = signed();
    expect(s.items().length).toBe(1);
    user = null;
    login.next(false);
    expect(s.items()).toEqual([]);
    expect(s.unread()).toBe(0);
  });
  it('cancels outstanding old-member reads and clears cache when members switch', () => {
    const s = signed();
    s.refresh();
    const old = http.expectOne((r) => r.url.endsWith('/notifications'));
    user = { id: 2 };
    login.next(true);
    expect(old.cancelled).toBe(true);
    expect(s.items()).toEqual([]);
    http.expectOne((r) => r.url.endsWith('/notifications')).flush(snap([]));
    expect(s.unread()).toBe(0);
  });
  it('marks read only after server success and uses its canonical unread count', () => {
    const s = signed();
    s.read(n);
    const req = http.expectOne((r) => r.url.endsWith('/1/read'));
    expect(req.request.withCredentials).toBe(true);
    expect(s.unread()).toBe(1);
    req.flush(snap([{ ...n, readAt: '2026-10-22T01:00:00Z' }]));
    expect(s.unread()).toBe(0);
    expect(s.items()[0].readAt).toBeTruthy();
  });
  it('does not claim success or retry after read errors', () => {
    const s = signed();
    s.read(n);
    http
      .expectOne((r) => r.url.endsWith('/1/read'))
      .flush({}, { status: 503, statusText: 'unavailable' });
    expect(s.unread()).toBe(1);
    expect(s.error()).toContain('不會自動重送');
  });
  it('read-all sends a bounded snapshot watermark, not a member id', () => {
    const s = signed();
    s.readAll();
    const req = http.expectOne((r) => r.url.endsWith('/read-all'));
    expect(req.request.body).toEqual({ throughId: '1' });
    req.flush(snap([]));
    expect(s.unread()).toBe(0);
  });
  it('renders unavailability and error rather than simulated success', () => {
    const s = TestBed.inject(NotificationStore);
    user = { id: 1 };
    login.next(true);
    http
      .expectOne((r) => r.url.endsWith('/notifications'))
      .flush({ code: 'NOTIFICATIONS_DISABLED' }, { status: 503, statusText: 'Disabled' });
    expect(s.error()).toContain('尚未開放');
  });
  it('does not navigate when marking a notification read fails', () => {
    signed();
    const f = TestBed.createComponent(NotificationList);
    f.detectChanges();
    const nav = vi.spyOn(TestBed.inject(Router), 'navigate');
    f.componentInstance.open(n);
    http
      .expectOne((r) => r.url.endsWith('/1/read'))
      .flush({}, { status: 500, statusText: 'failed' });
    expect(nav).not.toHaveBeenCalled();
  });
  it('navigates to an owned order route only after successful read', () => {
    signed();
    const f = TestBed.createComponent(NotificationList);
    const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    f.componentInstance.open(n);
    http.expectOne((r) => r.url.endsWith('/1/read')).flush(snap([{ ...n, readAt: 'now' }]));
    expect(nav).toHaveBeenCalledWith(['/orders'], { queryParams: { orderId: '7' } });
  });
  it('unread badge is safe and anonymous click navigates to login without private API', () => {
    const f = TestBed.createComponent(NotificationBell);
    f.detectChanges();
    const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    f.componentInstance.toggle();
    expect(nav).toHaveBeenCalledWith(['/login'], {
      queryParams: { returnUrl: '/member/notifications' },
    });
    http.expectNone((r) => r.url.includes('notifications'));
  });
  it('routes points and appointments by kind without treating their references as order IDs',()=>{
    signed();const f=TestBed.createComponent(NotificationList);
    const nav=vi.spyOn(TestBed.inject(Router),'navigate').mockResolvedValue(true);
    for(const [kind,category,path] of [['points_available','points','/member/points'],['booking_request_received','order','/member/booking'],['appointment_reminder','order','/member/commerce']]){
      f.componentInstance.open({...n,kind,category,readAt:'2026-11-12T00:00:00Z'});
      expect(nav).toHaveBeenLastCalledWith([path]);
    }
    http.expectNone(r=>r.url.endsWith('/1/read'));
  });
  it('客服已回覆 opens the chat window on the page shown; 收藏降價 opens the product', () => {
    signed(); const f = TestBed.createComponent(NotificationList);
    const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    f.componentInstance.open({ ...n, kind: 'chat_reply', orderId: null, readAt: '2026-11-12T00:00:00Z' });
    expect(nav).toHaveBeenLastCalledWith([], { queryParams: { chat: 'open' }, queryParamsHandling: 'merge' });
    f.componentInstance.open({ ...n, kind: 'price_drop', orderId: null, familyId: '12', readAt: '2026-11-12T00:00:00Z' });
    expect(nav).toHaveBeenLastCalledWith(['/products/family', '12']);
  });
  it('renders category and unread semantics with escaped summaries', () => {
    const s = signed();
    s.items.set([{ ...n, category: 'security', summary: '<script>synthetic</script>' }]);
    const f = TestBed.createComponent(NotificationList);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('重要');
    expect(f.nativeElement.querySelector('script')).toBeNull();
    expect(f.nativeElement.textContent).toContain('<script>');
  });
});

describe('通知 headings', () => {
  it('older notifications that repeat their sentence get a short heading', () => {
    const n = { id: '1', kind: 'order_cancelled', category: 'order', title: '訂單已取消，取消不代表已完成退款。', summary: '訂單已取消，取消不代表已完成退款。', createdAt: '', readAt: null, orderId: '1' };
    expect(withHeading(n).title).toBe('訂單已取消');
    const own = { ...n, title: '自訂標題', summary: '不同的說明' };
    expect(withHeading(own)).toBe(own);
  });
});
