import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Register } from './register';

describe('Register', () => {
  let component: Register;
  let fixture: ComponentFixture<Register>;
  let http: HttpTestingController;
  const tick = () => new Promise((r) => setTimeout(r));

  beforeEach(async () => {
    await TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [Register],
    }).compileComponents();

    fixture = TestBed.createComponent(Register);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('marks the required fields and labels the optional ones', () => {
    const labels = [...fixture.nativeElement.querySelectorAll('label')].map((l: HTMLElement) => l.textContent!.trim());
    expect(labels.slice(0, 8)).toEqual(['姓名*', '出生年月日（選填）', '電子郵件*', '電子郵件驗證碼*', '手機（選填）', '推薦碼（選填）', '密碼*', '確認密碼*']);
    expect(labels[8]).toBe('我已閱讀並同意《會員權益與條款》及《隱私權政策》，並同意本公司依上述說明蒐集、處理及利用我的個人資料。*');
  });

  it('an empty submit shows a message under each required field and focuses the first one', async () => {
    // jsdom has no layout; treat attached fields as visible.
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    document.body.appendChild(fixture.nativeElement);
    await component.register();
    fixture.detectChanges();
    await tick();
    expect(component.error('name')).toBe('請輸入姓名');
    expect(component.error('email')).toBe('請輸入電子郵件');
    expect(component.error('code')).toContain('發送驗證碼');
    expect(component.error('password')).toBe('請輸入密碼');
    expect(component.error('birthday')).toBe('');
    expect(component.error('terms')).toBe('請閱讀並勾選同意會員權益與條款及隱私權政策');
    expect(component.error('phone')).toBe('');
    expect(document.activeElement?.id).toBe('name');
    http.expectNone(() => true);
    vi.restoreAllMocks();
  });

  it('checks the phone format only when one is given', async () => {
    component.phone = '12345';
    component.blur('phone');
    expect(component.error('phone')).toContain('09');
    component.phone = '0912-345-678';
    component.blur('phone');
    expect(component.error('phone')).toBe('');
  });

  it('verifies the code automatically once six digits are typed', () => {
    component.email = 'new.member@example.com';
    component.sendVerificationCode();
    http.expectOne((r) => r.url.endsWith('/send-verification-code')).flush({ success: true });
    expect(component.codeState()).toBe('sent');
    component.verificationCode = '12345';
    component.codeChanged();
    http.expectNone((r) => r.url.endsWith('/verify-email'));
    component.verificationCode = '123456';
    component.codeChanged();
    const verify = http.expectOne((r) => r.url.endsWith('/verify-email'));
    expect(verify.request.body).toEqual(expect.objectContaining({ email: 'new.member@example.com', code: '123456' }));
    verify.flush({ success: true });
    expect(component.emailVerified).toBe(true);
    // Changing the address afterwards needs a new code.
    component.email = 'other@example.com';
    component.emailChanged();
    expect(component.emailVerified).toBe(false);
    expect(component.codeState()).toBe('idle');
  });

  it('a wrong code is shown under the code field', () => {
    component.email = 'new.member@example.com';
    component.sendVerificationCode();
    http.expectOne((r) => r.url.endsWith('/send-verification-code')).flush({ success: true });
    component.verificationCode = '000000';
    component.codeChanged();
    http.expectOne((r) => r.url.endsWith('/verify-email')).flush({ message: '驗證碼不存在或已失效' }, { status: 400, statusText: 'Bad Request' });
    expect(component.error('code')).toBe('驗證碼不存在或已失效');
  });

  it('a server refusal for a field is shown under that field', async () => {
    component.name = '王小明'; component.email = 'new.member@example.com';
    component.sendVerificationCode();
    http.expectOne((r) => r.url.endsWith('/send-verification-code')).flush({ success: true });
    component.verificationCode = '123456'; component.codeChanged();
    http.expectOne((r) => r.url.endsWith('/verify-email')).flush({ success: true });
    component.password = 'long-enough-password'; component.confirmPassword = 'long-enough-password';
    await component.register();
    http.expectNone((r) => r.url.endsWith('/register')); // not without ticking 會員權益與條款 and 隱私權政策
    expect(component.error('terms')).toContain('請閱讀並勾選');
    component.acceptTerms = true; component.clearError('terms');
    await component.register();
    const sent = http.expectOne((r) => r.url.endsWith('/register'));
    expect(sent.request.body.acceptTerms).toBe(true);
    sent.flush({ message: '此信箱無法使用，請確認帳號或登入' }, { status: 409, statusText: 'Conflict' });
    expect(component.error('email')).toContain('此信箱無法使用');
  });

  it('links 會員權益與條款 and 隱私權政策 from the consent box', () => {
    const links = [...fixture.nativeElement.querySelectorAll('.terms-check a')].map((a: HTMLAnchorElement) => a.getAttribute('href'));
    expect(links).toEqual(['/member-terms', '/privacy-policy']);
  });
});
