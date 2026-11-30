import { inject } from '@angular/core';
import { CanActivateFn, CanDeactivateFn, Router } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { AuthService } from '../services/auth';
export const memberGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService),
    router = inject(Router);
  const login = () => router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
  return auth.restoreSession().pipe(
    map(() => (auth.getUser()?.id ? true : login())),
    catchError(() => of(login())),
  );
};
export const memberChangesGuard: CanDeactivateFn<{ canLeave: () => boolean }> = (component) =>
  component.canLeave();
