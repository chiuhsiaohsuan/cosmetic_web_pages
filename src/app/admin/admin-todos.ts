import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { CommerceAdminApi } from './commerce/commerce-admin-api';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { ProductReviewsApi } from '../services/product-reviews';
import { environment } from '../../enviroments/enviroment';

/** One to-do: count is null while loading, '—' when it could not be read. */
export interface Todo { key: string; label: string; path: string; count: number | null | '—'; hint: string; /** Shown only while above zero (exceptions). */ onlyWhenAny?: boolean; }

const TODOS: Todo[] = [
  { key: 'payments', label: '待核對匯款', path: '/admin/payments', count: null, hint: '會員已回報，等待核對入帳' },
  { key: 'shipping', label: '一般訂單待出貨', path: '/admin/orders', count: null, hint: '已收款，尚未出貨' },
  { key: 'mall', label: '兌換訂單待出貨', path: '/admin/points-mall/orders', count: null, hint: '點數商城兌換，尚未出貨' },
  { key: 'refunds', label: '待審核退款', path: '/admin/refunds', count: null, hint: '會員申請退款' },
  { key: 'exchanges', label: '換貨待處理', path: '/admin/exchanges', count: null, hint: '待核准，或已核准待寄出新品', onlyWhenAny: true },
  { key: 'chat', label: '客服訊息待回覆', path: '/admin/chat', count: null, hint: '前台線上客服的留言，尚未回覆' },
  { key: 'bookings', label: '預約申請', path: '/admin/service-schedule', count: null, hint: '等待確認的療程預約' },
  { key: 'reviews', label: '待審核評論', path: '/admin/reviews', count: null, hint: '會員評論的文字，等待審核後刊登' },
  { key: 'surveyLow', label: '問卷低分待處理', path: '/admin/surveys', count: null, hint: '評分 1–2 顆星或推薦分數 0–6，請主動聯繫', onlyWhenAny: true },
  { key: 'stock', label: '庫存不足', path: '/admin/products/stock-alerts', count: null, hint: '販售中的規格已售完或低於門檻', onlyWhenAny: true },
  { key: 'online', label: '線上付款待處理', path: '/admin/payments', count: null, hint: '已付款但未入帳到訂單，需人工退款', onlyWhenAny: true },
  { key: 'cardRefunds', label: '刷退結果待確認', path: '/admin/refunds', count: null, hint: '未收到綠界回覆，請到綠界後台確認', onlyWhenAny: true },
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
  /** Every to-do with its count (the sidebar numbers); `todos` is what 今日待辦 lists. */
  readonly all = signal<Todo[]>(TODOS.map((t) => ({ ...t })));
  /** What 今日待辦 lists: the exceptions only while there is one. */
  readonly todos = computed(() => this.all().filter((t) => !t.onlyWhenAny || (typeof t.count === 'number' && t.count > 0)));
  private lastRun = 0;
  private running: Promise<void> | null = null;

  /** Waiting work per page path (only real numbers above zero). */
  readonly byPath = computed(() => {
    const m = new Map<string, number>();
    for (const t of this.all()) if (typeof t.count === 'number' && t.count > 0) m.set(t.path, (m.get(t.path) ?? 0) + t.count);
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
    const set = (key: string, count: number | '—') => this.all.update((list) => list.map((t) => (t.key === key ? { ...t, count } : t)));
    const read = async (key: string, job: () => Promise<number>) => { try { set(key, await job()); } catch { set(key, '—'); } };
    const api = environment.apiUrl + '/commerce';
    const orders = Promise.resolve().then(() => this.commerce.orders());
    orders.catch(() => undefined);
    const refunds = Promise.resolve().then(() => this.commerce.refunds());
    refunds.catch(() => undefined);
    await Promise.all([
      // One 合併付款 group is one transfer to check, however many orders it covers.
      read('payments', async () => new Set((await orders).filter((o) => o.order_status === '待付款' && o.payment_status !== '已付款' && !!o.reported_at)
        .map((o) => (o.payment_group ? 'g' + o.payment_group.groupId : String(o.order_id)))).size),
      read('shipping', async () => (await orders).filter((o) => o.kind === 'physical' && o.order_status === '已成立' && o.payment_status === '已付款').length),
      read('mall', async () => (await firstValueFrom(this.injector.get(PointsMallCheckoutApi).list(true, 'awaiting_dispatch').pipe(timeout(15000)))).data.length),
      read('refunds', async () => (await refunds).filter((r) => r.status === 'requested').length),
      // 刷退 sent but ECPay never answered: the admin checks ECPay's back office, then settles the refund by hand.
      read('cardRefunds', async () => (await refunds).filter((r) => r.status === 'requested' && r.card_refund?.status === 'sending').length),
      // Paid at 綠界 but not on any order (cancelled meanwhile): refund it, then write down what was done (付款核對).
      read('online', async () => (await firstValueFrom(this.http.get<{ items: unknown[] }>(api + '/ecpay/admin/unapplied').pipe(timeout(15000)))).items.length),
      read('stock', async () => (await firstValueFrom(this.http.get<{ items: unknown[] }>(environment.apiUrl + '/v2/admin/stock-alerts').pipe(timeout(15000)))).items.length),
      // 換貨申請 (074): waiting for a decision, or approved and waiting for the replacement to be sent.
      read('exchanges', async () => {
        const r = await firstValueFrom(this.http.get<{ counts: Record<string, number> }>(environment.apiUrl + '/admin/exchanges', { params: { status: 'requested' } }).pipe(timeout(15000)));
        return (r.counts['requested'] ?? 0) + (r.counts['approved'] ?? 0);
      }),
      // 線上客服 (076): threads whose last message is the customer's. Hidden before 076 is applied.
      (async () => {
        try {
          const r = await firstValueFrom(this.http.get<{ counts: Record<string, number> }>(environment.apiUrl + '/admin/chat', { params: { status: 'waiting' } }).pipe(timeout(15000)));
          set('chat', r.counts['waiting'] ?? 0);
        } catch (e) {
          if ((e as { status?: number })?.status === 503) this.all.update((list) => list.filter((t) => t.key !== 'chat'));
          else set('chat', '—');
        }
      })(),
      // 問卷低分 (089): answers not yet marked 已處理; 0 before 089 is applied.
      read('surveyLow', async () => (await firstValueFrom(this.http.get<{ count: number }>(environment.adminApiUrl + '/surveys/low-scores').pipe(timeout(15000)))).count),
      read('reviews', async () => (await firstValueFrom(this.injector.get(ProductReviewsApi).adminList('pending', 1).pipe(timeout(15000)))).counts.pending),
      (async () => {
        try {
          const cap = await firstValueFrom(this.http.get<{ enabled?: boolean; requestsEnabled?: boolean }>(api + '/booking/capabilities').pipe(timeout(15000)));
          if (cap.enabled !== true || cap.requestsEnabled !== true) { this.all.update((list) => list.filter((t) => t.key !== 'bookings')); return; }
          const r = await firstValueFrom(this.http.get<{ items: { status: string }[] }>(api + '/booking/requests').pipe(timeout(15000)));
          set('bookings', r.items.filter((x) => x.status === 'pending').length);
        } catch { set('bookings', '—'); }
      })(),
    ]);
  }
}
