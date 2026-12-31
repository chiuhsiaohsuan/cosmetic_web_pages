import { Routes } from '@angular/router';
import { inject } from '@angular/core';
import { COMMERCE_RELEASE_UI } from './commerce/commerce-features';
import { POINTS_MALL_SHIPPING_UI } from './services/points-mall-shipping';
import { POINTS_MALL_REFUND_CASES_UI } from './services/points-mall-refund-cases';
import { productChangesGuard } from './admin/products/product-changes-guard';
import { adminGuard } from './admin/guard';
import { memberGuard, memberChangesGuard } from './member/member-guard';
import { checkoutMatch } from './services/points-mall-checkout';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./main-layout/main-layout').then((m) => m.MainLayout),
    children: [
      { path: '', loadComponent: () => import('./home/home').then((m) => m.Home) },
      // Points mall (checkout-v2): anyone may browse; redeeming still requires a member.
      { path: 'points-mall', canMatch: [checkoutMatch], loadComponent: () => import('./points-mall/mall-public').then((m) => m.MallCatalog) },
      { path: 'points-mall/item/:skuId', canMatch: [checkoutMatch], loadComponent: () => import('./points-mall/mall-public').then((m) => m.MallItem) },
      { path: 'about', loadComponent: () => import('./about/about').then((m) => m.About) },
      { path: 'about/team', loadComponent: () => import('./about/team/team').then((m) => m.Team) },
      { path: 'about/vision', loadComponent: () => import('./about/vision/vision').then((m) => m.Vision) },
      { path: 'about/location', loadComponent: () => import('./about/location/location').then((m) => m.LocationComponent) },
      { path: 'news', loadComponent: () => import('./news/news').then((m) => m.News) },
      { path: 'products', data:{businessCatalog:true}, loadComponent: () => import('./catalog/catalog-entry').then(m=>m.CatalogEntry) },
      { path: 'products/beauty', data:{businessCatalog:true,division:'beauty'}, loadComponent: () => import('./catalog/catalog-entry').then(m=>m.CatalogEntry) },
      { path: 'products/food', data:{businessCatalog:true,division:'food'}, loadComponent: () => import('./catalog/catalog-entry').then(m=>m.CatalogEntry) },
      { path: 'products/agriculture', data:{businessCatalog:true,division:'agriculture'}, loadComponent: () => import('./catalog/catalog-entry').then(m=>m.CatalogEntry) },
      { path: 'products/family/:familyId', loadComponent: () => import('./catalog/catalog-entry').then(m=>m.CatalogDetailEntry) },
      { path: 'product/category/:slug', loadComponent: () => import('./product/product').then((m) => m.Product) },
      { path: 'product/group/:groupSlug', loadComponent: () => import('./product/product').then((m) => m.Product) },
      { path: 'product', loadComponent: () => import('./catalog/catalog-entry').then((m) => m.CatalogEntry) },
      { path: 'product/:id', loadComponent: () => import('./catalog/catalog-entry').then((m) => m.CatalogDetailEntry) },
      { path: 'login', loadComponent: () => import('./login/login').then((m) => m.Login) },
      { path: 'forgot-password', loadComponent: () => import('./login/forgot-password').then((m) => m.ForgotPassword) },
      { path: 'register', loadComponent: () => import('./register/register').then((m) => m.Register) },
      { path: 'services', loadComponent: () => import('./commerce/commerce-page').then(m => m.CommercePage) },
      { path: 'services/:serviceId', loadComponent: () => import('./commerce/commerce-page').then(m => m.CommercePage) },
      { path: 'liff/booking', data:{liff:true}, loadComponent: () => import('./commerce/member-booking-page').then(m=>m.MemberBookingPage) },
      // LINE member entrance (LIFF): one-tap sign-in for members who bound LINE.
      { path: 'liff/member', loadComponent: () => import('./liff/liff-member').then(m=>m.LiffMember) },
      // 填寫問卷 (088): a member's own invitation link (no sign-in needed) and a survey's 公開連結.
      { path: 'survey/i/:token', loadComponent: () => import('./surveys/survey-fill').then((m) => m.SurveyFill) },
      { path: 'survey/:code', loadComponent: () => import('./surveys/survey-fill').then((m) => m.SurveyFill) },
      { path: 'blog', loadComponent: () => import('./blog/blog').then((m) => m.Blog) },
      { path: 'blog/:id', loadComponent: () => import('./article-detail/article-detail').then((m) => m.ArticleDetail) },
      // 訪客結帳: the link in a guest order e-mail signs the browser in as that guest buyer and opens the orders page.
      { path: 'guest-order', loadComponent: () => import('./catalog/guest-order-access').then((m) => m.GuestOrderAccess) },
      { path: 'cart', loadComponent: () => import('./catalog/sku-cart-page').then((m) => m.SkuCartEntry) },
      { path: 'offers', loadComponent: () => import('./catalog/offers-page').then((m) => m.OffersPage) },
      { path: 'offers/:id', loadComponent: () => import('./catalog/mix-match-page').then((m) => m.MixMatchPage) },
      // 活動專區: 搭配優惠, 滿額優惠 and 點數贈點 running now (named after the 選購指南 section of 搭配優惠).
      { path: 'events', loadComponent: () => import('./catalog/events-page').then((m) => m.EventsPage) },
      { path: '', loadComponent: () => import('./member/member-layout').then(m => m.MemberLayout), children: [
        { path: 'member/profile', canActivate: [memberGuard], canDeactivate: [memberChangesGuard], loadComponent: () => import('./member/member').then((m) => m.Member) },
        { path: 'member/commerce', pathMatch: 'full', redirectTo: '/orders' },
        { path: 'member/booking', data:{treatments:true}, canActivate: [memberGuard], loadComponent: () => import('./commerce/member-booking-page').then(m=>m.MemberBookingPage) },
        { path: 'member/skin-records', canActivate: [memberGuard], loadComponent: () => import('./member/skin-records').then((m) => m.SkinRecords) },
        { path: 'member/notifications', canActivate: [memberGuard], loadComponent: () => import('./member/notifications').then(m=>m.NotificationsPage) },
        { path: 'member/points', canActivate: [memberGuard], loadComponent: () => import('./member/points').then((m) => m.PointsPage) },
        { path: 'member/tier', canActivate: [memberGuard], loadComponent: () => import('./member/tier-page').then((m) => m.MemberTierPage) },
        { path: 'member/coupons', canActivate: [memberGuard], loadComponent: () => import('./member/coupons').then((m) => m.MemberCoupons) },
        { path: 'member/stored-value', canActivate: [memberGuard], loadComponent: () => import('./member/stored-value-page').then((m) => m.MemberStoredValue) },
        { path: 'member/referral', canActivate: [memberGuard], loadComponent: () => import('./member/referral-page').then((m) => m.ReferralPage) },
        // 問卷 (088): the surveys the member was invited to.
        { path: 'member/surveys', canActivate: [memberGuard], loadComponent: () => import('./member/surveys-page').then((m) => m.MemberSurveys) },
        { path: 'member/favorites', canActivate: [memberGuard], loadComponent: () => import('./member/favorites-page').then((m) => m.FavoritesPage) },
        { path: 'points-mall/:productId/confirm', canMatch:[checkoutMatch], canActivate:[memberGuard], data:{checkoutMode:'catalog'}, loadComponent:()=>import('./points-mall/checkout-page').then(m=>m.PointsCheckoutPage) },
        { path: 'member/points/mall/orders/:orderId', canMatch:[checkoutMatch], canActivate:[memberGuard], loadComponent:()=>import('./points-mall/checkout-page').then(m=>m.PointsCheckoutPage) },
        { path: 'member/points/redemptions', canMatch:[checkoutMatch], canActivate:[memberGuard], loadComponent:()=>import('./points-mall/checkout-page').then(m=>m.PointsCheckoutPage) },
        { path: 'points-mall/:productId/confirm', canMatch: [() => inject(POINTS_MALL_SHIPPING_UI)], canActivate: [memberGuard], loadComponent: () => import('./points-mall/shipping-checkout').then(m => m.PointsShippingCheckout) },
        { path: 'points-mall/:productId/confirm', canActivate: [memberGuard], loadComponent: () => import('./points-mall/redemption').then(m => m.RedemptionCheckout) },
        { path: 'member/points/mall/orders/:orderId', canMatch: [() => inject(POINTS_MALL_SHIPPING_UI)], canActivate: [memberGuard], loadComponent: () => import('./points-mall/shipping-order').then(m => m.PointsShippingOrder) },
        { path: 'member/points/redemptions', canActivate: [memberGuard], loadComponent: () => import('./points-mall/redemption').then(m => m.RedemptionHistoryPage) },
        { path: 'member/points/redemptions/result', canActivate: [memberGuard], loadComponent: () => import('./points-mall/redemption').then(m => m.RedemptionResultPage) },
        { path: 'orders', canMatch: [() => inject(COMMERCE_RELEASE_UI)], canActivate: [memberGuard], data: { allowGuest: true }, loadComponent: () => import('./commerce/commerce-page').then(m => m.CommercePage) },
        { path: 'orders', canActivate: [memberGuard], loadComponent: () => import('./orders/orders').then((m) => m.Orders) },
      ] },
      { path: 'member', pathMatch: 'full', redirectTo: 'member/profile' },
      { path: 'points-mall', loadComponent: () => import('./points-mall/points-mall').then((m) => m.PointsMall) },
      { path: 'points-mall/:productId', loadComponent: () => import('./points-mall/points-mall').then((m) => m.PointsMallDetail) },
      { path: 'checkout', canActivate: [memberGuard], data: { allowGuest: true }, loadComponent: () => import('./catalog/sku-cart-page').then((m) => m.SkuCheckoutEntry) },
      { path: 'payment/:orderId', canMatch: [() => inject(COMMERCE_RELEASE_UI)], canActivate: [memberGuard], data: { allowGuest: true }, loadComponent: () => import('./commerce/commerce-page').then(m => m.CommercePage) },
      { path: 'payment/:orderId', loadComponent: () => import('./payment/payment').then((m) => m.Payment) },
      { path: 'reset-password', loadComponent: () => import('./reset-password/reset-password').then((m) => m.ResetPasswordComponent) },
      { path: 'analysis', loadComponent: () => import('./analysis/analysis').then((m) => m.Analysis) },
      { path: 'review-policy', loadComponent: () => import('./review-policy/review-policy').then((m) => m.ReviewPolicy) },
      { path: 'privacy-policy', loadComponent: () => import('./privacy-policy/privacy-policy').then((m) => m.PrivacyPolicy) },
      { path: 'member-terms', loadComponent: () => import('./member-terms/member-terms').then((m) => m.MemberTerms) },
    ]
  },
  // 出貨單 / 揀貨單: printed without the admin frame.
  { path: 'admin-print/packing', canActivate: [adminGuard], loadComponent: () => import('./admin/orders/packing-slips').then((m) => m.PackingSlips) },
  {
    path: 'admin',
    loadComponent: () => import('./admin/admin-layout/admin-layout').then((m) => m.AdminLayout),
    canActivate: [adminGuard],
    children: [
      { path: '', redirectTo: 'overview', pathMatch: 'full' },
      { path: 'overview', loadComponent: () => import('./admin/admin-overview').then(m => m.AdminOverview) },
      { path: 'readiness', pathMatch: 'full', redirectTo: 'overview' },
      { path: 'products/stock-alerts', loadComponent: () => import('./admin/products/stock-alerts').then((m) => m.StockAlertsPage) },
      { path: 'products/stock-movements', loadComponent: () => import('./admin/products/stock-movements').then((m) => m.StockMovementsPage) },
      { path: 'products/add', canDeactivate: [productChangesGuard], loadComponent: () => import('./admin/products/product-add/product-add').then((m) => m.ProductAdd) },
      { path: 'products/families/add', loadComponent: () => import('./admin/products/sku-family-editor').then((m) => m.SkuFamilyEditor) },
      { path: 'products/families/:id', loadComponent: () => import('./admin/products/sku-family-editor').then((m) => m.SkuFamilyEditor) },
      { path: 'product-taxonomy', redirectTo: 'product-categories', pathMatch: 'full' },
      { path: 'products/variants/:id', loadComponent: () => import('./admin/products/sku-demo-editor').then(m=>m.SkuDemoEditor) },
      { path: 'products/edit/:id', canDeactivate: [productChangesGuard], loadComponent: () => import('./admin/products/product-edit/product-edit').then((m) => m.ProductEdit) },
      // Release: one row per product (family); development keeps the legacy per-SKU list.
      { path: 'products', canMatch: [() => inject(COMMERCE_RELEASE_UI)], loadComponent: () => import('./admin/products/sku-product-list').then((m) => m.SkuProductList) },
      { path: 'products', loadComponent: () => import('./admin/products/product-list/product-list').then((m) => m.ProductList) },
      // One category page for divisions, parent categories and categories (the product editor reads the same data).
      { path: 'product-categories', loadComponent: () => import('./admin/products/sku-taxonomy-admin').then((m) => m.SkuTaxonomyAdmin) },
      { path: 'shipping-methods', loadComponent: () => import('./admin/shipping-methods/shipping-methods').then((m) => m.ShippingMethods) },
      { path: 'payment-settings', loadComponent: () => import('./admin/payment-settings/payment-settings').then((m) => m.PaymentSettings) },
      { path: 'promotions', loadComponent: () => import('./admin/promotions/promotions').then((m) => m.Promotions) },
      { path: 'reviews', loadComponent: () => import('./admin/reviews/admin-reviews').then((m) => m.AdminReviews) },
      { path: 'exchanges', loadComponent: () => import('./admin/exchanges/admin-exchanges').then((m) => m.AdminExchanges) },
      { path: 'chat', loadComponent: () => import('./admin/chat/admin-chat').then((m) => m.AdminChat) },
      { path: 'security', loadComponent: () => import('./admin/security/admin-security').then((m) => m.AdminSecurity) },
      { path: 'sales-report', loadComponent: () => import('./admin/reports/sales-report').then((m) => m.SalesReport) },
      { path: 'coupons', loadComponent: () => import('./admin/coupons/admin-coupons').then((m) => m.AdminCoupons) },
      { path: 'point-campaigns', loadComponent: () => import('./admin/point-campaigns/admin-point-campaigns').then((m) => m.AdminPointCampaigns) },
      { path: 'storefront', loadComponent: () => import('./admin/storefront/storefront-admin').then((m) => m.StorefrontAdmin) },
      { path: 'orders/add', loadComponent: () => import('./admin/orders/admin-order-add/admin-order-add').then((m) => m.AdminOrderAdd) },
      { path: 'orders', loadComponent: () => import('./admin/orders/admin-orders').then((m) => m.AdminOrders) },
      // Payments, refunds, treatments and notifications each have their own page (was one combined commerce page).
      { path: 'commerce', redirectTo: 'payments', pathMatch: 'full' },
      { path: 'payments', loadComponent: () => import('./admin/commerce/admin-payments').then(m => m.AdminPayments) },
      { path: 'refunds', loadComponent: () => import('./admin/commerce/admin-refunds').then(m => m.AdminRefunds) },
      // Treatments are listed under 商品管理 (tab 療程); this page only adds a new one.
      { path: 'services', redirectTo: '/admin/products?tab=service', pathMatch: 'full' },
      { path: 'services/new', loadComponent: () => import('./admin/commerce/admin-services').then(m => m.AdminServices) },
      { path: 'notifications', loadComponent: () => import('./admin/commerce/admin-notifications').then(m => m.AdminNotifications) },
      { path: 'points', canMatch: [() => inject(COMMERCE_RELEASE_UI)], loadComponent: () => import('./admin/points/points-release').then(m => m.AdminPointsRelease) },
      { path: 'points', loadComponent: () => import('./admin/points/points').then(m => m.AdminPoints) },
      { path:'points-mall/orders',canMatch:[checkoutMatch],data:{checkoutAdmin:true},loadComponent:()=>import('./points-mall/checkout-page').then(m=>m.PointsCheckoutPage) },
      { path: 'points-mall/orders', canMatch: [() => inject(POINTS_MALL_SHIPPING_UI)], loadComponent: () => import('./admin/points-mall/shipping-orders').then(m => m.PointsMallShippingOrders) },
      { path: 'points-mall/refund-cases', canMatch: [() => inject(POINTS_MALL_REFUND_CASES_UI)], loadComponent: () => import('./admin/points-mall/refund-cases').then(m => m.PointsMallRefundCases) },
      { path: 'points-mall/refund-cases', redirectTo: 'readiness' },
      // Release: checkout-v2 mall products (family + points-only SKU + offer); development keeps the legacy page.
      { path: 'points-mall', canMatch: [() => inject(COMMERCE_RELEASE_UI)], loadComponent: () => import('./admin/points-mall/mall-products').then(m => m.AdminMallProducts) },
      { path: 'points-mall', loadComponent: () => import('./admin/points-mall/points-mall').then(m => m.AdminPointsMall) },
      { path: 'member-tiers', loadComponent: () => import('./admin/member/member-tiers-admin').then((m) => m.MemberTiersAdmin) },
      { path: 'stored-value', loadComponent: () => import('./admin/stored-value/admin-stored-value').then((m) => m.AdminStoredValue) },
      { path: 'members', loadComponent: () => import('./admin/member/member').then((m) => m.AdminMemberComponent) },
      { path: 'articles', loadComponent: () => import('./admin/articles/articles').then((m) => m.AdminArticlesComponent) },
      { path: 'articles/add', loadComponent: () => import('./admin/articles/admin-article-add/admin-article-add').then((m) => m.AdminArticleAddComponent) },
      { path: 'articles/edit/:id', loadComponent: () => import('./admin/articles/admin-article-edit/admin-article-edit').then((m) => m.AdminArticleEditComponent) },
      { path: 'service-followups', loadComponent: () => import('./admin/service-followups/service-followups-admin').then((m) => m.ServiceFollowupsAdmin) },
      { path: 'surveys', loadComponent: () => import('./admin/surveys/admin-surveys').then((m) => m.AdminSurveys) },
      { path: 'surveys/:id', loadComponent: () => import('./admin/surveys/admin-survey-editor').then((m) => m.AdminSurveyEditor) },
      { path: 'service-schedule', loadComponent: () => import('./commerce/service-schedule-page').then(m => m.ServiceSchedulePage) },
      { path: 'news', loadComponent: () => import('./admin/news/admin-news').then((m) => m.AdminNews) },
      { path: 'home-banners', loadComponent: () => import('./admin/home-banners/home-banners').then((m) => m.AdminHomeBanners) },
      // Unknown or retired admin pages open the overview instead of failing.
      { path: '**', redirectTo: 'overview' }
    ]
  },
  // Unknown storefront addresses open the home page.
  { path: '**', redirectTo: '' }
];
