import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AdminLayout } from './admin-layout/admin-layout';
import { AdminOverview } from './admin-overview';
import { AdminReadiness } from './admin-readiness';
import { ADMIN_GROUPS, SIDEBAR_SECTIONS, adminContext } from './admin-navigation';
import { AdminTodos } from './admin-todos';
import { POINTS_MALL_SHIPPING_UI } from '../services/points-mall-shipping';
import { POINTS_MALL_REFUND_CASES_UI } from '../services/points-mall-refund-cases';
import { COMMERCE_RELEASE_UI } from '../commerce/commerce-features';
import { ProductList } from './products/product-list/product-list';
import { ProductService } from '../services/product';
import { CategoryService } from '../services/category';
import { of } from 'rxjs';
import { AdminMemberComponent } from './member/member';
import { AdminMemberService } from '../services/admin-member';
import { AuthService } from '../services/auth';
import { SkinAnalysisService } from '../services/skinAnalysis';
import { Component } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { routes } from '../app.routes';

@Component({ standalone: true, template: '' })
class AdminRouteStub {}

function refundCaseTestRoutes(): Routes {
  const admin = routes.find(route => route.path === 'admin');
  const feature = admin?.children?.find(route => route.path === 'points-mall/refund-cases' && route.canMatch);
  const fallback = admin?.children?.find(route => route.path === 'points-mall/refund-cases' && route.redirectTo);
  if (!feature || !fallback) throw Error('Refund case routes must include feature and disabled fallback');

  return [{
    path: 'admin',
    children: [
      { path: feature.path, canMatch: feature.canMatch, component: AdminRouteStub },
      { path: fallback.path, redirectTo: fallback.redirectTo, pathMatch: fallback.pathMatch },
      { path: 'readiness', component: AdminRouteStub },
    ],
  }];
}

async function refundCaseRouteUrl(enabled: boolean): Promise<string> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideRouter(refundCaseTestRoutes()),
      { provide: POINTS_MALL_REFUND_CASES_UI, useValue: enabled },
    ],
  });
  const router = TestBed.inject(Router);
  await router.navigateByUrl('/admin/points-mall/refund-cases');
  return router.url;
}

