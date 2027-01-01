require("dotenv").config({ path: process.env.COSMETIC_ENV_FILE || '.env' });

const express = require("express");
const cors = require("cors");
const app = express();
// The visitor's real IP from the local Nginx (X-Real-IP; rate limits, audit): see middleware/client-ip.js.
app.use(require('./middleware/client-ip').clientIpMiddleware);
const verifyToken = require("./middleware/verifyToken");
const verifyAdmin = require("./middleware/verifyAdmin");
const db = require("./db");
const cookieParser = require('cookie-parser');
const productDetailImage = require('./routes/productDetailImage');
const adminProductsRouter = require('./routes/adminProducts');
const adminRouter = require('./routes/admin');
const orderRouter = require('./routes/order');
const paymentRouter = require('./routes/payment');
const userRouter = require('./routes/user');
const adminOrdersRouter = require('./routes/adminOrders');
const adminArticleRouter = require('./routes/adminArticle');
const adminNewsRouter = require('./routes/adminNews');
const transporter = require('./middleware/mailer');
const forgotPassRouter = require('./routes/forgotPass');
const skinAnalysisRouter = require('./routes/skinAnalysis');
const skuTestExecutionApproved = process.env.NODE_ENV === 'test' && process.env.SKU_TEST_EXECUTION_APPROVED === 'true';
const skuTestActivationApproved = process.env.NODE_ENV === 'test' && process.env.SKU_TEST_ACTIVATION_APPROVED === 'true';
const skuTestStockApproved = process.env.NODE_ENV === 'test' && process.env.SKU_TEST_STOCK_APPROVED === 'true';
const skuAdminEnv = { ...process.env, SKU_PRODUCT_ACTIVATION_ENABLED: skuTestActivationApproved ? 'true' : 'false' };
const localE2E = process.env.NODE_ENV === 'test';
const loopbackDb = ['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST);
if (localE2E && (!loopbackDb || !/^cosmetic_e2e_[a-z0-9_]+$/.test(process.env.DB_NAME || '')))
    throw Error('NODE_ENV=test requires a loopback DB and cosmetic_e2e_* database');
const testFlag = (name) => localE2E && process.env[name] === 'true';
const skuCatalogReadApproved = testFlag('SKU_TEST_CATALOG_READ_APPROVED');
const skuCartApproved = testFlag('SKU_TEST_CART_APPROVED');
const skuTestQuantityPreviewLimit = skuCartApproved ? 10 : 0;
const skuOrderApproved = testFlag('SKU_TEST_ORDER_APPROVED');
const skuLookupApproved = testFlag('SKU_TEST_LOOKUP_APPROVED');
const skuPolicyApproved = testFlag('SKU_TEST_SHIPPING_POLICY_APPROVED');
const skuQuoteKey = skuPolicyApproved ? Buffer.from(process.env.SKU_TEST_QUOTE_KEY_B64 || '', 'base64') : null;
if ((skuCartApproved || skuOrderApproved) && (!skuPolicyApproved || skuQuoteKey.length !== 32))
    throw Error('Local SKU cart/order requires an approved test shipping policy and 32-byte quote key');
const skuTestPolicy = skuPolicyApproved ? {
    version: 'cosmetic-local-e2e-v1',
    ttlSeconds: 300,
    maxQuantity: 10,
    shippingRegions: [process.env.SKU_TEST_SHIPPING_REGION || 'TEST_ONLY'],
    shippingMode: 'fixed',
    shippingFee: '0.00',
    // The local storefront submits this method to the isolated SKU cash-order API.
    // This is test policy only; no bank/payment provider is called by this flow.
    paymentMethods: ['bank_transfer', 'cash_on_delivery'],
} : null;
const skuCartEnv = { ...process.env, SKU_CART_ENABLED: skuCartApproved ? 'true' : 'false' };
const skuOrderEnv = { ...process.env, SKU_CASH_CHECKOUT_ENABLED: skuOrderApproved ? 'true' : 'false' };
const skuProduction = require('./services/sku-production-config').productionConfig(process.env);
const adminSkinRouter = require('./routes/adminSkin');



app.use(cors({
    // Development origins are excluded when NODE_ENV=production.
    origin:require('./services/cors-origins').allowedOrigins(process.env),
    credentials: true,
    methods:['GET','POST','PATCH','PUT','DELETE','OPTIONS'],
    allowedHeaders:[
        'Content-Type',
        'Authorization', 'X-CSRF-Token', 'Idempotency-Key',
        // LIFF booking client (liff-booking-client.ts) sends these cross-origin to the API host.
        'X-Booking-Client', 'X-Line-Id-Token',
        // 線上客服 (076): a guest's chat thread.
        'X-Chat-Token'
    ],
    exposedHeaders:['X-Account-Disabled']
}));
// Only this provider-authenticated endpoint precedes JSON parsing and browser CSRF.
app.post('/api/line/webhook', express.raw({type:'application/json',limit:'256kb'}), require('./routes/line').webhook);
// 綠界物流: ECPay's store map reply (shopper's browser) and status notices; each checks what it receives.
app.use('/api/logistics/ecpay', require('./routes/ecpay-logistics').createEcpayLogisticsRouter({pool:db.promise()}));
// 綠界金流: ECPay's payment notices and the buyer's return; each checks the CheckMacValue of what it receives.
// 系統狀態 (worker + LINE quota + refused payment notices) for the admin overview; e-mails COMMERCE_ALERT_EMAIL when something needs attention.
const commerceHealth=require('./services/commerce-health').createHealth({env:process.env,mailer:transporter});
app.use('/api/payments/ecpay', require('./routes/ecpay-payments').createEcpayPaymentProviderRouter({pool:db.promise(),health:commerceHealth}));
// 前台錯誤回報: page errors to the server log (own origin only, rate limited); before JSON parsing and CSRF (sendBeacon).
app.use('/api/client-errors', require('./routes/client-errors').createClientErrorsRouter());
// 流量分析 (GA4): the measurement ID from GA4_MEASUREMENT_ID; unset (the default) keeps analytics and its cookie banner off.
app.get('/api/analytics/config', (_req, res) => {
    const id = String(process.env.GA4_MEASUREMENT_ID || '').trim();
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ measurementId: /^G-[A-Z0-9]{4,15}$/.test(id) ? id : null });
});
app.use(express.json({ verify: require('./services/payment-money').verifyPaymentMoney }));
app.use((req,res,next)=>req.commerceMoneyLexicalValid===false?res.status(400).json({code:'INTEGER_AMOUNT_REQUIRED',message:'售價與付款金額必須為整數元'}):next());
app.use(cookieParser());
app.use('/api', require('./middleware/csrf'));
app.use('/api', require('./middleware/order-numbers').orderNumbers({ pool: db.promise() })); // 訂單編號 next to order ids (schema 071)
app.use(require('./middleware/commerce-legacy-boundary')());
// Production configuration is separate from local test approvals; expiry fails closed.
app.use('/api/v2', (req,res,next) => {
    if (skuProduction && Object.values(skuProduction.on).some(Boolean) && !skuProduction.valid())
        return res.status(503).json({code:'SKU_APPROVAL_EXPIRED',message:'功能批准已到期，請聯絡管理員'});
    next();
});
const adminSkuEnv = skuProduction?.adminEnv || skuAdminEnv;
const adminSkuApproved = skuProduction ? (skuProduction.on.adminWrite || skuProduction.on.stock) : skuTestExecutionApproved;
const commercePolicy=require('./services/commerce-policy');
const effectiveShippingPolicy=commercePolicy.configureShipping(skuProduction?.policy || skuTestPolicy);
app.use('/api/commerce',require('./routes/commerce').createCommerceRouter({pool:db.promise(),verifyToken,verifyAdmin,env:process.env,quoteKey:skuProduction?.quoteKey||skuQuoteKey,shippingPolicy:effectiveShippingPolicy,health:commerceHealth,mailer:transporter}));
app.use('/api/v2/admin/catalog',require('./routes/sku-catalog').createSkuAdminRouter({pool:db.promise(),verifyToken,verifyAdmin,env:adminSkuEnv,executionApproved:adminSkuApproved,canAdjustStock:user=>(skuProduction ? skuProduction.on.stock : skuTestStockApproved)&&user?.role==='admin'}));
app.use('/api/v2/admin/catalog/taxonomy',require('./routes/sku-taxonomy').createSkuTaxonomyRouter({pool:db.promise(),verifyToken,verifyAdmin,env:adminSkuEnv,executionApproved:skuProduction ? skuProduction.on.adminWrite : skuTestExecutionApproved}));
app.use('/api/v2',require('./routes/sku-public').createPublicCatalogRouter({pool:db.promise(),env:skuProduction?.publicEnv || skuAdminEnv,readApproved:skuProduction ? skuProduction.on.publicRead : skuCatalogReadApproved,quantityPreviewLimit:skuProduction ? (skuProduction.on.cart ? skuProduction.policy.maxQuantity : 0) : skuTestQuantityPreviewLimit}));
app.use('/api/v2',require('./routes/sku-cart').createSkuCartRouter({pool:db.promise(),verifyToken,env:skuProduction?.cartEnv || skuCartEnv,cartApproved:skuProduction ? skuProduction.on.cart : skuCartApproved,quoteApproved:skuProduction ? skuProduction.on.quote : skuCartApproved,policy:effectiveShippingPolicy,quoteKey:skuProduction?.quoteKey || skuQuoteKey}));
app.use('/api/v2',require('./routes/sku-orders').createSkuOrderRouter({pool:db.promise(),verifyToken,env:skuProduction?.orderEnv || skuOrderEnv,executionApproved:skuProduction ? skuProduction.on.orderLookup : skuOrderApproved,lookupApproved:skuProduction ? skuProduction.on.orderLookup : skuLookupApproved,cancelApproved:skuProduction ? skuProduction.on.orderCancel : null,policy:effectiveShippingPolicy,quoteKey:skuProduction?.quoteKey || skuQuoteKey,notificationEnv:commercePolicy.enabled()?process.env:{IN_APP_NOTIFICATIONS_ENABLED:'false',LINE_OFFICIAL_ENABLED:'false'}}));
app.use('/api/v2',require('./routes/sku-points').createSkuPointsRouter({pool:db.promise(),verifyToken,verifyAdmin}));
app.use('/api/v2/restock',require('./routes/restock').createRestockRouter({pool:db.promise(),verifyToken})); // 到貨通知 (schema 072)
app.use('/api/admin/security',require('./routes/admin-security').createAdminSecurityRouter({pool:db.promise(),verifyToken,verifyAdmin})); // 兩步驟驗證 (schema 075)
app.use('/api/member/referral',require('./routes/referrals').createReferralRouter({pool:db.promise(),verifyToken})); // 推薦好友 (schema 075)
app.use('/api/v2/favorites',require('./routes/favorites').createFavoritesRouter({pool:db.promise(),verifyToken})); // 收藏清單 (schema 074)
app.use('/api/v2/admin/stock-alerts',require('./routes/stock-alerts').createStockAlertsRouter({pool:db.promise(),verifyToken,verifyAdmin}));
app.use('/api/v2/admin/stock-movements',require('./routes/stock-alerts').createStockMovementsRouter({pool:db.promise(),verifyToken,verifyAdmin}));
app.use('/api/line', require('./routes/line').router);
app.use('/api/product-category-groups', require('./routes/category-groups').publicRouter);
app.use('/api/admin/product-category-groups', require('./routes/category-groups').adminRouter);
app.use('/api/product-categories', require('./routes/categories').publicRouter);
app.use('/api/admin/product-categories', require('./routes/categories').adminRouter);
app.use('/api/admin', (req,res,next) => {
  // Transfer submission keeps its historical member-facing URL.
  if (req.method === 'POST' && req.path === '/payments') return next();
  verifyToken(req,res,()=>verifyAdmin(req,res,next));
});
app.use(express.urlencoded({extended: true}));
app.use(express.static("public"));
app.use('/uploads',express.static(require('./services/uploads').root, {
  maxAge: require('./services/uploads').UPLOADS_MAX_AGE_MS, // random, never reused file names
  setHeaders(res) { res.set('X-Content-Type-Options','nosniff'); }
}));
app.use('/api', userRouter);
// Points mall checkout-v2: closed unless POINTS_MALL_CHECKOUT_ENABLED=true and every prerequisite verifies
// (dedicated non-root account, server UUID, shipping rule, bank instructions, read-only schema preflight).
app.use('/api',require('./services/points-mall-checkout-production').createRouter({env:process.env,verifyToken,verifyAdmin,csrf:require('./middleware/csrf')}));
// Points routes are flag-gated (POINTS_ENABLED / POINTS_MALL_ENABLED, default off) and read-only for members.
const pointsRouters = require('./routes/points').createPointsRouters({pool:db.promise(),verifyToken,verifyAdmin});
app.use('/api/member/points', pointsRouters.member);
app.use('/api/points-mall', pointsRouters.mall);
app.use('/api/admin/points', pointsRouters.admin);
app.use('/api/member', require('./routes/member').createMemberRouter({pool:db.promise(),verifyToken}).router);
app.use('/api/member/notifications', require('./routes/notifications').createNotificationRouter({pool:db.promise(),verifyToken}));
app.use('/api', forgotPassRouter);
// Public content reads keep their own URLs; admin mutation routes stay protected.
const publicReadOnly = (req,res,next) => req.method === 'GET' ? next() : res.sendStatus(405);
app.use('/api/news', publicReadOnly, adminNewsRouter);
app.use('/api/articles', publicReadOnly, adminArticleRouter);
app.use('/api/admin/articles', adminArticleRouter);
app.use('/api/admin/news', adminNewsRouter);
const homeBannerRouters = require('./routes/homeBanners').createHomeBannerRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/home-banners', homeBannerRouters.publicRouter);
app.use('/api/admin/home-banners', homeBannerRouters.admin);
// Admin-managed shipping methods (schema 050); checkout reads them per channel.
const shippingMethodRouters = require('./routes/shipping-methods').createShippingMethodRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/shipping-methods', shippingMethodRouters.publicRouter);
app.use('/api/admin/shipping-methods', shippingMethodRouters.admin);
// 行銷活動 (schema 054/055): admin maintenance, and storefront announcements of the promotions checkout applies.
app.use('/api/admin/promotions', require('./routes/promotions').createPromotionAdminRouter({ pool: db.promise(), verifyToken, verifyAdmin }));
app.use('/api/promotions', require('./routes/promotions').createPromotionPublicRouter({ pool: db.promise() }));
// 分享頁: LINE / Facebook previews for products and 優惠組合 (the static storefront cannot give them).
// Site map built on request (robots.txt on the storefront points here), so new products need no file update.
app.use('/api/sitemap.xml', require('./routes/sitemap').createSitemapRouter({ pool: db.promise(),
  readEnabled: () => (skuProduction ? skuProduction.on.publicRead : skuCatalogReadApproved) && (skuProduction?.publicEnv || skuAdminEnv).SKU_CATALOG_READ_ENABLED === 'true',
  servicesEnabled: () => require('./services/commerce-policy').enabled(process.env) }));
