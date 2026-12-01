import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError, switchMap, shareReplay } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import { environment } from '../enviroments/enviroment';
import { AuthService } from './services/auth';
import { memberReturnUrl } from './services/member-return-url';

let csrfRequest: import('rxjs').Observable<{ token: string }> | undefined;

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const authService = inject(AuthService);
  const router = inject(Router);
  const http = inject(HttpClient);

  const handledRequest = req.clone({
    withCredentials: true,
  });

  const api = req.url.startsWith(environment.apiUrl + '/');
  let request$;
  if (api && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    // Fetch once per application session; the HttpOnly cookie is compared by the API.
    csrfRequest ??= http
      .get<{ token: string }>(`${environment.apiUrl}/csrf-token`, { withCredentials: true })
      .pipe(shareReplay(1));
    request$ = csrfRequest.pipe(
      switchMap((value) =>
        next(
          handledRequest.clone({
            setHeaders: { 'X-CSRF-Token': value.token },
          }),
        ),
      ),
    );
  } else {
    request$ = next(handledRequest);
  }
  return request$.pipe(
    catchError((error) => {
      const message = error?.error?.message || error?.message || '';
      if (error?.status === 403 && message.startsWith('CSRF')) csrfRequest = undefined;

      const isMeRequest = req.url.includes('/api/me');

      const isLogoutRequest = req.url.includes('/api/logout');
      // LINE ID tokens and website session cookies are independent credentials.
      // Only the authenticated booking route's explicit LINE-token rejection is scoped locally.
      const bookingBase = environment.apiUrl + '/commerce/booking-requests';
      const requestPath = req.url.split('?')[0];
      const isLiffIdentityRejection =
        api &&
        (requestPath === bookingBase || requestPath.startsWith(bookingBase + '/')) &&
        req.headers.get('X-Booking-Client') === 'liff' &&
        error?.error?.code === 'LIFF_TOKEN_INVALID';

      // -----------------------------
      // Session 過期
      // -----------------------------
      if (api && error?.status === 401 && !isMeRequest && !isLogoutRequest && !isLiffIdentityRejection) {
        authService.clearLoginState();

        const returnUrl = memberReturnUrl(router.url);
        router.navigate(['/login'], returnUrl ? { queryParams: { returnUrl } } : {});
      }

      // -----------------------------
      // 帳號被停權
      // -----------------------------
      if (
        error?.status === 403 &&
        (error?.headers?.get('X-Account-Disabled') === 'true' ||
          message.includes('帳號已停權') ||
          message.includes('disabled'))
      ) {
        authService.clearLoginState();

        router.navigate(['/login']);
      }

      return throwError(() => error);
    }),
  );
};
