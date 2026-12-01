import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MemberApi, MEMBER_FEATURES } from './member-api';
import { environment } from '../../enviroments/enviroment';

describe('MemberApi capability boundary', () => {
  it('disables unsupported writes and never substitutes local success or sends legacy email updates', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const api = TestBed.inject(MemberApi),
      http = TestBed.inject(HttpTestingController);
    let failures = 0;
    api.profile('測試', '0912345678').subscribe({ error: () => failures++ });
    api.addresses().subscribe({ error: () => failures++ });
    api.startEmail('new@example.test', 'synthetic').subscribe({ error: () => failures++ });
    expect(failures).toBe(3);
    http.expectNone(() => true);
    http.verify();
  });
  it('uses a purpose-specific profile contract without email or a user-supplied owner', () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MEMBER_FEATURES, useValue: { profile: true } },
      ],
    });
    TestBed.inject(MemberApi).profile('合成會員', '0912345678').subscribe();
    const http = TestBed.inject(HttpTestingController),
      req = http.expectOne(environment.apiUrl + '/member/profile');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.body).toEqual({ name: '合成會員', phone: '0912345678' });
    req.flush({ name: '合成會員', phone: '0912345678' });
    http.verify();
  });
});
