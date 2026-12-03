import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { AuthService } from './auth';

/**
 * 訪客結帳 (guest checkout). The server creates a guest buyer (it cannot sign in and earns no points) and signs this
 * browser in as that buyer, so the normal cart → quote → order → transfer report flow runs at the regular price. The
 * order e-mail carries a link (/guest-order?t=…) that signs the browser in as the same guest buyer again.
 */
@Injectable({ providedIn: 'root' })
export class GuestCheckoutService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = environment.apiUrl + '/guest-checkout';

  isGuest() {
    return this.auth.getUser()?.role === 'guest';
  }

  /** Starts a guest checkout and switches the session to the new guest buyer. */
  async start() {
    const r = await firstValueFrom(this.http.post<{ user: unknown }>(this.base + '/session', {}));
    this.auth.setUser(r.user);
  }

  /** Signs in again with the link from the order e-mail. */
  async access(token: string) {
    const r = await firstValueFrom(this.http.post<{ user: unknown }>(this.base + '/access', { token }));
    this.auth.setUser(r.user);
  }

  /** E-mails the order (amount, transfer instructions, access link) to the order's contact e-mail. */
  mailOrder(orderId: string) {
    return firstValueFrom(this.http.post<{ sent: boolean; to: string }>(this.base + '/orders/' + encodeURIComponent(orderId) + '/mail', {}));
  }
}

/** Message for a failed guest start/access request. */
export function guestError(e: unknown, fallback: string) {
  const err = e as { status?: number; error?: { message?: string } };
  if (err?.status === 0) return '網路連線異常，請稍後再試';
  return err?.error?.message || fallback;
}
