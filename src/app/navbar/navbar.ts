import {
  Component,
  HostListener,
  signal,
  OnInit,
  inject,
  ElementRef,
  DestroyRef,
  computed,
  viewChild,
} from '@angular/core';
import { RouterLink, Router, NavigationEnd } from '@angular/router';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { PromotionCombosApi } from '../shared/promotion-combos';
import { BUSINESS_DIVISIONS } from '../shared/business-divisions';
import { AuthService } from '../services/auth';
import { CartService } from '../services/cart';
import { SkuCartStore } from '../catalog/sku-cart';
import { NotificationBell, NotificationStore } from '../member/notifications';
import { COMMERCE_RELEASE_UI } from '../commerce/commerce-features';
import { CatalogApi } from '../catalog/catalog-api';
import { MiniCart } from './mini-cart';
import { NavSearch } from './nav-search';

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [RouterLink,NotificationBell,MiniCart,NavSearch],
  templateUrl: './navbar.html',
  styleUrl: './navbar.css',
})
export class Navbar implements OnInit {
  releaseUI=inject(COMMERCE_RELEASE_UI);
  /** Only divisions the back office has switched on (啟用 + 顯示在前台選單); none are listed until the API answers. */
  divisions=signal<{ slug: string; name: string; description: string }[]>([]);
  /** 優惠組合 link under 商品與服務, only while a combo is running. */
  readonly hasCombos = toSignal(inject(PromotionCombosApi).all$.pipe(map((x) => x.some((c) => c.kind === 'bundle'))), { initialValue: false });
  private catalog=inject(CatalogApi);
  private suppressProductHover=false;
  openProducts(){if(!this.suppressProductHover&&window.innerWidth>1024&&window.matchMedia('(hover:hover)').matches)this.productOpen.set(true);}
  leaveProducts(){this.suppressProductHover=false;if(window.innerWidth>1024&&!this.host.nativeElement.querySelector('.product-disclosure')?.contains(document.activeElement))this.productOpen.set(false);}
  productsFocusOut(event:FocusEvent){if(!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node|null))this.productOpen.set(false);}
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private destroy = inject(DestroyRef);
  productOpen = signal(false);
  toggleProducts(event: Event) {
    event.stopPropagation();
    this.productOpen.update((v) => !v);
  }
  @HostListener('document:keydown.escape')
  escapeProducts() {
    if (this.showMemberMenu) {
      this.showMemberMenu = false;
      this.host.nativeElement.querySelector<HTMLButtonElement>('.member-btn')?.focus();
    }
    if (this.productOpen()) {
      this.suppressProductHover=true;
      this.productOpen.set(false);
      this.host.nativeElement.querySelector<HTMLButtonElement>('.product-trigger')?.focus();
    }
  }

  private cartService = inject(CartService);
  private notifications = inject(NotificationStore);
  private router = inject(Router);
  private skuCart = inject(SkuCartStore);
  cartCount = this.skuCart.badgeCount;
  /** 迷你購物車 under the cart icon: desktop pointer only (a tap still goes straight to the cart page). */
  cartOpen = signal(false);
  miniCartReady = computed(() => this.skuCart.capabilityReady() && this.skuCart.enabled());
  private readonly miniCart = viewChild(MiniCart);
  private canHover() { return window.innerWidth > 1024 && window.matchMedia('(hover:hover)').matches; }
  openCart() { if (this.canHover()) this.cartOpen.set(true); }
  /** Opened from the keyboard too (Tab onto the cart icon), not by the focus a click leaves behind. */
  cartFocusIn(event: FocusEvent) { if ((event.target as HTMLElement).matches?.(':focus-visible')) this.openCart(); }
  leaveCart() { if (!this.miniCart()?.isConfirming()) this.cartOpen.set(false); }
  /** After the 移除 confirmation: stay open only while the pointer is still over the cart. */
  cartSettled() { if (!this.host.nativeElement.querySelector('.cart-wrap')?.matches(':hover')) this.cartOpen.set(false); }
  cartFocusOut(event: FocusEvent) { if (!this.miniCart()?.isConfirming() && !(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) this.cartOpen.set(false); }
  closeCart() { if (!this.miniCart()?.isConfirming()) this.cartOpen.set(false); }
  /** 漢堡選單 */
  isMenuOpen = signal(false);

  /** 手機版 Accordion */
  aboutOpen = signal(false);
  blogOpen = signal(false);
  /**會員menu */
  showMemberMenu = false;

  toggleMemberMenu(event: MouseEvent) {
    event.stopPropagation();

    this.showMemberMenu = window.innerWidth > 1024 ? true : !this.showMemberMenu;
  }

  openMemberMenu() { if (window.innerWidth > 1024) this.showMemberMenu = true; }
  leaveMemberMenu() { if (window.innerWidth > 1024) this.showMemberMenu = false; }
  memberFocusOut(event: FocusEvent) {
    if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) this.showMemberMenu = false;
  }

  handleMemberDropdownAction(event?: MouseEvent): void {
    event?.stopPropagation();
    this.showMemberMenu = false;
    this.closeMenu();
  }

  @HostListener('document:click')
  closeMemberMenu() {
    this.showMemberMenu = false;
    this.productOpen.set(false);
  }

  /** 開關 Drawer */
  toggleMenu(): void {
    const open = !this.isMenuOpen();

    this.isMenuOpen.set(open);

    // 關閉時收起所有子選單
    if (!open) {
      this.closeSubMenus();
    }

    // 防止背景滾動
    document.body.style.overflow = open ? 'hidden' : '';
  }

  /** 關閉 Drawer */
  closeMenu(): void {
    this.isMenuOpen.set(false);
    this.closeSubMenus();
    document.body.style.overflow = '';
  }

  /** 關於我們 */
  toggleAbout(event: Event): void {
    event.preventDefault();
    event.stopPropagation();

    this.aboutOpen.update((v) => !v);

    if (this.aboutOpen()) {
      this.blogOpen.set(false);
    }
  }

  /** 部落格 */
  toggleBlog(event: Event): void {
    if (window.innerWidth > 1024) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    this.blogOpen.update((v) => !v);

    if (this.blogOpen()) {
      this.aboutOpen.set(false);
    }
  }

  /** 收合全部子選單 */
  private closeSubMenus(): void {
    this.productOpen.set(false);
    this.aboutOpen.set(false);
    this.blogOpen.set(false);
  }

  /** 視窗放大回桌機 */
  @HostListener('window:resize')
  onResize(): void {
    // Do not leave the mobile drawer covering page content after a viewport change.
    this.closeMenu();
    if (window.innerWidth > 1024) {
      this.aboutOpen.set(false);
      this.blogOpen.set(false);
    }
  }
  isLogin = signal(false);
  isGuest = signal(false);
  isAdmin=signal(false);
  userName = '';
  constructor(public auth: AuthService) {}

  ngOnInit() {
    this.skuCart.init();
    this.catalog.divisions().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (response) => {
        // Names and order come from 後台 › 商品分類; the short menu description stays built in.
        this.divisions.set(response.items.flatMap((d) => {
          const known = BUSINESS_DIVISIONS.find((b) => b.slug === d.code);
          return known ? [{ slug: d.code, name: d.name || known.name, description: known.description }] : [];
        }));
      },
      error: () => this.divisions.set([]),
    });
    this.router.events.pipe(takeUntilDestroyed(this.destroy)).subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.closeMenu();
      }
    });
    this.auth.loginStatus$.pipe(takeUntilDestroyed(this.destroy)).subscribe((status) => {
      this.isLogin.set(status);
      this.isAdmin.set(status && this.auth.getUser()?.role==='admin');
      this.isGuest.set(status && this.auth.getUser()?.role==='guest');

      if (status) {
        this.userName = this.auth.getUserName();

        const user = this.auth.getUser();

        if (user && user.role!=='admin') {
          this.cartService.loadCart(user.id);
        } else { this.cartService.clearCart();
        }
      } else {
        this.userName = '';

          this.cartService.useGuestCart();
      }
    });
  }

  logout() {
    this.notifications.clear();
    this.showMemberMenu = false;
    this.closeMenu();
    this.auth.logout();
    this.cartService.clearCart();
    this.router.navigate(['/']);
  }
}
