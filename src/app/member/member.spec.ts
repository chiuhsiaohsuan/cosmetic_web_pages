import { provideHttpClient } from '@angular/common/http';
import { dialogs } from '../shared/dialog';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Member } from './member';
import { AuthService } from '../services/auth';
import { MEMBER_FEATURES } from './member-api';
import { environment } from '../../enviroments/enviroment';
describe('Member independent sections', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [Member],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: MEMBER_FEATURES,
          useValue: { profile: true, addresses: false, emailChange: false },
        },
      ],
    });
    TestBed.inject(AuthService).setUser({
      id: 1000,
      name: '合成會員',
      phone: '0912345678',
      email: 'old@example.test',
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });
  it('shows four independent sections without duplicating the shared member navigation', async () => {
    const f = TestBed.createComponent(Member);
    f.detectChanges();
    expect(f.nativeElement.querySelectorAll('.section-nav button').length).toBe(4);
    expect(f.nativeElement.querySelector('nav[aria-label="會員中心導覽"]')).toBeNull();
    expect(f.nativeElement.querySelector('app-line-binding')).toBeNull();
    await f.componentInstance.select('addresses');
    f.detectChanges();
    expect(f.nativeElement.querySelector('app-address-book')).not.toBeNull();
    expect(f.nativeElement.querySelector('app-email-change')).toBeNull();
  });
  it('saves only name and phone while keeping email unchanged', () => {
    const f = TestBed.createComponent(Member);
    f.detectChanges();
    const c = f.componentInstance;
    c.user.update((u) => ({ ...u, name: '新姓名' }));
    c.updateUser();
    const r = http.expectOne(environment.apiUrl + '/member/profile');
    expect(r.request.body).toEqual({ name: '新姓名', phone: '0912345678' });
    r.flush({ name: '新姓名', phone: '0912345678' });
    expect(c.user().email).toBe('old@example.test');
    expect(c.profileMessage()).toContain('儲存');
  });
  it('keeps profile errors separate from password validation', () => {
    const f = TestBed.createComponent(Member);
    f.detectChanges();
    const c = f.componentInstance;
    c.user.update((u) => ({ ...u, phone: '123' }));
    c.updateUser();
    expect(c.profileError()).not.toBe('');
    expect(c.passwordError()).toBe('');
    c.changePassword();
    expect(c.passwordError()).not.toBe('');
    http.expectNone(() => true);
  });
  it('retains the existing LINE component without calling OAuth automatically', async () => {
    const f = TestBed.createComponent(Member);
    f.detectChanges();
    await f.componentInstance.select('line');
    f.detectChanges();
    expect(f.nativeElement.querySelector('app-line-binding')).not.toBeNull();
    http
      .expectOne(environment.apiUrl + '/line/status')
      .flush({ available: true, linked: false, notifications_enabled: false, sender_mode: 'mock' });
    http.expectNone((r) => r.method === 'POST');
  });
  it('does not leave unsaved data silently', async () => {
    const f = TestBed.createComponent(Member);
    f.detectChanges();
    f.componentInstance.user.update((u) => ({ ...u, name: '新姓名' }));
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    await f.componentInstance.select('line');
    expect(f.componentInstance.section()).toBe('account');
    expect(await f.componentInstance.canLeave()).toBe(false);
  });
  it('never reports a profile failure as saved and cancels reads on component destruction', () => {
    const f = TestBed.createComponent(Member);
    f.detectChanges();
    const c = f.componentInstance;
    c.updateUser();
    http
      .expectOne(environment.apiUrl + '/member/profile')
      .flush({}, { status: 503, statusText: 'Unavailable' });
    expect(c.profileMessage()).toBe('');
    expect(c.profileError()).not.toBe('');
    c.updateUser();
    const pending = http.expectOne(environment.apiUrl + '/member/profile');
    f.destroy();
    expect(pending.cancelled).toBe(true);
  });
  it('clears private member data and requires a fresh login after the Email session is invalidated', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const f = TestBed.createComponent(Member);
    f.detectChanges();
    f.componentInstance.emailChanged('new@example.test');
    f.componentInstance.emailSessionExpired();
    f.detectChanges();
    expect(TestBed.inject(AuthService).getUser()).toBeNull();
    expect(f.componentInstance.user().email).toBe('');
    expect(f.nativeElement.querySelector('app-address-book')).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { reason: 'email_changed' } });
  });
});
