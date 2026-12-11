import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { RouterOutlet, RouterLink, RouterLinkActive, Router, NavigationEnd } from '@angular/router';
import { filter } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AdminIcon } from '../admin-icon';
import { SIDEBAR, adminContext, sidebarSection } from '../admin-navigation';
import { AdminTodos } from '../admin-todos';
import { POINTS_MALL_SHIPPING_UI } from '../../services/points-mall-shipping';
import { COMMERCE_RELEASE_UI } from '../../commerce/commerce-features';
import { POINTS_MALL_REFUND_CASES_UI } from '../../services/points-mall-refund-cases';

@Component({
  selector: 'app-admin-layout',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, AdminIcon],
  templateUrl: './admin-layout.html',
  styleUrl: './admin-layout.css',
})
export class AdminLayout {
  // Sidebar: fewer sections that fold open (the overview page keeps the finer list). The current page's section is open.
  readonly navSections = SIDEBAR;
  /** Waiting work (待核對匯款, 待出貨, 待審核退款 / 評論, 預約申請) as small numbers beside the pages and sections. */
  private readonly todoCounts = inject(AdminTodos);
  pending(path: string) { return this.todoCounts.byPath().get(path) ?? 0; }
  sectionPending(label: string) {
    const section = SIDEBAR.find((s) => s.label === label);
    let n = 0;
    for (const [path, count] of this.todoCounts.byPath()) if (section?.items.some((i) => path === i.path || path.startsWith(i.path + '/'))) n += count;
    return n;
  }
  private readonly opened = signal(new Set<string>());
  isOpen(label: string) { return this.opened().has(label); }
  toggleSection(label: string) {
    const next = new Set(this.opened());
    if (!next.delete(label)) next.add(label);
    this.opened.set(next);
  }
  /** The section holds the page shown now (its title stays highlighted while folded). */
  current(label: string) { return sidebarSection(this.context().activePath) === label; }
  /** Opening a page opens its section (others stay as the admin left them). */
  private openCurrent() {
    const label = sidebarSection(this.context().activePath);
    if (label && !this.opened().has(label)) this.opened.set(new Set([...this.opened(), label]));
  }
  // Redemption orders: the legacy shipping UI, or the checkout-v2 admin orders page in the release build.
  readonly mallShipping = inject(POINTS_MALL_SHIPPING_UI) || inject(COMMERCE_RELEASE_UI);
  readonly refundCasesUI = inject(POINTS_MALL_REFUND_CASES_UI);
  private router = inject(Router);
  private document = inject(DOCUMENT);
  private destroy = inject(DestroyRef);
  private previousOverflow: string | null = null;
  @ViewChild('menuToggle') private menuToggle?: ElementRef<HTMLButtonElement>;
  @ViewChild('sidebar') private sidebar?: ElementRef<HTMLElement>;
  url = signal(this.router.url);
  mobileNavOpen = signal(false);
  context = computed(() => adminContext(this.url()));
  constructor() {
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroy),
      )
      .subscribe((event) => {
        const wasOpen = this.mobileNavOpen();
        this.url.set(event.urlAfterRedirects);
        this.openCurrent();
        void this.todoCounts.refresh();
        this.closeMenu(false);
        if (wasOpen) queueMicrotask(() => this.document.getElementById('admin-main')?.focus());
      });
    this.openCurrent();
    void this.todoCounts.refresh();
    this.destroy.onDestroy(() => this.closeMenu(false));
  }
  openMenu() {
    if (this.previousOverflow === null) {
      this.previousOverflow = this.document.body.style.overflow;
      this.document.body.style.overflow = 'hidden';
    }
    this.mobileNavOpen.set(true);
    queueMicrotask(() => {
      if (this.mobileNavOpen())
        this.sidebar?.nativeElement.querySelector<HTMLButtonElement>('.nav-close')?.focus();
    });
  }
  closeMenu(restore = true) {
    const wasOpen = this.mobileNavOpen();
    this.mobileNavOpen.set(false);
    if (this.previousOverflow !== null) {
      this.document.body.style.overflow = this.previousOverflow;
      this.previousOverflow = null;
    }
    if (restore && wasOpen) this.menuToggle?.nativeElement.focus();
  }
  @HostListener('window:resize') resize() {
    if ((this.document.defaultView?.innerWidth ?? 0) > 800) this.closeMenu(false);
  }
  @HostListener('document:keydown', ['$event']) keyboard(event: KeyboardEvent) {
    if (!this.mobileNavOpen()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeMenu();
    }
    if (event.key === 'Tab') {
      const elements = Array.from(
        this.sidebar?.nativeElement.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input',
        ) ?? [],
      ).filter((e) => !e.closest('[hidden]')); // links of a folded section cannot take focus
      const first = elements[0],
        last = elements.at(-1);
      if (
        first &&
        (event.shiftKey
          ? this.document.activeElement === first
          : this.document.activeElement === last)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  }
}
