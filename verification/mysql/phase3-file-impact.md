# 本輪檔案影響表

對應 [phase3-source-delta.json](phase3-source-delta.json) 的 54 個程式／測試／工具檔；函式或元件為本輪主要影響點。新增檔以「新增」標示。before hash 來自修正前快照，backend/server.js 來自固定候選；不是以 Git HEAD 代替候選。此表與差異 JSON、本輪報告、隔離測試計畫為額外四個交付文件。

## Runtime 與空庫 Schema

|檔案|主要函式／位置|原因與影響|
|---|---|---|
|backend/services/money.js（新增）|parseMoneyToCents、formatCents、multiplyMoney、sumMoney、subtractMoney、calculateDiscount|統一 BigInt cents 與範圍；DB／JSON 邊界格式化|
|backend/services/payment-money.js（新增）|verifyPaymentMoney|付款原始 JSON 數字 token 驗證，不保存 payload|
|backend/server.js|express.json verify|掛載付款額字面值驗證；不變更路由或新增外連|
|backend/routes/payment.js|申報／確認 routes|cents 比較、DB canonical 字串，沿用訂單鎖與重複申報拒絕|
|backend/services/sku-validation.js|money、moneyCents|統一 Money，保留 SKU 驗證錯誤契約|
|backend/services/sku-cart.js|line|修正小數截斷的小計|
|backend/services/sku-quote.js|envelope、assertCalculationVersion、quote 計算|精確小計／折扣／運費／總額，calculationVersion=2|
|backend/services/sku-orders.js|create、detail|舊 token 重報價；成交 key 先重播；重核明細總額；新單測試政策快照；隱藏內部快照|
|backend/services/product-pricing.js|amount、fromCents、money、quote|沿用整數 cents 演算法並共用邊界；舊數字 DTO 保留|
|backend/services/orders.js|create、transaction、run、shipment、detail|legacy 金額精確、可疑 COMMIT 503、schema gate、一致出貨時間、內部快照不公開|
|backend/services/shipment-schema.js（新增）|assertShipmentSchema|三欄 metadata fail closed；不做 DDL|
|backend/services/points-earn-policy.js（新增）|calculateEarnedPoints、captureForNewOrder、validateSnapshot、testPolicyApproved|獨立 Earn Policy、整筆取整、test-only 版本快照，正式切換拒絕|
|backend/services/points-lifecycle.js|grantForOrderEvent|優先已提交 ledger 重播；新快照固定規則與狀態條件；BigInt basis；既有 ledger／account 鎖與 transaction 邊界沿用|
|backend/services/points-rules.js|calculateEarn|舊比例保留，支援 BigInt 基數，不改 active rule|
|backend/services/points-redemption.js|freeOrderReady|零元驗證使用 Money，不改兌換門檻／價值|
|backend/services/sku-points-contract.js（新增）|MEMBER_LIMIT_CHECK、checkTree、validMemberLimitCheck|保留 SQL NULL 與 AND／OR precedence；拒絕無法辨識或弱化的 CHECK|
|backend/services/sku-points-schema.js|schema|驗證欄位／CHECK enforcement／FK 語義／parent UNIQUE／child covering index；明確舊 FK 相容策略|
|backend/schema/fresh-install-001.sql|orders、shipments、points_redemption_items、points_redemption_orders|僅空庫 CREATE 目標；加 H2／H3／P1 契約；不是正式 Migration|

## Angular

