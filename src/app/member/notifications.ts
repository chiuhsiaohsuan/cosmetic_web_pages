import { MemberPageHeader } from './member-page-header';
import {
  Injectable,
  inject,
  signal,
  DestroyRef,
  Component,
  Input,
  HostListener,
  ElementRef,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DatePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { Subscription, finalize } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from '../services/auth';
import { environment } from '../../enviroments/enviroment';
export interface MemberNotification {
  id: string;
  kind: string;
  category: string;
  title: string;
  summary: string;
  createdAt: string;
  readAt: string | null;
  orderId: string | null;
  familyId?: string | null;
}
/** Short headings per kind (mirrors backend commerce-notifications TITLES). Older notifications stored the full
 *  sentence as their title too, so the list showed it twice; they get the heading here. */
const NOTICE_TITLES: Record<string, string> = {"order_created":"已收到訂單", "payment_confirmed":"已確認收款", "payment_report_rejected":"付款回報未核對成功", "shipment_dispatched":"訂單已出貨", "shipment_updated":"配送資料已更新", "order_cancelled":"訂單已取消", "points_pending":"點數待生效", "points_available":"點數已生效", "points_expiring_30":"點數將於 30 天內到期", "points_expiring_7":"點數將於 7 天內到期", "points_recovered":"點數已回收", "points_debt_settled":"點數已抵扣待補點數", "email_changed":"會員信箱已變更", "appointment_confirmed":"療程預約已確認", "appointment_cancelled":"療程預約已取消", "appointment_reminder":"療程即將開始", "booking_request_received":"已收到預約申請", "booking_request_rejected":"預約申請未獲確認", "booking_request_cancelled":"預約申請已取消", "refund_requested":"已收到退款申請", "refund_approved":"退款已完成", "refund_rejected":"退款申請審核完成", "redemption_dispatched":"兌換商品已出貨", "redemption_updated":"兌換商品配送資料已更新", "redemption_store_closed":"請重新選擇取件門市", "pickup_store_closed":"請重新選擇取件門市", "review_approved":"評論心得已公開", "review_rejected":"評論心得未通過審核", "review_hidden":"評論心得已隱藏", "review_invite":"歡迎分享商品使用心得", "points_reward":"您獲得獎勵點數", "coupon_issued":"您有一張新的優惠券", "coupon_expiring":"優惠券即將到期", "cart_reminder":"購物車還有商品未結帳", "exchange_requested":"已收到換貨申請", "exchange_approved":"換貨申請已核准", "exchange_rejected":"換貨申請未核准", "exchange_completed":"換貨商品已寄出", "tier_upgraded":"會員等級已提升", "tier_renewed":"會員等級已續保", "tier_downgraded":"會員等級已調整", "tier_expiring":"會員等級即將重新評估", "package_sessions_left":"包堂還有堂數可以預約", "service_revisit":"歡迎再次預約療程", "survey_invite":"邀請您填寫問卷", "stored_value_added":"儲值金已入帳", "stored_value_withdrawn":"儲值金已退還"};
export function withHeading(n: MemberNotification): MemberNotification {
  const title = NOTICE_TITLES[n.kind];
  if (title && n.title !== title && (n.title === n.summary || n.summary.startsWith(n.title))) return { ...n, title };
  return n;
}
export interface NotificationSnapshot {
  items: MemberNotification[];
  unreadCount: number;
  throughId: string | null;
  nextCursor: string | null;
}
@Injectable({ providedIn: 'root' })
export class NotificationStore {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private destroy = inject(DestroyRef);
  private owner: number | null = null;
  private epoch = 0;
  private request?: Subscription;
  private mutation?: Subscription;
  private url = environment.apiUrl + '/member/notifications';
  items = signal<MemberNotification[]>([]);
  unread = signal(0);
  loading = signal(false);
  busy = signal(false);
  error = signal('');
  next = signal<string | null>(null);
  through = signal<string | null>(null);
  category = signal('all');
  constructor() {
    this.auth.loginStatus$.pipe(takeUntilDestroyed(this.destroy)).subscribe((logged) => {
      const owner = logged ? (this.auth.getUser()?.id ?? null) : null;
      if (owner !== this.owner) {
        this.clear();
        this.owner = owner;
        if (owner) this.refresh();
      }
    });
    this.destroy.onDestroy(() => this.clear());
  }
  clear() {
    this.epoch++;
    this.request?.unsubscribe();
    this.mutation?.unsubscribe();
    this.owner = null;
    this.items.set([]);
    this.unread.set(0);
    this.next.set(null);
    this.through.set(null);
    this.loading.set(false);
    this.busy.set(false);
    this.error.set('');
    this.category.set('all');
  }
  private apply(s: NotificationSnapshot) {
    this.items.set(s.items.map(withHeading));
    this.unread.set(s.unreadCount);
    this.next.set(s.nextCursor);
    this.through.set(s.throughId);
  }
  refresh(more = false) {
    if (!this.owner || this.busy()) return;
    const before = more ? this.next() : null;
    if (more && !before) return;
    this.request?.unsubscribe();
    const epoch = this.epoch;
    this.loading.set(true);
    this.error.set('');
    this.request = this.http
      .get<NotificationSnapshot>(this.url, {
        withCredentials: true,
        params: { category: this.category(), ...(before ? { before } : {}) },
      })
      .subscribe({
        next: (s) => {
          if (epoch !== this.epoch) return;
          const prior = more ? this.items() : [];
          this.apply({
            ...s,
            items: [...prior, ...s.items.filter((n) => !prior.some((p) => p.id === n.id))],
          });
          this.loading.set(false);
        },
        error: (e) => {
          if (epoch !== this.epoch) return;
          this.loading.set(false);
          this.error.set(
            e.error?.code === 'NOTIFICATIONS_DISABLED'
              ? '站內通知尚未開放。'
              : '通知載入失敗，請重新整理。',
          );
        },
      });
  }
  select(category: string) {
    if (this.busy()) return;
    this.category.set(category);
    this.items.set([]);
    this.refresh();
  }
  read(n: MemberNotification, done?: () => void) {
    if (n.readAt) {
      done?.();
      return;
    }
    this.write('/' + n.id + '/read', {}, done);
  }
  readAll() {
    if (this.through()) this.write('/read-all', { throughId: this.through() });
  }
  private write(path: string, body: object, done?: () => void) {
    if (!this.owner || this.busy()) return;
    this.request?.unsubscribe();
    this.loading.set(false);
    const epoch = this.epoch;
    this.busy.set(true);
    this.error.set('');
    this.mutation = this.http
      .post<NotificationSnapshot>(this.url + path, body, { withCredentials: true })
      .pipe(
        finalize(() => {
          if (epoch === this.epoch) this.busy.set(false);
        }),
      )
      .subscribe({
        next: (s) => {
          if (epoch !== this.epoch) return;
          this.category.set('all');
          this.apply(s);
          done?.();
        },
        error: () => {
          if (epoch !== this.epoch) return;
          this.error.set('已讀操作未確認，請重新整理；系統不會自動重送。');
        },
      });
  }
}
@Component({
  selector: 'app-notification-list',
  imports: [DatePipe],
  templateUrl: './notifications.html',
  styleUrl: './notifications.css',
})
export class NotificationList {
  @Input() compact = false;
  store = inject(NotificationStore);
  private router = inject(Router);
  labels: Record<string, string> = {
    order: '訂單',
    payment: '付款',
    shipment: '配送',
    security: '帳號安全',
    points: '點數',
  };
  readonly categories = [
    { value: 'all', label: '全部' }, { value: 'order', label: '訂單' }, { value: 'payment', label: '付款' },
    { value: 'shipment', label: '配送' }, { value: 'points', label: '點數' }, { value: 'security', label: '帳號安全' },
  ];
  /** 剛剛 / N 分鐘前 / N 小時前 / N 天前, then the Taipei date. */
  when(iso: string) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return '剛剛';
    if (s < 3600) return Math.floor(s / 60) + ' 分鐘前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小時前';
    if (s < 7 * 86400) return Math.floor(s / 86400) + ' 天前';
    return new Date(t + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '/');
  }
  open(n: MemberNotification) {
    this.store.read(n, () => {
      if (n.category === 'points') this.router.navigate(['/member/points']);
      else if (n.kind === 'coupon_issued' || n.kind === 'coupon_expiring') this.router.navigate(['/member/coupons']);
      else if (n.kind.startsWith('tier_')) this.router.navigate(['/member/tier']);
      else if (n.kind === 'cart_reminder') this.router.navigate(['/cart']);
      else if (n.kind.startsWith('redemption_') && n.orderId && /^[1-9][0-9]{0,19}$/.test(n.orderId))
        this.router.navigate(['/member/points/mall/orders', n.orderId]);
      // 線上客服 (076): opens the chat window on the page shown.
      else if (n.kind === 'chat_reply') this.router.navigate([], { queryParams: { chat: 'open' }, queryParamsHandling: 'merge' });
      else if ((n.kind === 'restock_available' || n.kind === 'price_drop') && n.familyId && /^[1-9][0-9]{0,19}$/.test(n.familyId))
        this.router.navigate(['/products/family', n.familyId]);
      // 療程後續關懷 (088).
      else if (n.kind === 'survey_invite') this.router.navigate(['/member/surveys']);
      // 儲值金 (091).
      else if (n.kind.startsWith('stored_value_')) this.router.navigate(['/member/stored-value']);
      else if (n.kind === 'package_sessions_left' || n.kind === 'service_revisit') this.router.navigate(['/member/booking']);
      else if(n.kind.startsWith('booking_request_'))this.router.navigate(['/member/booking']);
      else if(n.kind.startsWith('appointment_'))this.router.navigate(['/member/commerce']);
      else if (n.orderId && /^[1-9][0-9]{0,19}$/.test(n.orderId))
        this.router.navigate(['/orders'], { queryParams: { orderId: n.orderId } });
      else this.router.navigate(['/member/profile']);
    });
  }
}
@Component({
  selector: 'app-notifications-page',
  imports: [NotificationList, MemberPageHeader],
  template:
    '<app-member-page-header title="通知中心" description="掌握訂單、點數與帳號的重要消息。站內通知與 LINE / Email 發送結果分開管理。" eyebrow="MEMBER / NOTIFICATIONS" /><section class="notification-page"><app-notification-list /></section>',
  styles: [
    '.notification-page{margin:0;padding:8px 28px 20px;color:#38443d}h1{font-weight:500}',
  ],
})
export class NotificationsPage {}
@Component({
  selector: 'app-notification-bell',
  imports: [NotificationList, RouterLink],
  template: `
    <button
      type="button"
      class="bell"
      aria-label="通知中心"
      [attr.aria-expanded]="open"
      aria-controls="notification-panel"
      (click)="toggle()"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
        />
      </svg>
      @if (auth.isLogin() && store.unread() > 0) {
        <span class="notification-badge" aria-live="polite"
          >{{ store.unread() > 99 ? '99+' : store.unread()
          }}<span class="sr-only">則未讀通知</span></span
        >
      }
    </button>
    @if (open && auth.isLogin()) {
      <section id="notification-panel" class="notification-panel" aria-labelledby="notification-panel-title">
        <header>
          <h2 id="notification-panel-title">通知 @if (store.unread()) { <span class="count-pill">{{ store.unread() > 99 ? '99+' : store.unread() }}</span> }</h2>
          <button type="button" class="text-button" (click)="store.readAll()" [disabled]="!store.unread() || store.busy() || store.loading()">全部標記已讀</button>
        </header>
        <div class="panel-body"><app-notification-list [compact]="true" /></div>
        <a class="panel-footer" routerLink="/member/notifications" (click)="close(false)">查看全部通知 <span aria-hidden="true">→</span></a>
      </section>
    }
  `,
  styleUrl: './notifications.css',
})
export class NotificationBell {
  auth = inject(AuthService);
  store = inject(NotificationStore);
  private router = inject(Router);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private destroy = inject(DestroyRef);
  open = false;
  constructor() {
    this.auth.loginStatus$
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => (this.open = false));
    this.router.events.pipe(takeUntilDestroyed(this.destroy)).subscribe(() => (this.open = false));
  }
  toggle() {
    if (!this.auth.isLogin()) {
      this.router.navigate(['/login'], { queryParams: { returnUrl: '/member/notifications' } });
      return;
    }
    if (window.innerWidth <= 768) {
      this.router.navigate(['/member/notifications']);
      return;
    }
    this.open = !this.open;
    if (this.open) this.store.refresh();
  }
  close(focus = false) {
    this.open = false;
    if (focus) this.host.nativeElement.querySelector<HTMLButtonElement>('.bell')?.focus();
  }
  @HostListener('document:keydown.escape') escape() {
    if (this.open) this.close(true);
  }
  @HostListener('document:click', ['$event']) outside(event: Event) {
    if (!this.host.nativeElement.contains(event.target as Node)) this.close();
  }
}
