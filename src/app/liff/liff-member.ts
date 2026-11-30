import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { firstValueFrom, timeout } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { AuthService } from '../services/auth';
import { OrderService } from '../services/order';
import { PointsService, PointsSummary } from '../services/points';
import { categoryFor } from '../orders/order-category';
import { LIFF_BOOKING_CLIENT } from '../commerce/liff-booking-client';

interface Capabilities { enabled: boolean; liffId: string | null; bindingEnabled: boolean; }
interface Member { id: number; name: string; email: string; }
type State = 'loading' | 'login' | 'ready' | 'error';
/** Shortcuts, with the same line icons as the member centre menu. */
const TILES = [
  { url: '/member/profile', label: '會員資料', icon: 'M4 20v-2a8 8 0 0 1 16 0v2 M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8' },
  { url: '/member/booking', label: '療程預約', icon: 'M4 5h16v15H4z M8 3v4 M16 3v4 M4 10h16' },
  { url: '/analysis', label: '肌膚檢測', icon: 'M12 3C8 8 5 11 5 15a7 7 0 0 0 14 0c0-4-3-7-7-12Z M9 16a3 3 0 0 0 3 3' },
  { url: '/points-mall', label: '點數商城', icon: 'M4 11h16v9H4z M3 7h18v4H3z M12 7v13 M12 7c-1.5-3-5-3.5-5-1.5S10 7 12 7Z M12 7c1.5-3 5-3.5 5-1.5S14 7 12 7Z' },
  { url: '/member/points/redemptions', label: '兌換訂單', icon: 'M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Z M3 7.5 12 12l9-4.5 M12 12v9' },
  { url: '/member/notifications', label: '通知中心', icon: 'M6 9a6 6 0 0 1 12 0c0 6 3 6 3 8H3c0-2 3-2 3-8 M10 21h4' },
];

/**
 * LINE member entrance (LIFF, opened from the official account menu). A member who has bound LINE
 * signs in with one tap; otherwise they sign in with Email once and can bind LINE here.
 * Also works in a normal browser for a signed-in member.
 */
