# 點數商城離線核心實作與串接契約

交易初始化錯誤處理補強：BEGIN 回覆遺失，或初始化 Schema 驗證失敗且 ROLLBACK 回覆不明，均回傳 `POINTS_MALL_TRANSACTION_UNKNOWN`／`outcome:unknown`／`retryAllowed:false`，銷毀連線並鎖住 application 後續交易。若 ROLLBACK 已確認，保留原 Schema 錯誤；不把已知失敗誤報為未知。SQL adapter、application、runtime 定向離線測試41項通過，包含再次送出不得取得第二條連線。沒有執行真實資料庫操作。

本機啟動接線已新增：`tools/phase4-web/points-mall-start.cjs`，預設 `--plan` 不連線。待另外授權後，命令格式為 `node tools/phase4-web/points-mall-start.cjs --start --run-tag WEB-<16位小寫hex> --fixtures`；隱藏輸入 APP、一次性 migrator、兩個新合成帳號密碼。Angular 沿用 `node tools/phase4-web/angular.cjs --start --release`。本輪未執行任何真實啟動或 Fixture。

Fixture 程式一次交易新增：users 2、media asset 1、group/category/family/SKU 各1、offer 1、lot 1、ledger transaction 1、account 1（合計11筆）；只讀既有啟用 beauty division。SKU庫存6、每件100點、每單最多2件，合成會員1000點，最多3張成功訂單。只有新合成 admin_grant 批次，不是正式訂單發點；期限一年。另將 Repository 公開海報複製至該 tag 的兩個隔離 uploads 位置，exclusive create，不讀正式圖片。帳本核對後才 COMMIT，Fixture ACK 獨立輸出；未知結果或後續啟動失敗均停止保留資料，不重試或清理。

商城專用模式僅允許登入／登出及商城報價、兌換、核款、出貨、取消的POST，其餘寫入拒絕；不是開放整站所有功能。先驗證全73個ENFORCED CHECK、既有預約與出貨時間契約、032完整定義及帳號，再建立63表baseline。每個連線先固定UTC以避免TIMESTAMP顯示時區造成快照誤判；最後COMMIT前再次檢查審查有效期。網站及Angular均一小時到期停止，Worker、LINE、SMTP及付款API未啟動。啟動／Fixture／本機保護離線53項通過，真實MySQL交易仍未測。

最新程式補強（2026-11-13）：新增 `tools/phase4-web/points-mall-local.cjs` 本機組裝函式，固定本機 target、逐連線身分與真正的一小時 audit review，限定新 WEB 合成 member/admin/SKU，拒絕舊資料與其他會員訂單；沒有 CLI、自動 Fixture、listener 或外部呼叫，尚未掛載既有啟動器。必須搭配 `createInteractivePool(...,{release:true,mall:true})` 的63表既有資料保護與筆數上限，不可直接傳入一般 mysql2 pool。新資料必須在該保護 pool 建立後才由另外核准的 Fixture 建立；不得以重啟取得新 baseline 規避保護。工廠本身不建立資料，亦不表示測試已獲寫入授權。

Release 前端現在會讀取獨立商城 capabilities；完整政策／四種運費、read／lookup／write 核准組合通過才提供對應 UI 開關，端點缺少、錯誤或五秒逾時則維持關閉，其他網站功能仍可載入。商城詳情依讀取能力顯示配送確認入口、固定匯款運費及原批次退點政策；不再宣稱付款政策未決定。交易 COMMIT／Rollback 不明回傳明確 `outcome:unknown`、`retryAllowed:false`，只允許原鍵核對。

本輪離線回歸：點數、預約及 Worker 294/294；本機組裝／交易路由等定向測試36/36；前端能力、詳情及交易介面33/33，TypeScript通過。這些均為離線測試，不是新一輪真實 MySQL、瀏覽器或正式通知驗收。仍需完成受限 Fixture 與啟動器掛載、正式啟用組態，以及在後續統一驗收真實交易、LINE／SMTP／LIFF及Linux環境；不得將目前狀態標為所有功能已完成。

