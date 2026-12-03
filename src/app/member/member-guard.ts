import { inject } from '@angular/core';
import { CanActivateFn, CanDeactivateFn, Router } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { AuthService } from '../services/auth';
export const memberGuard: CanActivateFn = (route, state) => {
  const auth = inject(AuthService),
    router = inject(Router);
  const login = () => router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
  // 訪客結帳: a guest buyer may use checkout and its own orders, nothing else of the member center.
  const allowed = () =>
    !auth.getUser()?.id ? login() : auth.getUser()?.role === 'guest' && route.data?.['allowGuest'] !== true ? login() : true;
  return auth.restoreSession().pipe(
    map(allowed),
    catchError(() => of(login())),
  );
};
export const memberChangesGuard: CanDeactivateFn<{ canLeave: () => boolean | Promise<boolean> }> = (component) =>
  component.canLeave();