@Component({
  selector: 'app-liff-member',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './liff-member.html',
  styleUrl: './liff-member.css',
})
export class LiffMember implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly orders = inject(OrderService);
  private readonly points = inject(PointsService);
  private readonly line = inject(LIFF_BOOKING_CLIENT);
  private readonly api = environment.apiUrl;

  readonly state = signal<State>('loading');
  readonly message = signal('');
  readonly notice = signal('');
  readonly member = signal<Member | null>(null);
  /** The LINE account is not bound yet: sign in with Email, then bind. */
  readonly notBound = signal(false);
  readonly lineLinked = signal<boolean | null>(null);
  readonly bindingEnabled = signal(false);
  readonly consent = signal(false);
  readonly binding = signal(false);
  readonly counts = signal({ awaiting_payment: 0, awaiting_shipment: 0, shipped: 0 });
  readonly pointsSummary = signal<PointsSummary | null>(null);
  readonly treatments = signal<number | null>(null);
  readonly greeting = computed(() => {
    const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Taipei' }).format(new Date()));
    return h < 11 ? '早安' : h < 18 ? '午安' : '晚安';
  });
  readonly tiles = TILES;
  readonly loginUrl = '/login';
  readonly returnUrl = { returnUrl: '/liff/member' };

  async ngOnInit() {
    const outcome = new URLSearchParams(window.location.search).get('line');
    if (outcome === 'linked') this.notice.set('LINE 綁定完成，下次從 LINE 開啟即可直接登入。');
    else if (outcome === 'friendship_failed') this.message.set('請先加入官方帳號好友並解除封鎖，再重新綁定。');
    else if (outcome === 'failed') this.message.set('LINE 綁定未完成，請重新操作。');
    if (outcome) history.replaceState(history.state, '', window.location.pathname);
    let cap: Capabilities = { enabled: false, liffId: null, bindingEnabled: false };
    try { cap = await firstValueFrom(this.http.get<Capabilities>(this.api + '/line-login/capabilities').pipe(timeout(15000))); } catch { /* treated as LINE login off */ }
    this.bindingEnabled.set(cap.bindingEnabled === true);
    let me = await this.currentMember();
    if (!me && cap.enabled && cap.liffId) me = await this.lineLogin(cap.liffId);
    if (!me) { this.state.set(this.state() === 'error' ? 'error' : 'login'); return; }
    this.member.set(me);
    this.auth.setUser(me);
    this.state.set('ready');
    await this.loadDashboard();
  }

  private async currentMember(): Promise<Member | null> {
    try { return (await firstValueFrom(this.http.get<{ user: Member }>(this.api + '/me').pipe(timeout(15000)))).user ?? null; }
    catch { return null; }
  }
  /** One-tap sign-in with the LINE identity (only for members who bound LINE). */
  private async lineLogin(liffId: string): Promise<Member | null> {
    try {
      await this.line.connect(liffId);
      const idToken = this.line.headers()['X-Line-Id-Token'];
      const r = await firstValueFrom(this.http.post<{ user: Member }>(this.api + '/line-login', { idToken }).pipe(timeout(20000)));
      return r.user;
    } catch (e) {
      const err = e as HttpErrorResponse;
      if (err?.status === 404 && err.error?.code === 'LINE_NOT_BOUND') { this.notBound.set(true); return null; }
      if (err?.status === 403) { this.message.set(err.error?.message || '這個帳號無法使用 LINE 登入。'); return null; }
      // LIFF not available (e.g. opened outside LINE) or LINE unreachable: fall back to Email sign-in.
      if (err instanceof HttpErrorResponse) this.message.set(err.error?.message || 'LINE 登入暫時無法完成，請改用 Email 登入。');
      return null;
    }
  }

  private async loadDashboard() {
    const jobs: Promise<unknown>[] = [
      firstValueFrom(this.orders.getMyOrders('all').pipe(timeout(15000))).then((rows) => {
        const c = { awaiting_payment: 0, awaiting_shipment: 0, shipped: 0 };
        for (const o of rows ?? []) { const k = categoryFor(o) as keyof typeof c; if (k in c) c[k]++; }
        this.counts.set(c);
      }).catch(() => undefined),
      firstValueFrom(this.points.summary().pipe(timeout(15000))).then((s) => this.pointsSummary.set(s)).catch(() => undefined),
      firstValueFrom(this.http.get<{ items: { kind: string; payment_status: string; order_status: string; refund_state?: string }[] }>(this.api + '/commerce/orders').pipe(timeout(15000)))
        .then((d) => this.treatments.set((d.items ?? []).filter((o) => o.kind === 'service' && o.payment_status === '已付款' && !['已取消', '已完成'].includes(o.order_status) && (!o.refund_state || o.refund_state === 'none')).length))
        .catch(() => undefined),
    ];
    if (this.bindingEnabled())
      jobs.push(firstValueFrom(this.http.get<{ linked: boolean }>(this.api + '/line/status').pipe(timeout(15000))).then((s) => this.lineLinked.set(!!s.linked)).catch(() => undefined));
    await Promise.all(jobs);
  }

  /** Bind this member to LINE; LINE brings them back here afterwards. */
  async bindLine() {
    if (this.binding() || !this.consent()) return;
    this.binding.set(true); this.message.set('');
    try {
      const r = await firstValueFrom(this.http.post<{ authorization_url: string }>(this.api + '/line/bind', { consent: true, returnTo: 'liff' }));
      const url = new URL(r.authorization_url);
      if (url.origin !== 'https://access.line.me') throw Error();
      window.location.assign(url.href);
    } catch (e) {
      this.message.set((e as HttpErrorResponse)?.error?.message || 'LINE 綁定暫時無法開始，請稍後再試。');
      this.binding.set(false);
    }
  }
  logout() { this.auth.logout(); this.member.set(null); this.state.set('login'); }
}
