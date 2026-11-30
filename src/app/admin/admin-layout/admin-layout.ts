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
import { ADMIN_GROUPS, adminContext } from '../admin-navigation';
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
  // Sidebar sections come from the same list as the overview page and breadcrumbs.
  readonly navGroups = ADMIN_GROUPS.slice(1);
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
        this.closeMenu(false);
        if (wasOpen) queueMicrotask(() => this.document.getElementById('admin-main')?.focus());
      });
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
      );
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
