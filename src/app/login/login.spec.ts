import { provideHttpClient } from '@angular/common/http';
import { dialogs } from '../shared/dialog';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Login, loginFailureMessage } from './login';
import { environment } from '../../enviroments/enviroment';
import { vi } from 'vitest';

describe('Login', () => {
  let component: Login;
  let fixture: ComponentFixture<Login>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [Login],
    }).compileComponents();

    fixture = TestBed.createComponent(Login);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
  it('shows a useful message for a code-only local account rejection and never retries login', () => {
    const popup=vi.spyOn(dialogs, 'alert').mockResolvedValue();
    try {
      component.email='synthetic@example.invalid';component.password='synthetic-login-password';component.login();
      const http=TestBed.inject(HttpTestingController);
      http.expectOne(environment.apiUrl+'/login').flush({code:'SYNTHETIC_EMAIL_REQUIRED'},{status:403,statusText:'Forbidden'});
      expect(popup).toHaveBeenCalledWith(expect.stringContaining('本次 WEB 帳號'));
      expect(popup).not.toHaveBeenCalledWith(undefined);
      http.expectNone(environment.apiUrl+'/me');http.verify();
    } finally { popup.mockRestore(); }
  });
  it('retains a legitimate authentication error without exposing an undefined or non-string body',()=>{
    expect(loginFailureMessage({error:{message:'帳號或密碼錯誤'}})).toBe('帳號或密碼錯誤');
    for(const error of [null,undefined,{}, {error:null},{error:{message:{}}},{error:{message:''}},{error:{message:'x'.repeat(201)}}]){
      const message=loginFailureMessage(error);expect(typeof message).toBe('string');expect(message.length).toBeGreaterThan(0);expect(message).not.toBe('undefined');
    }
  });
  it('expired or halted local sessions tell the user to stop rather than restart the test',()=>{
    for(const code of ['LOCAL_AUDIT_REVIEW_EXPIRED','LOCAL_SESSION_HALTED'])expect(loginFailureMessage({error:{code}})).toContain('停止操作');
  });

  for (const target of [
    '/member/profile',
    'https://example.test/private',
    '//example.test/private',
  ]) {
    it('returns safely after login: ' + target, () => {
      const before = location.pathname + location.search;
      history.replaceState(null, '', '/login?returnUrl=' + encodeURIComponent(target));
      const router = TestBed.inject(Router),
        navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true),
        byUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
      try {
        component.email = 'synthetic@example.test';
        component.password = 'synthetic';
        component.login();
        const http = TestBed.inject(HttpTestingController);
        http.expectOne(environment.apiUrl + '/login').flush({});
        http.expectOne(environment.apiUrl + '/me').flush({ user: { id: 1000, role: 'member' } });
        if (target === '/member/profile') expect(byUrl).toHaveBeenCalledWith('/member/profile');
        else {
          expect(navigate).toHaveBeenCalledWith(['/']);
          expect(byUrl).not.toHaveBeenCalled();
        }
        http.verify();
      } finally {
        history.replaceState(null, '', before);
        vi.restoreAllMocks();
      }
    });
  }
});
