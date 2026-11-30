import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EmailChange } from './email-change';
import { MEMBER_FEATURES } from './member-api';
import { environment } from '../../enviroments/enviroment';
const url = environment.apiUrl + '/member/email-change';
describe('Email change isolated Mock workflow', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EmailChange],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MEMBER_FEATURES, useValue: { emailChange: true } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  function setup() {
    const f = TestBed.createComponent(EmailChange);
    f.componentRef.setInput('currentEmail', 'old@example.test');
    f.componentInstance.newEmail = 'new@example.test';
    f.componentInstance.password = 'synthetic-password';
    return f;
  }
  function start(c: EmailChange) {
    c.start();
    http.expectOne(url).flush({
      challengeId: 'synthetic',
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      resendAt: new Date(Date.now() + 60000).toISOString(),
    });
  }
  it('does not change the current email until the server confirms verification', () => {
    const c = setup().componentInstance;
    let changed = '';
    c.changed.subscribe((v) => (changed = v));
    start(c);
    expect(changed).toBe('');
    expect(c.password).toBe('');
    expect(c.resendWait()).toBe(true);
    c.code = '12345678';
    c.verify();
    const r = http.expectOne(url + '/synthetic/verify');
    expect(r.request.body).toEqual({ code: '12345678' });
    r.flush({ verified: true, email: 'new@example.test' });
    expect(changed).toBe('new@example.test');
    expect(c.message()).toContain('驗證完成');
  });
  it('freezes an unknown write outcome and does not allow reset to bypass it', () => {
    const c=setup().componentInstance;
    c.start();http.expectOne(url).flush({}, {status:503,statusText:'Unavailable'});
    expect(c.unknown()).toBe(true);
    c.reset();c.start();c.resend();c.verify();http.expectNone(url);
    expect(c.unknown()).toBe(true);
  });
  it('distinguishes a known unavailable feature from an unknown write', () => {
    const c=setup().componentInstance;
    c.start();http.expectOne(url).flush({code:'MEMBER_MAIL_UNAVAILABLE'}, {status:503,statusText:'Unavailable'});
    expect(c.unknown()).toBe(false);expect(c.error()).toContain('未開放');
  });
  it('handles password failure without exposing errors or retaining password', () => {
    const c = setup().componentInstance;
    c.start();
    http
      .expectOne(url)
      .flush({ message: 'sensitive server detail' }, { status: 400, statusText: 'Bad Request' });
    expect(c.error()).toContain('未完成');
    expect(c.password).toBe('');
    expect(c.challenge()).toBeNull();
    expect(c.error()).not.toContain('sensitive');
  });
  it('rejects same email and malformed verification codes locally', () => {
    const c = setup().componentInstance;
    c.newEmail = 'old@example.test';
    c.start();
    http.expectNone(url);
    c.newEmail = 'new@example.test';
    start(c);
    c.code = 'not-code';
    c.verify();
    http.expectNone(url + '/synthetic/verify');
  });
  it('handles expired challenges and stops further confirmation', () => {
    const c = setup().componentInstance;
    start(c);
    c.code = '12345678';
    c.verify();
    http.expectOne(url + '/synthetic/verify').flush({}, { status: 410, statusText: 'Gone' });
    expect(c.expired()).toBe(true);
    expect(c.error()).toContain('過期');
    c.verify();
    http.expectNone(url + '/synthetic/verify');
  });
  it('blocks resend cooldown then accepts a new challenge and invalidates the old code in UI', () => {
    const c = setup().componentInstance;
    start(c);
    c.resend();
    http.expectNone(url + '/synthetic/resend');
    c.challenge.update((x) => ({ ...x!, resendAt: new Date(0).toISOString() }));
    c.code = '12345678';
    c.resend();
    http.expectOne(url + '/synthetic/resend').flush({
      challengeId: 'synthetic-2',
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      resendAt: new Date(Date.now() + 60000).toISOString(),
    });
    expect(c.code).toBe('');
    expect(c.resendWait()).toBe(true);
  });
  it('shows rate-limit and duplicate email errors without marking success', () => {
    const c = setup().componentInstance;
    c.start();
    http.expectOne(url).flush({}, { status: 429, statusText: 'Too Many Requests' });
    expect(c.error()).toContain('太頻繁');
    c.password = 'synthetic';
    c.start();
    http.expectOne(url).flush({}, { status: 409, statusText: 'Conflict' });
    expect(c.error()).toContain('無法使用');
    expect(c.message()).toBe('');
  });
  it('rejects malformed or inconclusive success responses', () => {
    const c = setup().componentInstance;
    start(c);
    c.code = '12345678';
    c.verify();
    http.expectOne(url + '/synthetic/verify').flush({ verified: false, email: 'new@example.test' });
    expect(c.message()).toBe('');
    expect(c.error()).toContain('尚未確認');
  });
  it('emits session invalidation only after confirmed Email verification', () => {
    const c = setup().componentInstance;
    let expired = false;
    c.sessionExpired.subscribe(() => (expired = true));
    start(c);
    expect(expired).toBe(false);
    c.code = '12345678';
    c.verify();
    http
      .expectOne(url + '/synthetic/verify')
      .flush({ verified: true, email: 'new@example.test', sessionInvalidated: true });
    expect(expired).toBe(true);
  });
  it('does not claim code delivery succeeded on a Mock SMTP timeout', () => {
    const c = setup().componentInstance;
    c.start();
    http
      .expectOne(url)
      .flush({
        challengeId: 'synthetic',
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        resendAt: new Date(Date.now() + 60000).toISOString(),
        deliveryStatus: 'uncertain',
      });
    expect(c.error()).toContain('寄送未確認');
    expect(c.currentEmail()).toBe('old@example.test');
    expect(c.message()).toBe('');
  });
});
