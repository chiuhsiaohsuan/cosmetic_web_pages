import { Component, Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

export const CONSENT_KEY = 'cookie-consent';
type Consent = 'granted' | 'denied';
const MEASUREMENT_ID = /^G-[A-Z0-9]{4,15}$/;

export function storedConsent(raw: string | null): Consent | null {
  try {
    const v = JSON.parse(raw ?? 'null') as { v?: unknown; at?: unknown } | null;
    const fresh = typeof v?.at === 'number' && Date.now() - v.at < 365 * 86400000;
    return fresh && (v?.v === 'granted' || v?.v === 'denied') ? v.v : null;
  } catch { return null; }
}

/**
 * 流量分析 (Google Analytics 4): off until the API returns a measurement ID (backend env GA4_MEASUREMENT_ID), and then
 * loaded only after the visitor accepts in the cookie banner. Page views carry the path only (no query strings), and
 * admin pages are never counted.
 */
@Injectable({ providedIn: 'root' })
export class Analytics {
  private http = inject(HttpClient);
  private router = inject(Router);
  private id: string | null = null;
  private loaded = false;
  /** null: not decided (banner shown while analytics is on). */
  consent = signal<Consent | null>(storedConsent(localStorage.getItem(CONSENT_KEY)));
  enabled = signal(false);
  private started = false;

  start() {
    if (this.started) return;
    this.started = true;
    this.http.get<{ measurementId: string | null }>(`${environment.apiUrl}/analytics/config`).subscribe({
      next: (r) => {
        if (!r?.measurementId || !MEASUREMENT_ID.test(r.measurementId)) return;
        this.id = r.measurementId;
        this.enabled.set(true);
        if (this.consent() === 'granted') this.load();
      },
      error: () => undefined,
    });
  }
  decide(v: Consent) {
    const was = this.consent();
    localStorage.setItem(CONSENT_KEY, JSON.stringify({ v, at: Date.now() }));
    this.consent.set(v);
    if (v === 'granted') this.load();
    else if (was === 'granted' && this.loaded) {
      // Withdrawn: drop the analytics cookies and reload so the script is gone.
      for (const c of document.cookie.split(';').map((x) => x.split('=')[0].trim()).filter((n) => n === '_ga' || n.startsWith('_ga_'))) {
        const domain = location.hostname.split('.').slice(-3).join('.');
        document.cookie = `${c}=; Max-Age=0; path=/`;
        document.cookie = `${c}=; Max-Age=0; path=/; domain=.${domain}`;
      }
      location.reload();
    }
  }
  /** Shows the banner again (footer link「Cookie 設定」). */
  reopen() { this.consent.set(null); }
  private load() {
    if (this.loaded || !this.id) return;
    this.loaded = true;
    const w = window as unknown as { dataLayer: unknown[]; gtag: (...a: unknown[]) => void };
    w.dataLayer = w.dataLayer || [];
    w.gtag = function () { w.dataLayer.push(arguments); };
    w.gtag('js', new Date());
    w.gtag('config', this.id, { send_page_view: false });
    const s = document.createElement('script');
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${this.id}`;
    document.head.appendChild(s);
    const view = (url: string) => {
      const path = url.split(/[?#]/)[0];
      if (path.startsWith('/admin')) return;
      w.gtag('event', 'page_view', { page_path: path, page_location: location.origin + path, page_title: document.title });
    };
    view(this.router.url);
    this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)).subscribe((e) => view(e.urlAfterRedirects));
  }
}

/** The cookie banner (bottom of the storefront) while analytics is on and the visitor has not decided. */
@Component({
  selector: 'app-cookie-consent',
  imports: [RouterLink],
  template: `
    @if (a.enabled() && a.consent() === null) {
      <aside class="cookie-consent" role="dialog" aria-label="Cookie 使用說明">
        <p>我們使用 Cookie 統計網站瀏覽情形，以改善購物體驗；統計資料不包含您的姓名或聯絡方式。詳見<a routerLink="/privacy-policy">隱私權政策</a>。</p>
        <div class="actions">
          <button type="button" class="secondary" (click)="a.decide('denied')">僅必要</button>
          <button type="button" (click)="a.decide('granted')">接受</button>
        </div>
      </aside>
    }
  `,
  styles: `
    .cookie-consent { position: fixed; left: 16px; right: 16px; bottom: 16px; z-index: 1200; max-width: 720px; margin: 0 auto;
      display: flex; gap: 16px; align-items: center; padding: 14px 18px; border-radius: 12px; background: #fff;
      box-shadow: 0 6px 24px rgba(0, 0, 0, .16); font-size: 14px; line-height: 1.6; }
    .cookie-consent p { margin: 0; flex: 1; }
    .cookie-consent a { text-decoration: underline; }
    .cookie-consent .actions { display: flex; gap: 8px; flex-shrink: 0; }
    .cookie-consent button { padding: 8px 18px; border-radius: 8px; border: 1px solid #333; background: #333; color: #fff; cursor: pointer; }
    .cookie-consent button.secondary { background: #fff; color: #333; }
    @media (max-width: 600px) { .cookie-consent { flex-direction: column; align-items: stretch; } .cookie-consent .actions { justify-content: center; } }
  `,
})
export class CookieConsent {
  a = inject(Analytics);
  constructor() { this.a.start(); }
}