032 runtime Schema verifier：`points-mall-schema.js` 依已審閱真實 Metadata 契約核對32欄位、10個FK（11欄位對應列）、7個完整 CHECK、PK／唯一及支援索引、InnoDB／collation；未知定義、停用約束、跨 Schema 或同數量但定義不同均拒絕。保留 CHECK 括號與常數，不以去括號方式放寬邏輯。另重用既有 SKU／點數及稽核結構前置檢查，驗證地址欄位 NULL 條件。Runtime factory 預設使用此 verifier，仍需明確 pool／目標驗證／一次性 review／權限及開關組裝，尚未掛載啟動器。

唯讀實機入口：`node tools/phase4-web/check-points-mall.cjs --check`，隱藏輸入 APP 與一次性 migrator 密碼，僅 metadata／身分查詢，管理員連線關閉後檢查。成功不等於兌換開放或 runtime 最小權限已核准；前次 66 CHECK 網站啟動器不適用已套用032的73 CHECK庫，需後續明確商城 profile，不可直接放寬舊模式。

會員取消及組裝補強：新增受 memberGuard／POINTS_MALL_SHIPPING_UI 保護的本人兌換訂單頁，經雙重交易核准、原因及確認勾選後才可取消待出貨單。公開收款 DTO 不要求或接受管理員的銀行參考碼／核對人欄位。取消回覆需符合原訂單、版本、原扣點總和及付款事實；過期點數不恢復可用，已收運費只提示人工退款。UNKNOWN 只查原鍵，not_found 不解除鎖定；身份改變清除個資。已出貨不提供取消。

`points-mall-runtime.js` 是明確注入 pool、目標／讀寫 schema verifier、一次性 review、32-byte 金鑰、同一 clock 與驗證 middleware 的組裝 factory，預設不允許寫入。沒有自動掛載、讀環境檔或建立連線；真實 schema／權限 verifier 與本機啟動器整合仍待完成，不能用測試中的 verified:true 替身當正式核准。後端點數全套243/243、前端商城三檔25/25離線通過；均不代替真實交易。

管理員提交介面補強：核款／出貨草稿可透過獨立 POINTS_MALL_WRITE_UI 與伺服器交易能力雙重核准後提交。金額／配送商／預期版本取已核對訂單；固定冪等鍵，回應須符合原訂單、原版本加一與操作結果。成功清除舊訂單並要求重新讀取；逾時／5xx／回應不符保持 UNKNOWN，鎖住切換訂單、草稿、查詢操作及請求鍵。原鍵 not_found 不解鎖，只有同訂單／版本的 committed 結果可解除 UNKNOWN，仍需另讀最新狀態。登入改變清除個資及草稿，不以新身分查詢原請求。預設仍關閉，未掛載至實際網站、未核款或出貨；會員取消介面與受控 MySQL 組裝仍待串接。

會員提交介面補強：新增 POINTS_MALL_WRITE_UI（預設 false），必須與伺服器 submissionEnabled／lookupEnabled 同時核准，才可提交已核對的 request／confirmationToken。前端保留原冪等鍵，15 秒逾時／網路錯誤／5xx／回覆金額不符均鎖住提交；原鍵查詢 not_found 不代表回滾，不解除鎖定；查得 committed 才顯示原建立結果，仍需另查訂單目前狀態。登入身分改變時清除收件資訊與結果，停止舊身分查詢。測試僅 HTTP Mock，沒有啟用 provider、掛載 router 或建立真實兌換單。管理員核款／出貨提交及會員取消介面仍待串接。

本機 032 已由使用者提供四句 DDL ACK 及完整 Metadata，63 Tables／63 PK／101 FK／73 ENFORCED CHECK、1 View／9 Triggers，四表定義比對通過。此事實不適用其他主機，也不取代 runtime 權限、adapter 審查與真實交易驗收。下方「032 未執行」為前次離線階段紀錄，不應用於目前原筆電測試庫。

## 本輪 API 接線補強（2026-11-13）

