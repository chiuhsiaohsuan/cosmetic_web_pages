import { Component, Injector, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { AdminIcon } from './admin-icon';
import { ADMIN_GROUPS } from './admin-navigation';
import { CommerceAdminApi } from './commerce/commerce-admin-api';
import { healthProblems } from './commerce/commerce-health';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { environment } from '../../enviroments/enviroment';

/** One to-do tile: count is null while loading, '—' when it could not be read. */
interface Todo { key: string; label: string; path: string; query?: Record<string, string>; count: number | null | '—'; hint: string; }

@Component({
  selector: 'app-admin-overview',
  imports: [RouterLink, AdminIcon],
  templateUrl: './admin-overview.html',
  styleUrl: './admin-overview.css',
})
export class AdminOverview {
  private readonly commerce = inject(CommerceAdminApi);
  // Resolved only when counting, so a missing points service affects that one tile.
  private readonly injector = inject(Injector);
  private readonly http = inject(HttpClient);
  readonly today = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date());
  // Every admin page appears here, grouped like the sidebar (the overview itself is excluded).
  readonly groups = ADMIN_GROUPS.slice(1);
  readonly todos = signal<Todo[]>([
    { key: 'payments', label: '待核對匯款', path: '/admin/payments', count: null, hint: '會員已回報，等待核對入帳' },
    { key: 'shipping', label: '一般訂單待出貨', path: '/admin/orders', count: null, hint: '已收款，尚未出貨' },
    { key: 'mall', label: '兌換訂單待出貨', path: '/admin/points-mall/orders', count: null, hint: '點數商城兌換，尚未出貨' },
    { key: 'refunds', label: '待審核退款', path: '/admin/refunds', count: null, hint: '會員申請退款' },
    { key: 'bookings', label: '預約申請', path: '/admin/service-schedule', count: null, hint: '等待確認的療程預約' },
  ]);

  /** 系統狀態 problems (background worker, LINE quota); empty when fine or when it cannot be read. */
  readonly problems = signal<string[]>([]);

  async ngOnInit() {
    Promise.resolve().then(() => this.commerce.health()).then((h) => this.problems.set(healthProblems(h)), () => undefined);
    const set = (key: string, count: number | '—') => this.todos.update((list) => list.map((t) => (t.key === key ? { ...t, count } : t)));
    const read = async (key: string, job: () => Promise<number>) => { try { set(key, await job()); } catch { set(key, '—'); } };
    const api = environment.apiUrl + '/commerce';
    const orders = Promise.resolve().then(() => this.commerce.orders());
    orders.catch(() => undefined);
    await Promise.all([
      read('payments', async () => (await orders).filter((o) => o.order_status === '待付款' && o.payment_status !== '已付款' && !!o.reported_at).length),
      read('shipping', async () => (await orders).filter((o) => o.kind === 'physical' && o.order_status === '已成立' && o.payment_status === '已付款').length),
      read('mall', async () => (await firstValueFrom(this.injector.get(PointsMallCheckoutApi).list(true, 'awaiting_dispatch').pipe(timeout(15000)))).data.length),
      read('refunds', async () => (await this.commerce.refunds()).filter((r) => r.status === 'requested').length),
      (async () => {
        try {
          const cap = await firstValueFrom(this.http.get<{ enabled?: boolean; requestsEnabled?: boolean }>(api + '/booking/capabilities').pipe(timeout(15000)));
          if (cap.enabled !== true || cap.requestsEnabled !== true) { this.todos.update((list) => list.filter((t) => t.key !== 'bookings')); return; }
          const r = await firstValueFrom(this.http.get<{ items: { status: string }[] }>(api + '/booking/requests').pipe(timeout(15000)));
          set('bookings', r.items.filter((x) => x.status === 'pending').length);
        } catch { set('bookings', '—'); }
      })(),
    ]);
  }
}
