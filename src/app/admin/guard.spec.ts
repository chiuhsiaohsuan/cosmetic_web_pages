import { TestBed } from '@angular/core/testing';
import {
  provideRouter,
  Router,
  ActivatedRouteSnapshot,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router';
import { Subject, Observable } from 'rxjs';
import { adminGuard } from './guard';
import { AuthService } from '../services/auth';

describe('adminGuard session restoration', () => {
  it('waits for the server session when an admin reloads the page', () => {
    const session = new Subject();
    const results: unknown[] = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthService,
          useValue: {
            restoreSession: () => session,
            getUser: () => ({ role: 'admin' }),
            clearLoginState: vi.fn(),
          },
        },
      ],
    });
    const result = TestBed.runInInjectionContext(() =>
      adminGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot),
    ) as Observable<unknown>;
    result.subscribe((value) => results.push(value));
    expect(results).toEqual([]);
    session.next({ user: { role: 'admin' } });
    session.complete();
    expect(results).toEqual([true]);
  });
  it('redirects expired sessions to login', () => {
    const session = new Subject();
    const clear = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthService,
          useValue: { restoreSession: () => session, getUser: () => null, clearLoginState: clear },
        },
      ],
    });
    const result = TestBed.runInInjectionContext(() =>
      adminGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot),
    ) as Observable<UrlTree>;
    let url = '';
    result.subscribe((value) => (url = TestBed.inject(Router).serializeUrl(value)));
    session.error({ status: 401 });
    expect(url).toBe('/login');
    expect(clear).toHaveBeenCalled();
  });
});