以下早期「交易 POST 永遠 503」描述已更新為：factory 新增明確布林 `writeApproved`，預設 false；唯讀與原鍵查詢均核准、提供 command 及驗證 middleware 時，才能在組裝層明確核准四種交易路由。登入／CSRF／管理員檢查先於 application.command，orderId 取 URL，原鍵取 Idempotency-Key；UNKNOWN 回應保留 outcome，不自動重試或洩漏 storage 細節。正式 server 與本機啟動器仍未掛載新 router，前端交易提交與真實 MySQL 驗收尚未完成，因此本輪沒有啟用任何兌換交易。既有 quote 的 submissionEnabled=false 亦未被改寫。

另修復舊點數離線測試契約：新 checkout 缺少忽略的歷史 tmp 目錄不再造成 ENOENT；其他讀取錯誤仍拋出。兌換 SQL double 增加精確的訂單 FOR UPDATE 讀取與 order mutex，並斷言付款／完成事件不新增點數。不是以改正式交易邏輯或跳過測試來通過。

日期：2026-11-13（Asia/Taipei）。狀態：離線核心、合成流程、未掛載的 API factory、預設關閉的會員／管理員核對頁，以及建單／核款／出貨／取消 MySQL adapter 程式完成；正式掛載、交易 UI 與真實 DB 驗收尚未完成。032 migration 僅審閱模板。本機儲存空間不足，不建立 DB。

## 已實作

|模組|責任|
|---|---|
|points-mall-policy.js|四種配送費、全點數商品與運費分離、不累點、原批次效期|
|points-mall-fulfillment.js|收件地址／門市驗證、運費核對、付款／出貨／取消狀態轉換|
|points-mall-snapshot.js|整數元與金額字串 adapter、BIGINT 字串、配送快照與 canonical 確認內容|
|points-mall-token.js|獨立 HKDF 用途金鑰、AES-256-GCM 加密認證、隨機 IV、1–3600 秒效期、會員及登入版本綁定、錯誤統一拒絕|
|points-mall-cancellation.js|逐批次退點計畫、未到期還原、已到期反向 allocation 與同交易 expire、不延長效期；欠點／來源回收／voided 暫不允許取消|
|points-mall-application.js|讀取報價、扣點建單、人工核款、出貨、取消、結果查詢；以明確注入的 store 隔離持久化|
|backend/test/points-mall-memory.cjs|合成資料與 serial mock adapter，測試交易回滾及流程；不是 runtime DB adapter|
|tools/phase4-web/points-mall-offline.cjs|預設只顯示計畫，顯式合成模式可執行四種完整流程；無 listener、DB、環境檔或通知|
|backend/routes/points-mall-shipping.js|未掛載的報價／結果查詢 API factory，強制登入／CSRF／管理員權限；交易 POST 永遠 503|
|src/app/services/points-mall-shipping.ts|前端配送 DTO 驗證與唯讀報價 client，獨立 UI token 預設 false，不提供交易提交方法|
|src/app/points-mall/shipping-checkout.ts|配送選擇、地址版本、門市快照與報價確認；修改輸入即失效，舊回覆不覆寫，登入變更清空個資|
|src/app/admin/points-mall/shipping-orders.ts|預設關閉的管理員訂單讀取、核款／出貨草稿、取消退點與運費退款待核定狀態、原請求結果查詢；沒有交易寫入|
|backend/services/points-mall-mysql-read-store.js|明確注入 pool／目標與 schema 審查後的唯讀 SQL adapter；使用既有公開 SKU、地址與點數核對；寫入入口在取得連線前拒絕|
|backend/services/points-mall-mysql-write-store.js|建單／核款／出貨／取消 SQL adapter，重用真實 FEFO／ledger 與 SKU catalog 鎖定，取消追加 signed allocations 及原批次到期沖回；預設拒絕寫入，未掛載|
|backend/migrations/032_points_mall_shipping.proposed.sql|四張新表的審閱模板，SIGNAL 停止保護、FK 型別占位符、無歷史回填；未執行|

## 可重現指令

從 repository 根目錄執行，預設不啟動任何服務：