describe('admin information architecture and navigation', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [AdminLayout, AdminOverview, AdminReadiness, ProductList],
      providers: [
        provideRouter([]),
        { provide: AdminMemberService, useValue: { getUsers: () => of([]) } },
        { provide: AuthService, useValue: {} },
        { provide: SkinAnalysisService, useValue: {} },
        {
          provide: ProductService,
          useValue: {
            getAdminProducts: () =>
              of({
                data: [
                  {
                    id: 1,
                    family_id: '101',
                    sku_version: '1',
                    product_code: 'DEMO-SERUM-30',
                    name: '示例｜植萃保濕精華',
                    variant_label: '30 ml',
                    price: 1280,
                    member_price: 1080,
                    stock: 24,
                    isHot: true,
                    status: 'active',
                    category_id: 1,
                    category: '臉部保養',
                  },
                  {
                    id: 2,
                    family_id: '102',
                    sku_version: '1',
                    product_code: 'DEMO-CREAM-50',
                    name: '示例｜舒緩修護乳霜',
                    variant_label: '50 ml',
                    price: 1680,
                    member_price: 1480,
                    stock: 18,
                    isHot: false,
                    status: 'active',
                    category_id: 1,
                    category: '臉部保養',
                  },
                  {
                    id: 3,
                    family_id: null,
                    sku_version: '0',
                    product_code: 'DEMO-LEGACY',
                    name: '示例｜既有格式保養組',
                    price: 980,
                    stock: 3,
                    isHot: false,
                    status: 'inactive',
                    category_id: 1,
                    category: '臉部保養',
                  },
                ],
                total: 3,
                totalPages: 1,
              }),
          },
        },
        {
          provide: CategoryService,
          useValue: {
        adminList: () => of([{ id: 1, name: '臉部保養', group_id: 1, group_name: '保養系列' }]),
            groups: () => of([{ id: 1, name: '保養系列' }]),
          },
        },
      ],
    }),
  );
  it('keeps daily entries unique and groups advanced flows without declaring server availability', () => {
    const paths = ADMIN_GROUPS.flatMap((g) => g.items.map((i) => i.path));
    expect(new Set(paths).size).toBe(paths.length);
    // Payments/refunds/bookings and treatment slots are released daily work with their own entries.
    expect(paths).toContain('/admin/payments');
    expect(paths).toContain('/admin/refunds');
    expect(paths).toContain('/admin/service-schedule');
    expect(paths).not.toContain('/admin/commerce');
    expect(paths).not.toContain('/admin/product-taxonomy');
    // Product editing and points-mall work belong to their daily pages, not the readiness workspace.
    expect(adminContext('/admin/products/families/7').activePath).toBe('/admin/products');
    expect(adminContext('/admin/points-mall/orders').activePath).toBe('/admin/points-mall');
    expect(adminContext('/admin/products/variants/7').activePath).toBe('/admin/readiness');
    expect(adminContext('/admin/products/edit/7?mode=variants').activePath).toBe('/admin/products');
    expect(adminContext('/admin/orders/add').activePath).toBe('/admin/orders');
    expect(adminContext('/admin/points-mall/orders')).toEqual(expect.objectContaining({ group: '會員與點數', label: '兌換訂單', parent: { label: '點數商城', path: '/admin/points-mall' } }));
    expect(adminContext('/admin/products/families/7')).toEqual(expect.objectContaining({ label: '編輯商品', parent: { label: '商品與庫存', path: '/admin/products' } }));
    expect(adminContext('/admin/services/new').parent?.path).toBe('/admin/products');
    expect(adminContext('/admin/points-mall').parent).toBeUndefined();
  });

  describe('refund case feature-gated route', () => {
    it('redirects to readiness when the UI capability is disabled', async () => {
      expect(await refundCaseRouteUrl(false)).toBe('/admin/readiness');
    });

    it('matches the workbench route when the UI capability is enabled', async () => {
      expect(await refundCaseRouteUrl(true)).toBe('/admin/points-mall/refund-cases');
    });
  });
  it('lists every admin page once in the sidebar, in fewer sections that fold open', () => {
    // Every page of the overview is in exactly one sidebar section.
    const overview = ADMIN_GROUPS.slice(1).flatMap((g) => g.items.map((i) => i.path)).sort();
    expect(SIDEBAR_SECTIONS.flatMap((s) => s.paths).sort()).toEqual(overview);
    const f = TestBed.createComponent(AdminLayout);
    f.detectChanges();
    const links = Array.from(f.nativeElement.querySelectorAll('.admin-nav a')) as HTMLAnchorElement[];
    expect(links.map(a => a.getAttribute('href'))).toEqual([
      '/admin/orders', '/admin/payments', '/admin/refunds', '/admin/exchanges', '/admin/sales-report',
      '/admin/products', '/admin/reviews', '/admin/product-categories',
      '/admin/service-schedule', '/admin/service-followups',
      '/admin/chat',
      '/admin/members', '/admin/member-tiers', '/admin/stored-value', '/admin/points', '/admin/points-mall',
      '/admin/promotions', '/admin/coupons', '/admin/point-campaigns', '/admin/surveys',
      '/admin/home-banners', '/admin/storefront', '/admin/articles', '/admin/news',
      '/admin/shipping-methods', '/admin/payment-settings', '/admin/notifications', '/admin/security',
    ]);
    const titles = Array.from(f.nativeElement.querySelectorAll('.nav-section, .nav-single')).map((e) => (e as HTMLElement).textContent!.trim());
    expect(titles).toEqual(['訂單', '商品', '療程預約', '線上客服', '會員與點數', '行銷', '網站內容', '設定']);
  });
  it('the sidebar opens the section of the page shown and folds on a click', () => {
    const f = TestBed.createComponent(AdminLayout);
    const c = f.componentInstance;
    c.url.set('/admin/coupons');
    (c as unknown as { openCurrent(): void }).openCurrent();
    f.detectChanges();
    const section = (label: string) => Array.from(f.nativeElement.querySelectorAll('.nav-section')).find((b) => (b as HTMLElement).textContent!.includes(label)) as HTMLButtonElement;
    expect(section('行銷').getAttribute('aria-expanded')).toBe('true');
    expect(section('行銷').classList).toContain('current');
    expect(section('訂單').getAttribute('aria-expanded')).toBe('false');
    expect((section('訂單').nextElementSibling as HTMLElement).hidden).toBe(true);
    section('訂單').click(); f.detectChanges();
    expect(section('訂單').getAttribute('aria-expanded')).toBe('true');
    section('行銷').click(); f.detectChanges();
    expect(section('行銷').getAttribute('aria-expanded')).toBe('false');
    expect(c.context().group).toBe('行銷');
  });
  it('the sidebar shows waiting work beside its pages, and on a section while it is folded', () => {
    const f = TestBed.createComponent(AdminLayout);
    const c = f.componentInstance;
    c.url.set('/admin/coupons');
    (c as unknown as { openCurrent(): void }).openCurrent();
    const todos = TestBed.inject(AdminTodos);
    todos.all.set([
      { key: 'payments', label: '', path: '/admin/payments', count: 2, hint: '' },
      { key: 'refunds', label: '', path: '/admin/refunds', count: 1, hint: '' },
      { key: 'shipping', label: '', path: '/admin/orders', count: 0, hint: '' },
      { key: 'reviews', label: '', path: '/admin/reviews', count: '—', hint: '' },
      { key: 'bookings', label: '', path: '/admin/service-schedule', count: 4, hint: '' },
    ]);
    f.detectChanges();
    const title = (label: string) => Array.from(f.nativeElement.querySelectorAll('.nav-section, .nav-single')).find((b) => (b as HTMLElement).textContent!.includes(label)) as HTMLElement;
    expect(title('訂單').querySelector('.nav-count')?.textContent).toBe('3'); // folded: 2 + 1
    expect(title('商品').querySelector('.nav-count')).toBeNull(); // '—' is not a number
    expect(title('療程預約').querySelector('.nav-count')?.textContent).toBe('4');
    (title('訂單') as HTMLButtonElement).click(); f.detectChanges();
    expect(title('訂單').querySelector('.nav-count')).toBeNull(); // open: the pages carry the numbers
    const link = f.nativeElement.querySelector('a[href="/admin/payments"]') as HTMLElement;
    expect(link.querySelector('.nav-count')?.textContent).toBe('2');
    expect(f.nativeElement.querySelector('a[href="/admin/orders"] .nav-count')).toBeNull(); // nothing waiting
  });
  it('keeps the sidebar home link and title', () => {
    const f = TestBed.createComponent(AdminLayout);
    f.detectChanges();
    expect(f.nativeElement.querySelector('.admin-home-link').getAttribute('href')).toBe('/admin/overview');
    expect(f.nativeElement.querySelector('.admin-sidebar h2').textContent).toContain('後台管理');
    expect(f.nativeElement.querySelector('.nav-search')).toBeNull();
  });
  it('retains the contextual breadcrumb for nested pages', () => {
    const f = TestBed.createComponent(AdminLayout);
    f.componentInstance.url.set('/admin/products/families/7');
    f.detectChanges();
    expect(f.nativeElement.querySelector('.admin-breadcrumb').textContent).toContain('商品與庫存');
  });
  it('supports keyboard close, focus return, focus trap and an inert mobile background', async () => {
    const f = TestBed.createComponent(AdminLayout);
    f.detectChanges();
    f.componentInstance.openMenu();
    f.detectChanges();
    await f.whenStable();
    expect(f.nativeElement.querySelector('main').hasAttribute('inert')).toBe(true);
    const side = f.nativeElement.querySelector('.admin-sidebar');
    expect(side.getAttribute('aria-modal')).toBe('true');
    const first = side.querySelector('button'),
      // The last control that can take focus (links of a folded section are hidden).
      last = (Array.from(side.querySelectorAll('a,button,input')) as HTMLElement[]).filter((e) => !e.closest('[hidden]')).at(-1) as HTMLElement;
    last.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    last.dispatchEvent(tab);
    expect(document.activeElement).toBe(first);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.mobileNavOpen()).toBe(false);
    expect(document.activeElement).toBe(f.nativeElement.querySelector('.nav-toggle'));
    expect(f.nativeElement.querySelector('main').hasAttribute('inert')).toBe(false);
    expect(document.body.style.overflow).not.toBe('hidden');
  });
  it('uses task links instead of fabricated financial metrics; the retired readiness workspace is not listed', () => {
    const f = TestBed.createComponent(AdminOverview);
    f.detectChanges();
    // Every admin entry except the overview itself has one card.
    const entries = ADMIN_GROUPS.slice(1).reduce((n, g) => n + g.items.length, 0);
    expect(f.nativeElement.querySelectorAll('.operation-card').length).toBe(entries);
    expect(f.nativeElement.querySelector('a[href="/admin/readiness"]')).toBeNull();
    expect(f.nativeElement.textContent).not.toMatch(/今日營收|待出貨\s*\d|全部正常/);
  });
  it('keeps unapproved shipping and legacy creation out of release operations', () => {
    TestBed.overrideProvider(COMMERCE_RELEASE_UI, { useValue: true });
    const f = TestBed.createComponent(AdminReadiness);
    f.detectChanges();
    expect(f.nativeElement.querySelector('a[href="/admin/points-mall/orders"]')).toBeNull();
    expect(f.nativeElement.querySelector('a[href="/admin/products/add"]')).toBeNull();
    expect(f.nativeElement.textContent).toContain('尚未開放');
  });
  it('links to the separately approved review page without advertising transaction submission', () => {
    TestBed.overrideProvider(POINTS_MALL_SHIPPING_UI, { useValue: true });
    const f = TestBed.createComponent(AdminReadiness);
    f.detectChanges();
    expect(f.nativeElement.querySelector('a[href="/admin/points-mall/orders"]')).toBeTruthy();
    expect(f.nativeElement.textContent).toContain('不會直接提交交易');
  });
  it('exposes refund attribution only when its explicit UI capability is enabled', () => {
    TestBed.overrideProvider(POINTS_MALL_REFUND_CASES_UI, { useValue: true });
    const shell = TestBed.createComponent(AdminLayout);
    shell.detectChanges();
    expect(shell.nativeElement.querySelector('a[href="/admin/points-mall/refund-cases"]')).toBeTruthy();
    const readiness = TestBed.createComponent(AdminReadiness);
    readiness.detectChanges();
    expect(readiness.nativeElement.querySelector('a[href="/admin/points-mall/refund-cases"]')).toBeTruthy();
  });
  it('can export real component markup for optional offline visual QA', async () => {
    const runtime = (globalThis as any).process;
    if (runtime?.env.ADMIN_UI_EXPORT !== '1') return;
    const moduleName = 'node:' + 'fs',
      fs = await import(moduleName),
      pathName = 'node:' + 'path',
      path = await import(pathName);
    const output = path.join(runtime.cwd(), '.tmp', 'admin-ui-qa');
    fs.mkdirSync(output, { recursive: true });
    const shell = TestBed.createComponent(AdminLayout),
      overview = TestBed.createComponent(AdminOverview);
    shell.componentInstance.url.set('/admin/overview');
    shell.detectChanges();
    overview.detectChanges();
    shell.nativeElement.querySelector('router-outlet').after(overview.nativeElement);
    function exportMarkup(name: string) {
      const shared = [
        'src/styles.css',
        'src/app/admin/admin-theme.css',
        'src/app/admin/admin-workspace.css',
        'src/app/admin/admin-refinements.css',
      ]
        .map((file) =>
          fs.readFileSync(path.join(runtime.cwd(), file), 'utf8').replace(/^@import.*$/gm, ''),
        )
        .join('\n');
      const scoped = Array.from(document.head.querySelectorAll('style'))
        .map((s) => s.textContent)
        .join('\n');
      fs.writeFileSync(
        path.join(output, name + '.html'),
        '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>後台靜態版型驗證</title><style>' +
          shared +
          '\n' +
          scoped +
          '</style></head><body><app-admin-layout style="display:block">' +
          shell.nativeElement.outerHTML +
          '</app-admin-layout></body></html>',
      );
    }
    exportMarkup('overview');
    overview.nativeElement.remove();
    overview.destroy();
    const readiness = TestBed.createComponent(AdminReadiness);
    readiness.detectChanges();
    shell.componentInstance.url.set('/admin/readiness');
    shell.detectChanges();
    shell.nativeElement.querySelector('router-outlet').after(readiness.nativeElement);
    exportMarkup('readiness');
    readiness.nativeElement.remove();
    readiness.destroy();
    const products = TestBed.createComponent(ProductList);
    products.detectChanges();
    shell.componentInstance.url.set('/admin/products');
    shell.detectChanges();
    shell.nativeElement.querySelector('router-outlet').after(products.nativeElement);
    exportMarkup('products');
    products.nativeElement.remove();
    products.destroy();
    const members = TestBed.createComponent(AdminMemberComponent);
    members.detectChanges();
    shell.componentInstance.url.set('/admin/members');
    shell.detectChanges();
    shell.nativeElement.querySelector('router-outlet').after(members.nativeElement);
    const member = { id: 7001, name: '示例會員', role: 'member', email: 'synthetic-member@example.invalid', phone: '示例電話', birthday: '1990-01-01', status: 'active' };
    members.componentInstance.users.set([member]);
    members.componentInstance.selectedUser.set(member);
    members.detectChanges();
    const detail = members.nativeElement.querySelector('.member-detail-dialog');
    detail.setAttribute('data-qa-open', 'true');
    exportMarkup('member-detail');
    detail.removeAttribute('data-qa-open');
    members.componentInstance.selectedUser.set(null);
    members.componentInstance.actionPending.set({ user: member, kind: 'delete' });
    members.detectChanges();
    members.nativeElement.querySelector('.member-action-dialog').setAttribute('data-qa-open', 'true');
    exportMarkup('member-action');
  });
});
