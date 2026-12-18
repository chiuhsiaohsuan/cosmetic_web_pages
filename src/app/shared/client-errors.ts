import { ErrorHandler, Injectable } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

/** At most this many reports per page load; the same message is sent once. */
const MAX_REPORTS = 5;

/** The page path only: query strings and fragments can hold tokens (重設密碼, 訪客訂單連結). */
export function pagePath(href: string): string {
  try { return new URL(href).pathname.slice(0, 200); } catch { return ''; }
}

/** What is sent for one error (no query strings, no user data; message and stack trimmed). */
export function errorReport(error: unknown, href: string) {
  const e = (error && typeof error === 'object' && 'rejection' in error ? (error as { rejection: unknown }).rejection : error) as { message?: unknown; stack?: unknown; name?: unknown } | null;
  const message = String(e?.message ?? e ?? '').replace(/[?#][^\s)]*/g, '').slice(0, 300);
  const stack = typeof e?.stack === 'string' ? e.stack.replace(/[?#][^\s)]*/g, '').split('\n').slice(0, 12).join('\n').slice(0, 2000) : '';
  return { message, name: typeof e?.name === 'string' ? e.name.slice(0, 60) : '', stack, page: pagePath(href) };
}

/**
 * 前台錯誤回報: errors in the page (a broken button, a template error) are still shown in the console and are also sent,
 * trimmed, to the API, which writes them to the server log. Failed API calls are not sent (the API logs those itself),
 * nor anything from the local development build.
 */
@Injectable()
export class ClientErrorReporter extends ErrorHandler {
  private sent = new Set<string>();
  override handleError(error: unknown): void {
    super.handleError(error);
    try { this.report(error); } catch { /* reporting never throws */ }
  }
  private report(error: unknown) {
    if (!environment.production || error instanceof HttpErrorResponse) return;
    if (error && typeof error === 'object' && (error as { rejection?: unknown }).rejection instanceof HttpErrorResponse) return;
    const body = errorReport(error, location.href);
    if (!body.message || this.sent.has(body.message) || this.sent.size >= MAX_REPORTS) return;
    this.sent.add(body.message);
    const data = JSON.stringify(body);
    const url = `${environment.apiUrl}/client-errors`;
    if (!navigator.sendBeacon?.(url, new Blob([data], { type: 'text/plain' })))
      void fetch(url, { method: 'POST', body: data, headers: { 'Content-Type': 'text/plain' }, keepalive: true, credentials: 'omit' }).catch(() => undefined);
  }
}