```powershell
node tools/phase4-web/points-mall-offline.cjs --plan
node tools/phase4-web/points-mall-offline.cjs --synthetic --scenario=ship
node tools/phase4-web/points-mall-offline.cjs --synthetic --scenario=cancel-unpaid
node tools/phase4-web/points-mall-offline.cjs --synthetic --scenario=cancel-paid
node tools/phase4-web/points-mall-offline.cjs --synthetic --scenario=cancel-expired
node --test tools/phase4-web/offline.test.cjs tools/phase4-web/interactive.test.cjs tools/phase4-web/release.test.cjs tools/phase4-web/apply-booking.test.cjs backend/test/commerce-local-worker.test.js backend/test/commerce-worker.test.js backend/test/commerce-policy.test.js backend/test/points-foundation.test.js backend/test/points-repository.test.js backend/test/points-mall-policy.test.js backend/test/points-mall-fulfillment.test.js backend/test/points-mall-snapshot.test.js backend/test/points-mall-token.test.js backend/test/points-mall-cancellation.test.js backend/test/points-mall-application.test.js backend/test/points-mall-cli.test.js backend/test/points-mall-shipping-routes.test.js backend/test/points-mall-mysql-read-store.test.js backend/test/points-mall-mysql-write-store.test.js
node node_modules/@angular/cli/bin/ng.js test --watch=false --include=src/app/admin/points-mall/points-mall.spec.ts --include=src/app/admin/points-mall/shipping-orders.spec.ts --include=src/app/points-mall/shipping-checkout.spec.ts --include=src/app/points-mall/redemption.spec.ts
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.app.json
```

2026-11-13 後端擴大回歸 **168/168** 通過，包含共享點數對帳與商務回歸、8 項唯讀及 20 項寫入 adapter fake SQL 測試、等鎖跨效期與 migration 欄位契約測試。前次前端四檔 31/31、TypeScript noEmit 通過，本次未變更前端。API 測試使用已解析 body 的記憶體 request/response，不開 listener；mock 的序列執行及欄位靜態比對不證明 MySQL parser、FK／CHECK、權限、併發或 durability。

## HTTP 與前端邊界

API factory 的 readApproved／lookupApproved 必須是明確布林值；預設皆 false。不接受環境變數字串作授權。開啟唯讀時仍須注入 application、verifyToken、verifyAdmin 與 csrf middleware，禁止自動建立 pool 或讀取 .env。

- GET `/points-mall/shipping-capabilities` 回四種費用與 submissionEnabled=false。
- GET `/member/points/mall/orders/:id` 與 `/admin/points/mall/orders/:id` 需讀取授權及登入，後者另需 verifyAdmin。application.inspect 重新驗證角色／歸屬及單據、receipt、取消紀錄一致性。會員回覆不含銀行參考碼／核對人；管理員可讀稽核欄位。缺紀錄或金額不一致不得當正常已付款／已取消回覆。
- POST `/member/points/mall/quote` 需唯讀授權、登入及 CSRF，actor 只從 middleware 的 req.user 取得。
- GET `/member/points/mall/{redeem|cancel}/by-request/:key` 需查詢授權及登入；管理員 confirm_payment／ship 查詢在 `/admin/points/mall/` 下並需 verifyAdmin。
- 會員 redemptions／cancel 與管理員 confirm-payment／ship 的 POST 固定 503，即使讀取旗標皆 true 亦不會呼叫 application.command。所有回覆 no-store，未分類的 storage error 不回傳內部訊息。

`app.routes.ts` 為既有確認路徑新增 canMatch 分支；只有明確提供 POINTS_MALL_SHIPPING_UI=true 才會選新頁，預設沿用原頁。新頁也會尊重 readEnabled=false，且永遠沒有交易提交。來源地址缺版本不允許報價；前端收到不符政策費用／錯誤配送／點數總額／收件快照／submissionEnabled=true 等 DTO 會拒絕，不以本機計算代替後端結果。正式 server 未 import／掛載新 router，旗標未啟用。

