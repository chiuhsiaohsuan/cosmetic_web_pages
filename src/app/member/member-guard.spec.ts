import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, UrlTree } from '@angular/router';
import { Observable } from 'rxjs';
import { memberGuard } from './member-guard';
import { environment } from '../../enviroments/enviroment';
describe('Member cookie-backed route protection', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    }),
  );
  it('waits for session restore then rejects anonymous access before component activation', () => {
    let result: any;
    TestBed.runInInjectionContext(
      () => memberGuard({} as any, { url: '/member/profile' } as any) as Observable<any>,
    ).subscribe((r) => (result = r));
    expect(result).toBeUndefined();
    const http = TestBed.inject(HttpTestingController);
    http
      .expectOne(environment.apiUrl + '/me')
      .flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(result instanceof UrlTree).toBe(true);
    expect(String(result)).toContain('/login');
    http.expectNone(environment.apiUrl + '/member/addresses');
    http.verify();
  });
  it('allows an authenticated cookie session', () => {
    let result: any;
    TestBed.runInInjectionContext(
      () => memberGuard({} as any, { url: '/checkout' } as any) as Observable<any>,
    ).subscribe((r) => (result = r));
    const http = TestBed.inject(HttpTestingController);
    http.expectOne(environment.apiUrl + '/me').flush({ user: { id: 1000 } });
    expect(result).toBe(true);
    http.verify();
  });
  it('rejects a malformed successful response without a user identity', () => {
    let result: any;
    TestBed.runInInjectionContext(
      () => memberGuard({} as any, { url: '/member/profile' } as any) as Observable<any>,
    ).subscribe((r) => (result = r));
    const http = TestBed.inject(HttpTestingController);
    http.expectOne(environment.apiUrl + '/me').flush({ user: null });
    expect(result instanceof UrlTree).toBe(true);
    http.verify();
  });
});