app.use('/api/share', require('./routes/share').createShareRouter({ pool: db.promise(), env: process.env,
  readEnabled: () => (skuProduction ? skuProduction.on.publicRead : skuCatalogReadApproved) && (skuProduction?.publicEnv || skuAdminEnv).SKU_CATALOG_READ_ENABLED === 'true' }));
// 前台展示 (schema 056): 商品標籤, 快速選購, 公告列 and 側邊小卡片.
const storefrontRouters = require('./routes/storefront').createStorefrontRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/admin/storefront', storefrontRouters.admin);
app.use('/api/storefront', storefrontRouters.publicRouter);
// 商品評論 (schema 062): members review what they bought; every review is checked in 後台 before it is shown.
const reviewRouters = require('./routes/product-reviews').createProductReviewRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/reviews', reviewRouters.publicRouter);
app.use('/api/member/reviews', reviewRouters.member);
app.use('/api/admin/reviews', reviewRouters.admin);
// 換貨申請 (schema 074): members ask to exchange shipped goods; 後台 approves, turns down or marks done.
const exchangeRouters = require('./routes/exchanges').createExchangeRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/member/exchanges', exchangeRouters.member);
app.use('/api/admin/exchanges', exchangeRouters.admin);
// 線上客服 (schema 076): the storefront 客服 button (members and guests) and 後台 › 線上客服.
const chatRouters = require('./routes/customer-chat').createCustomerChatRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/chat', chatRouters.site);
app.use('/api/admin/chat', chatRouters.admin);
// 優惠券 (schema 063): 我的優惠券 and 後台 › 優惠券 (checkout applies a coupon through the quote).
const couponRouters = require('./routes/coupons').createCouponRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/member/coupons', couponRouters.member);
app.use('/api/admin/coupons', couponRouters.admin);
// 點數活動 (schema 094): 後台 › 行銷 › 點數活動 (手動發放, 問卷獎勵 for 問卷, 推薦好友 points).
app.use('/api/admin/point-campaigns', require('./routes/point-campaigns').createPointCampaignRouter({ pool: db.promise(), verifyToken, verifyAdmin }));
// 會員等級 (084): 會員中心 › 會員等級 and 後台 › 會員等級.
const tierRouters = require('./routes/member-tiers').createMemberTierRouters({ pool: db.promise(), verifyToken, verifyAdmin });
app.use('/api/member/tier', tierRouters.member);
app.use('/api/admin/member-tiers', tierRouters.admin);
// 療程後續關懷 (088): 後台 › 回訪提醒.
app.use('/api/admin/service-followups', require('./routes/service-followups').createServiceFollowupRouters({ pool: db.promise(), verifyToken, verifyAdmin }).admin);
// 問卷 (088): 填寫 (/api/surveys), 會員中心 › 問卷, 後台 › 問卷.
const surveyRouters = require('./routes/surveys').createSurveyRouters({ pool: db.promise(), verifyToken, verifyAdmin, mailer: transporter, env: process.env });
app.use('/api/surveys', surveyRouters.site);
app.use('/api/member/surveys', surveyRouters.member);
app.use('/api/admin/surveys', surveyRouters.admin);
// 會員資料分析 (088): 後台 › 會員管理 › 會員分析.
app.use('/api/admin/member-analysis', require('./routes/member-analysis').createMemberAnalysisRouter({ pool: db.promise(), verifyToken, verifyAdmin }));
app.use(
    '/api/skin-analysis',
    skinAnalysisRouter
);
app.use(
    '/api/products',
    productDetailImage
);
app.use(
    '/api/admin',
    adminRouter
);
app.use(
    "/api/admin/products",
    adminProductsRouter
);
app.use(
    "/api/admin/skin-analysis",
    adminSkinRouter
);
app.use(
    '/api/admin/orders',
    adminOrdersRouter
);
app.use(
    '/api/orders',
    orderRouter
);
app.use(
    "/api/admin/payments",
    paymentRouter
);
app.use('/api/payments', paymentRouter);