管理員 `/admin/points-mall/orders` 使用相同預設 false 的 canMatch 與既有 adminGuard；商城管理頁只有該 UI token 為 true 才顯示連結。核款草稿僅使用已讀單據的運費／版本，銀行時間以明確台北 UTC+8 轉 UTC，拒絕無效日期或未來時間。出貨草稿只在 pending/paid、有 receipt 時可建立，配送商固定原單設定。修改草稿／訂單編號或重讀會清除確認內容，舊 HTTP 回應不覆寫新選擇。取消是會員交易權限，目前管理員頁只顯示取消事實與退點，不新增管理員代取消權限。原鍵查詢的 not_found 不表示已回滾，也不允許自動重送；歷史 committed 回覆不代表訂單目前仍在當時狀態。

## Application API

`create({store,tokens,clock,ttlSeconds})` 無預設 DB、全域 pool 或環境開關；未在 server 掛載。`clock()` 回 Date，token codec 的毫秒 clock 應來自相同可信時間源。`tokens` 使用 points-mall-token.codec 的獨立 32-byte 金鑰；不得從請求傳入金鑰或 codec。

- `quote(actor, request)`：actor 為伺服器驗證的 `{ownerId,authVersion}`。request 只收 skuId、quantity、deliveryCode，宅配／郵局另收 addressId/addressVersion，門市另收 destination。禁止同時傳兩種目的地。價錢、版本、餘額及地址內容由 store 讀出。回覆商品點數、運費、餘額、收件快照及限時 token；點數不足不發 token。submissionEnabled 固定 false。
- `command(actor,'redeem',{request,confirmationToken},key)`：同一交易重新讀取並核對 metadata、地址、限購、庫存、點數、token，再建單／扣點／扣庫存／保存快照及稽核。
- `command(actor,'confirm_payment',{orderId,expectedVersion,amount,bankReceivedAt,reference},key)`：僅管理員。運費須 canonical 金額字串且與單據相同，入帳時間為有效 UTC 毫秒字串且不得在未來。
- `command(actor,'ship',{orderId,expectedVersion,carrierCode,trackingNumber},key)`：僅管理員。必須 pending/paid 且有金額相符 receipt；carrierCode 須與下單快照一致。
- `command(actor,'cancel',{orderId,expectedVersion,reason},key)`：僅單據會員。僅待出貨可取消；一次退點、還庫存及記錄取消。已收運費保留 paid，回 refundReviewRequired=true，不假造退款成功。
- `lookup(actor,action,key)`：只讀同 actor/action/key 結果。not_found 永遠 retryAllowed=false。UNKNOWN 後仍可查詢，但同 service instance 後續寫入全部 SESSION_HALTED，不自行重試。
- `inspect(actor,orderId,admin=false)`：同一致性快照讀取單據及收款／取消事實。admin=true 仍必須重新驗證管理員；會員必須是單據擁有者。回覆 submissionEnabled=false，不依賴先前 GET 作寫入證據。

actor/sku/order ID 為正整數字串並符合既有 signed INT 範圍；版本及 lot/ledger ID 保持 BIGINT 字串。expectedVersion 是 CAS 依據，不是授權。登入狀態及管理員權限每次包含重播與結果查詢都重新核對。取消後仍計入既有 sku_lifetime 限購。

## Store adapter 必須實現的行為

### 已實作的 MySQL 唯讀 adapter

`points-mall-mysql-read-store.create({pool,verifyConnection,verifySchema,deliveryCodes})` 沒有預設 pool 或審查實作，不讀 `.env`。兩個審查函式只能由可信任的整合層提供，不可來自 HTTP 輸入；verifyConnection 必須核對本輪核准的獨立目標、UUID／schema／帳號及權限，回 `{verified:true}`；verifySchema 必須核對下列欄位、型別、FK／CHECK 及時間契約後回 `{verified:true,contract:'points-mall-mysql-read-v1'}`。這些回傳值是整合層的審查證明，不能用無條件 true 代替真正檢查。目前未提供正式審查設定或掛載。

