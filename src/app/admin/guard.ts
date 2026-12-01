import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth';
import { catchError, map, of } from 'rxjs';

export const adminGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  const router = inject(Router);

  return auth.restoreSession().pipe(
    map(() => (auth.getUser()?.role === 'admin' ? true : router.createUrlTree(['/']))),
    catchError(() => {
      auth.clearLoginState();
      return of(router.createUrlTree(['/login']));
    }),
  );
};