app.get('/api/user',
verifyToken,
(req,res)=>{
    const id = req.user.id;


    const sql = `
    SELECT id,name,email,phone
    FROM users
    WHERE id=?
    `;


    db.query(
        sql,
        [id],
        (err,result)=>{


            if(err){
                return res.status(500)
                .json(err);
            }


            res.json(result[0]);

        }
    );


});
//取得全部商品
app.get("/api/products",(req,res)=>{

    const sql = "SELECT * FROM products WHERE status='active' AND catalog_visibility='public' AND fulfillment_type='physical'";

    db.query(sql,(err,result)=>{

        if(err){
            console.error(err);
            return res.status(500).json({
                message:"Database error"
            });
        }


        res.json(result);

    });

});
app.get('/api/products/:id',(req,res)=>{

 const id=req.params.id;


 db.query(
  "SELECT * FROM products WHERE id=? AND status='active' AND catalog_visibility='public' AND fulfillment_type='physical'",
  [id],
  (err,result)=>{

    if(err){
      return res.status(500).json(err);
    }
    if(result.length === 0){

      return res.status(404).json({
        message:"找不到商品"
      });

    }

    res.json(result[0]);

  }

 );


});
app.use('/api', require('./routes/auth').createAuthRouter({database:db,mailer:transporter}));
app.use('/api/cart',require('./routes/cart'));
if (require.main === module) {
    const port = process.env.PORT || 3000;
    (async()=>{
      if(commercePolicy.enabled()){commercePolicy.assertConfiguration(process.env,skuProduction?.quoteKey||skuQuoteKey);await require('./services/commerce-store').transaction(db.promise(),async()=>{});}
      if(commercePolicy.enabled())commerceHealth.startAlerts();
      require('./services/chat-guest-mail').start(db.promise(),transporter); // 線上客服: e-mail guests answers left unread 3 minutes (078)
      if (localE2E) app.listen(port, '127.0.0.1', () => console.log('Local E2E server running on loopback'));
      else app.listen(port, () => console.log('Server running'));
    })().catch(()=>{console.error('Server preflight failed; no listener started');process.exitCode=1;db.end();});
}
module.exports=app;