每次 read：取得連線 → 核對目標 → 明確 session UTC → REPEATABLE READ/READ ONLY → BEGIN → schema 核對 → 僅提供 SELECT repo → 一次 ROLLBACK 結束快照 → release。啟動或結束狀態不明即 destroy 連線，不重試 rollback 或應用查詢。repo 不對 callback 暴露 query／原始連線；沒有 COMMIT 或 DML method。begin() 固定拒絕寫入，連線數保持零。

已實作 member、offer、usage、address、availablePoints、findRequest、order、receipt、cancellation。offer 沿用 sku-points.metadata 的完整公開關聯核對，要求 family fulfillment_profile 明確符合新 policy；deliveryCodes 需由整合層提供核准清單，不由舊 shipping_mode 猜測。availablePoints 沿用原 ledger／lot／allocation 一致性核對。order 比對 orders、points_redemption_orders 與新 sidecar 的會員、SKU、數量、點數、現金總額、付款投影及履約狀態，拒絕 free/0 舊單冒充新規則。

具體 SQL 映射：新 points_mall_fulfillment 使用 order_id、version、envelope JSON、policy_version、delivery_code、shipping_fee（整數元）、fulfillment_status；新 points_mall_shipping_receipts 使用 order_id、amount、reference、confirmed_by、bank_received_at、confirmed_at；新 points_mall_cancellations 使用 order_id、reason、restored_points、expired_points、cancelled_at。envelope 保存完整 canonical 配送／點數／版本快照，包含目的地，不再另猜 destination_snapshot 內容。這是待 migration 的欄位契約，不代表表已存在或 FK／CHECK 已完成。

DATETIME(3) 一律以 DATE_FORMAT 產生帶 Z 字串，嚴格從 6 位小數中的末 3 位為 000 轉成 JS 毫秒 ISO；拒絕無時區 Date、隱式本地時間或非零微秒截斷。SQL fake 測試只證明程式查詢／參數／映射及錯誤邊界，尚未執行任何實體 DB SQL。

### 已實作的 MySQL 寫入 adapter

`points-mall-mysql-write-store.create` 沿用 read store 介面，額外要求 verifyReadSchema；writeApproved 預設 false，拒絕寫入時不取得連線。顯式測試寫入需提供 verifyWriteSchema 與 reviewWrite。這些函式沒有正式預設實作，不能用無條件 true 代替 schema／目標／權限／當輪審查。未在 server 或工具掛載；原 HTTP POST 仍固定 503。

reviewWrite 必須是本輪且不超過一小時的 `{verified:true,targetKey,expiresAt}`。adapter 複製並凍結證明，核對 verifyConnection 的 targetKey 一致才設定 UTC、READ COMMITTED/READ WRITE 並 BEGIN；verifyWriteSchema 現須回 `{verified:true,contract:'points-mall-mysql-write-v2',storeAddressNullable}`，舊 v1 不再接受。它需實際檢查 011/012/021/022/024/025/026/028 及 032 的欄位、FK、CHECK、SKU 庫存稽核、append-only audit、來源退款查詢權限、signed allocation INSERT、新取消主檔／明細，以及門市所需 orders 地址分欄可否 NULL。沒有 schema 契約即停止，不產生 DML。審查到期或時鐘無效／倒退不可 COMMIT。

支援 request scope 的 redeem、confirm_payment、ship、cancel，未知 action 在保留 request row 前拒絕。每 transaction 只接受一個 action/actor/hash，合法重播讀回原結果；新交易只有完成業務事實、稽核及 result_json 才能 COMMIT。已結束 unit 的所有 repo 方法均拒絕，不能從釋放後的 connection 讀寫。

兌換鎖序：request row → users row → points_accounts → sku-orders.lockCatalog 的既有 taxonomy/family/SKU 次序 → offer → address → FEFO lots。核款：request → 管理員 users → orders → fulfillment → redemption。鎖定 helper、FEFO／ledger 與原模組共用，但尚未取得真實 MySQL 併發驗收；其他 Worker 的鎖序仍需在獨立環境交叉驗證。