|檔案|主要函式／元件|原因與影響|
|---|---|---|
|src/app/shared/money.ts（新增）|Money 純函式|與 Node 實作一致，以共同向量測試防漂移|
|src/app/shared/product-pricing.ts|productPriceStrings、productPrices|先驗證／保留精確價格，舊數字 DTO 只作呈現|
|src/app/shared/catalog-price.ts|reliablePrice、排序／範圍 helper|價格解析及排序使用 cents，min／max 顯示值相容|
|src/app/shared/product-price.ts|ProductPrice template|價格固定兩位小數|
|src/app/catalog/catalog-api.ts|金額 DTO 驗證|接受 canonical 兩位小數，會員／一般價比較精確|
|src/app/catalog/sku-cart.ts|guest line／subtotal helper|以 multiplyMoney 取代 Number／整元格式|
|src/app/catalog/sku-cart-page.ts|合計／原價／折扣／quoteDiscount|移除交易金額浮點累加|
|src/app/catalog/sku-cart-page.html|價格／折扣 template|使用精確 helper 與兩位小數呈現|
|src/app/catalog/sku-order-preview.ts|訂單預覽 template|單價／運費／總額兩位小數|
|src/app/catalog/family-detail.ts|subtotal|精確 SKU 數量乘價|
|src/app/catalog/family-detail.html|價格 template|兩位小數，保留版面|
|src/app/product-detail/product-detail.ts|subtotal|legacy 商品數量乘價使用 Money|
|src/app/services/cart.ts|total／discount／lineTotal／lineDiscount|guest／會員一致；舊 numeric service 回傳型別相容|
|src/app/cart/cart.html|cart template|不在 HTML 浮點乘價；兩位小數|
|src/app/checkout/checkout.html|checkout template|使用精確購物車結果及兩位小數|
|src/app/orders/orders.html|member orders template|cash 顯示兩位小數，points 不變|
|src/app/admin/orders/admin-orders.html|admin orders template|cash 顯示兩位小數|
|src/app/admin/orders/admin-orders.ts|free points order 判斷|cents 零值驗證|
|src/app/admin/orders/admin-order-add/admin-order-add.ts|明細小計／總計|整數 cents 算術，保留 numeric view model|
|src/app/payment/payment.ts|amount／驗證／提交|canonical 金額字串；cents 比對；不記錄完整訂單|
|src/app/payment/payment.html|amount input|text＋decimal inputmode，避免 number 隱式正規化|
|src/app/services/points.ts|validatePointsSummary、summary|會員點數須安全非負整數；非法 server DTO 明確拒絕，不當金額乘 100|

## 測試／工具

|檔案|函式／範圍|原因與影響|
|---|---|---|
|shared/money-vectors.json（新增）|共用 valid／invalid／multiply／earn 向量|前後端與點數邊界共享證據|
|backend/test/money-precision.test.js（新增）|純計算／TS parity／付款 lexical|浮點、邊界、非法數字及點數整筆取整|
|backend/test/sku-money-checkout.test.js（新增）|cart→quote→create 合成流程|119.98、快照一致、舊 quote 拒絕、已成交重播、test policy 固定|
|backend/test/schema-remediation.test.js（新增）|baseline／metadata double／SQL 三值真值表|H2／H3 fail closed；CHECK 部分 NULL 不可 UNKNOWN 通過|
|backend/test/isolated-schema-guard.test.js（新增）|validateTarget|未授權／非 loopback／預設埠／錯誤 schema／身份拒絕，無連線|
|backend/test/orders.test.js|mock connection／付款／dispatch／commit 故障|canonical SQL 預期；timestamp 同源；rollback／未知狀態；只使用 mock DB 與合成測試身份|
|backend/test/points-lifecycle.test.js|新政策／ledger replay／ACK 遺失|不因新 active rule 或重送改寫已發點；正式 pending／未付款拒絕|
|backend/test/sku-orders-memory.cjs|SQL double|新單政策快照；不是 DB integration|
|backend/test/sku-points-memory.cjs|metadata double|提供實際 gate 要求的 nullable／collation／CHECK／FK／index metadata|
|src/app/shared/money.spec.ts（新增）|共同向量|Angular Money 實作與 Node 一致|
|src/app/catalog/sku-cart.spec.ts|小數 SKU cart|canonical 小數與 guest 計算|
|src/app/services/cart-pricing.spec.ts|guest／會員 cart|同價格同小計／折扣|
|src/app/services/points-policy.spec.ts（新增）|validatePointsSummary|整數點數／非金額語義|
|verification/mysql/inspect-isolated-schema.cjs（新增）|validateTarget、main|預備唯讀獨立 DB gate probe；未授權 exit 2；未執行 DB 路徑|

新增測試不表示執行所有專案回歸。既有 R2、全部 UI E2E、正式服務與資料庫一律未執行。
