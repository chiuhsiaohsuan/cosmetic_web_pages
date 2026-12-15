import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { CommerceAdminApi } from './commerce/commerce-admin-api';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { ProductReviewsApi } from '../services/product-reviews';
import { environment } from '../../enviroments/enviroment';

/** One to-do: count is null while loading, '—' when it could not be read. */
export interface Todo { key: string; label: string; path: string; count: number | null | '—'; hint: string; }

const TODOS: Todo[] = [
  { key: 'payments', label: '待核對匯款', path: '/admin/payments', count: null, hint: '會員已回報，等待核對入帳' },
  { key: 'shipping', label: '一般訂單待出貨', path: '/admin/orders', count: null, hint: '已收款，尚未出貨' },
  { key: 'mall', label: '兌換訂單待出貨', path: '/admin/points-mall/orders', count: null, hint: '點數商城兌換，尚未出貨' },
  { key: 'refunds', label: '待審核退款', path: '/admin/refunds', count: null, hint: '會員申請退款' },
  { key: 'bookings', label: '預約申請', path: '/admin/service-schedule', count: null, hint: '等待確認的療程預約' },
  { key: 'reviews', label: '待審核評論', path: '/admin/reviews', count: null, hint: '會員評論的文字，等待審核後刊登' },
];
/** Counts are read again at most once a minute (on opening a page), so moving around 後台 stays light. */
export const TODO_REFRESH_MS = 60_000;

/**
 * 今日待辦 for 工作總覽 and the sidebar numbers. Read from the same lists the work pages use, so both places agree
 * with what the admin sees after clicking.
 */
@Injectable({ providedIn: 'root' })
export class AdminTodos {
  private readonly commerce = inject(CommerceAdminApi);
  // Resolved only when counting, so a missing points service affects that one count.
  private readonly injector = inject(Injector);
  private readonly http = inject(HttpClient);
  readonly todos = signal<Todo[]>(TODOS.map((t) => ({ ...t })));
  private lastRun = 0;
  private running: Promise<void> | null = null;

  /** Waiting work per page path (only real numbers above zero). */
  readonly byPath = computed(() => {
    const m = new Map<string, number>();
    for (const t of this.todos()) if (typeof t.count === 'number' && t.count > 0) m.set(t.path, t.count);
    return m;
  });

  /** Reads the counts again; without force, only when the last reading is older than a minute. */
  refresh(force = false): Promise<void> {
    if (this.running) return this.running;
    if (!force && Date.now() - this.lastRun < TODO_REFRESH_MS) return Promise.resolve();
    this.lastRun = Date.now();
    this.running = this.count().finally(() => { this.running = null; });
    return this.running;
  }

  private async count() {
    const set = (key: string, count: number | '—') => this.todos.update((list) => list.map((t) => (t.key === key ? { ...t, count } : t)));
    const read = async (key: string, job: () => Promise<number>) => { try { set(key, await job()); } catch { set(key, '—'); } };
    const api = environment.apiUrl + '/commerce';
    const orders = Promise.resolve().then(() => this.commerce.orders());
    orders.catch(() => undefined);
    await Promise.all([
      // One 合併付款 group is one transfer to check, however many orders it covers.
      read('payments', async () => new Set((await orders).filter((o) => o.order_status === '待付款' && o.payment_status !== '已付款' && !!o.reported_at)
        .map((o) => (o.payment_group ? 'g' + o.payment_group.groupId : String(o.order_id)))).size),
      read('shipping', async () => (await orders).filter((o) => o.kind === 'physical' && o.order_status === '已成立' && o.payment_status === '已付款').length),
      read('mall', async () => (await firstValueFrom(this.injector.get(PointsMallCheckoutApi).list(true, 'awaiting_dispatch').pipe(timeout(15000)))).data.length),
      read('refunds', async () => (await this.commerce.refunds()).filter((r) => r.status === 'requested').length),
      read('reviews', async () => (await firstValueFrom(this.injector.get(ProductReviewsApi).adminList('pending', 1).pipe(timeout(15000)))).counts.pending),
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