建單保存完整 SKU 名稱／代碼／規格／分類／原價／會員價／點數快照；商品金額零，orders.total_amount 只含運費。門市不偽造縣市／郵遞區號，必須 schema 明確核定其分欄可 NULL 才寫入。扣點直接呼叫 points-repository.postRedemptionDebit；庫存以 stock/version CAS、同交易寫 sku_inventory_movements（初始 stock_version=0 也有效），最後建立 fixed/unpaid 的 redemption 與 canonical fulfillment。application 取得鎖後更新時間、重驗餘額及 token，避免等鎖跨過效期。

核款鎖定並讀回完整快照，僅接受管理員、pending/unpaid、原單運費與合法實際入帳時間；一次寫不可變 receipt、sidecar version、redemption.shipping_payment_status、orders.payment_status/paid_at、audit 及 request result。不呼叫現金商品累點或外部通知。

出貨只限管理員及 pending/paid，重新核對不可變 receipt，配送商固定原單。若已有任何 shipment（含未交寄草稿）先停止，不能在沒有既有 dispatch fingerprint 的情況覆寫；新單在訂單鎖內建立唯一操作的 manual shipment、UTC shipped/status basis、orders 與 sidecar 投影、audit 及 request result。查詢亦核對已出貨單據的 UTC basis，未出貨單不得帶已出貨時間。

取消只限單據會員、pending、尚未交寄。鎖序為 request → users → orders/fulfillment/redemption → shipments → account → 原 order_item/product → 原 debit/lots；來源退款資訊只讀，不反向鎖來源訂單。核對原 item、debit 與 allocations 身分、ledger/cache、批次餘額、來源退款／revoke／voided／debt，未知即拒絕；不依據前端提供的 lot 或點數退還。

逐 lot 以 cancellation 專屬冪等 key 追加 reversal 與負 allocation；已到期部分在同一交易追加獨立 expire 與正 allocation，不重用原 expireLot key，不延長原 lot。原先已跑過或尚未跑過到期程序皆有測試；恢復後重新核對 summary、ledger/cache。共享 reconcile 現讀取 transaction.type，對 reversal 使用 signed 期望 allocation，兼容欠點抵扣的正 allocation。原 ledger／lot／allocation 不 UPDATE／DELETE。

取消同交易以 CAS 回補 SKU 庫存並寫 approved_return movement，插入 points_mall_cancellations 主檔及逐 lot ledger 關聯，最後更新 orders/sidecar/audit/result。已收運費的 receipt 及 paid 事實保留；取消不等於現金退款。若出貨／取消任一寫入點失敗，整個交易回滾，不留下部分還點或還庫存。

032 草案只有四張新表，不改寫歷史單據；FK 型別保持占位符，執行前有 SIGNAL 停止保護。欄位契約測試已核對 adapter 實際發出的新表 INSERT；尚未由 MySQL parser 或實體約束驗證，不能直接拿它作 migration 執行授權。

任何中途錯誤由 application 一次回滾；raw COMMIT ACK 失敗則立刻 destroy，unit 不再發 rollback SQL，application 回 UNKNOWN 並停止後續寫入；rollback ACK 失敗也 destroy，不重試。已知完成的連線才 release 回 pool。這些分支已用假的 SQL 連線測試，不表示 MySQL durability 已驗收。

`read(work)` 提供一致的唯讀 repo，不能降級到未驗證資料；`begin()` 取得同一短交易，回 `{repo,commit,rollback,release}`。寫入 repo 讀取必須取得 DB 契約要求的鎖；每個 method 不得自行 COMMIT 或連外。`release` 失敗會停止 service 後續寫入；不得蓋掉已知提交結果或原 UNKNOWN。adapter 本身禁止透明重試。

|repo methods|要求|
|---|---|
|request(scope,key,hash)|原子保留 request row；首次回 null，既存回 `{hash,result}`；同一交易鎖定，不因並行重複建立第二次操作|
|finish(scope,key,hash,result)、findRequest(scope,key)|finish 驗證 hash 且只保存一次，受影響行數恰 1；查詢只回持久化結果|
|member(ownerId)|可信登入版本、active/admin 布林、debtPoints；寫入交易鎖定會員。一般兌換只允許 member，管理員不能當買方|
|offer(skuId)|真實上架資格、固定實體商品、ambient、policyVersion、deliveryCodes、stock、perOrderLimit、開始／結束 UTC 或 null、限購單位／scope／上限、pointsEach、offer/family/sku 版本及 specDigest；每個資格須驗證公開 catalog 關聯，不能只查 products.status|
|usage(ownerId,skuId)|從已提交 sidecar 計 requests/units，含取消單，不隨 offer 版本重設|
|address(ownerId,addressId)|只可讀自己的地址，回 `{version,destination}`；寫入時重新鎖定及驗證版本|
|availablePoints(ownerId,at)|以既有 lots／ledger／allocations 核對後的可用餘額；不能只信任快取，排除未生效、過期、voided 點數|
|createOrder(record)|建立 orders、order_items 的完整 SKU／原價／會員價／點數快照及新 sidecar，回 order ID 字串；運費為 orders 現金總額、商品金額零，禁止走現金商品累點|
|debitPoints(input)、attachDebit(orderId,txnId)|以帳戶鎖執行現有 FEFO 扣點、ledger／allocations／快取一致寫入；回 `{points,txnId}`，只接受本次新扣點，不能把模糊重播當成功；sidecar FK 於提交前齊備|
|takeStock(skuId,quantity)、returnStock(skuId,quantity)|以 SKU stock/version CAS 更新唯一庫存，takeStock 成功回 true；同步寫 sku_inventory_movements，還庫存只在本次取消成功執行一次|
|order(orderId)|鎖定 orders／redemption／sidecar，回 `{orderId,ownerId,envelope,state,version}` 並核對跨表快照、金額、狀態；新單缺關聯必須拒絕|
|insertReceipt、receipt、insertShipment|receipt 每單唯一且不可變；shipment 每單唯一，保留既有出貨版本驗證、物流欄位及 UTC 時間規則|
|cancellation(orderId)|查詢不可變取消主檔，含 reason、restoredPoints、expiredPoints、at；未取消回 null，已取消缺主檔屬資料異常|
|cancellationInputs(orderId)|從該單原 debit allocations 讀原批次並鎖定，回 allocations、lots、debtPoints；每 lot 必須明確回 voidedAt 及 sourceReversed，未知不能當 false|
|restorePoints(order,plan,at)|同一交易逐批次寫新 reversal（負 allocation），已到期另寫 cancellation 專屬 expire（正 allocation）；保留原 lot 數量與效期、核對 ledger／快取；冪等 key 含取消單及 lot，不重用 expireLot 的一次性 key|
|insertCancellation(orderId,detail)|每單唯一，保存原 debit／lot／新 ledger 之可稽核對應；不得僅保存摘要而缺帳本關聯|
|updateOrder(id,expectedVersion,next,version,at)|CAS 成功回 true，同步 orders、sidecar 及 redemption payment 投影；不能單獨更新其中一表|
|audit(record)|寫 append-only 管理或會員操作稽核。既有 commerce_admin_audit.actor_id 只表達 actor，需明確標 action／角色；禁止修改／刪除歷史紀錄|

## 尚未完成、不能由離線 PASS 代替的項目

1. [DB 契約草案](phase4-points-mall-db-contract.md) 與 032 模板的實際 schema 型別、鎖序、權限、MySQL 語法與 migration 審閱；正式目標及 schema 審查設定仍未建立，不能只用回傳 true 的 callback 或 memory fixture 當作正式 fallback。
2. API factory 的正式掛載與 MySQL store 注入，以及核款／出貨／會員取消的真實提交與 UNKNOWN 復原 UI。配送報價頁與管理核對草稿頁已實作但預設關閉；既有免運頁面及 API 不自動切換新規則，避免 UI 顯示新政策但交易仍寫舊 free/0。管理員沒有新增代會員取消的權限。
3. 來源已退款／voided／帳戶有 debt 的取消算法與運費退款核定程序。這些分支目前明確拒絕，不能宣稱所有訂單皆可取消或退款已完成。
4. 獨立測試主機上的真實 MySQL、併發、故障恢復及正式開放驗收。未啟動網站、Worker、Migration 或外部通知。
