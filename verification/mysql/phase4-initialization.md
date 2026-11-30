# 新網站初始化：管理員、商品、圖片、LINE 與點數

所有流程均為設計，未連正式系統、未建立帳號／資料、未呼叫 LINE、Email 或付款服務。

## 1. 首位管理員與會員系統

新 baseline 的 `users.role` 預設為 `user`，沒有管理員 seed 或安全 bootstrap CLI。一般 `/api/register` 是經 email 驗證後建立 active user；註冊資料本身不應可設定 `role=admin`。故首次管理員初始化是**明確上線前缺件**，不能假定「先註冊再直接改 SQL」已經安全可用。

建議另外設計一次性 admin bootstrap 工具，執行前置條件為新 DB 身份／server_uuid／schema hash 核對、無既有 admin 且只在維護網路可達。由公司指定的人以新站個人信箱先完成註冊／驗證，再由工具按 DB `email_canonical` 精確匹配該一名 user、鎖定並提升角色；工具不接受任意 user ID、密碼或HTTP公開參數，保存操作者／target hash／結果 audit，重跑 fail closed。工具只寫新 DB 並即時撤銷自己；不可把 admin 密碼／帳號加入 release、SQL seed 或公開日誌。以獨立 code review、合成資料測過 race、錯DB／已有admin／duplicate case 後才可採用。此工具**尚不存在**，不在本輪建立或執行。

admin 通過登入、logout、CSRF、cookie Secure／SameSite、最小權限與帳號復原後，才開內部商品整理。新 member registration 使用受控mail sink驗證；現有驗證碼存在auth router的 process Map，不適用多程序無狀態假設。首發 PM2 建議單程序 fork 並設有界重啟；擴成cluster／多host前須將challenge移入共享DB或其他具過期／單次語義儲存，並重做測試。開新DB後使用全新 JWT_SECRET 與 quote key，禁止跨站共用舊site cookie／secret。

正式 .env／Secret 管理清單（名稱與目的，不含值）：

|群組|設定名稱／用途|開放條件|
|---|---|---|
|程序|NODE_ENV、PORT、TZ|production；唯一批准的backend listener；明確UTC或經驗證DB時間策略|
|DB|DB_HOST、DB_PORT、DB_NAME、DB_USER、DB_PASSWORD|只能指新DB；獨立最小權限；遠端連線另需經驗證TLS CA|
|會員session|JWT_SECRET|新產生、足夠熵、不得沿用舊站；同origin切換先使舊token失效|
|Cookie／來源|FRONTEND_URL、CORS origin／CSRF／proxy設定|僅核准正式自訂網域；目前server CORS固定清單須確認涵蓋新origin|
|圖片|UPLOAD_ROOT、服務UID／GID、Nginx讀取權限|全新獨立目錄；SKU `.sku-private` 不public alias；容量／備份監控|
|信件|MAIL_DISABLED=false、MAIL_HOST／PORT／USER／PASS／MAIL_FROM(_NAME)|只有在email路由、寄件網域、收件策略及退信監控驗收後提供；新provider secret|
|會員強化|MEMBER_SECURITY_ENABLED、MEMBER_PROFILE／ADDRESSES／EMAIL_CHANGE flags與密鑰|依route rollout；MAIL_DISABLED時不要啟用依賴寄信的驗證／復原功能|
|SKU|SKU_PROD_* scopes、SKU_PROD_APPROVAL_FILE、SKU_PROD_QUOTE_KEY_FILE|每個flag依賴與approval target逐項確認；public read/admin/cart/quote/checkout分階段，不全數一起開；approval檔權限／expiry／備援告警|
|點數|POINTS_ENABLED、POINTS_MALL_ENABLED、POINTS_REDEMPTION_ENABLED、POINTS_LIFECYCLE_ENABLED及新policy version|全部關閉，直到獨立政策決議、正式實作及候選驗收完成|
|LINE Login|LINE_BINDING_ENABLED、LINE_LOGIN_CHANNEL_ID／SECRET、LINE_CALLBACK_URL、LINE_SITE_URL|測試Console與正式channel分開；先完成channel URL／https／cookie／公開origin驗證，再經批准逐項開binding|
|LINE Messaging worker|LINE_MESSAGING_CHANNEL_SECRET／ACCESS_TOKEN、LINE_BOT_USER_ID、LINE_OFFICIAL_*、LINE_SENDER_MODE、LINE_DB_RESERVATION、LINE_RESERVATION_STRATEGY、LINE_DB_TLS_CA_FILE|推播worker獨立封裝、帳號grants／server_uuid／friendship／outbox測試；預設disabled；Login channel secret與Messaging token不是同一secret|
|支付／外部通知|本系統沒有已確認之卡片支付provider Secret|目前只有轉帳申報／管理員確認及貨到付款設定；不填虛構付款secret，也不假裝已有金流整合|

透過主機 secret manager／root-only 環境檔或 PM2 ecosystem 的安全env注入；檔案權限／owner及備份時加密需稽核。不能以 repo `.env.example` 作正式密碼，不能在報告回印值。

## 2. 重新建立商品與圖片

在管理員／分類／圖片／DB gates通過後，商品負責人按新站catalog重新建立：

1. 先建立 business division（beauty／food／agriculture）、group、category；確定 slug、nav及公開狀態。
2. 選產品與內容負責人確認正式名稱／標示／description／禁忌／保存／使用方法／商品類型及售後／物流流程。不要從舊資料庫複製；可依公司原始商品／圖片來源人工上傳，來源權利、目前版本與錯誤內容由公司確認。
3. 上傳商品主圖及SKU圖：靜態PNG／JPEG／WebP；核對手機／桌面尺寸、方向旋轉、透明度／顏色、5MiB輸入與重新編碼限制、hash與不含path traversal的產生名稱。SKU資產staged時不得公開；attach Family 後由授權reader讀取。
4. 分別設定regular price、member price、庫存／初始stock movement、SKU code／label/options、fulfillment及公開channel；核對 member ≤ regular、單位／規格、庫存數，管理員覆核後才active。
5. 隨機抽 SKU：公開圖片GET為200且內容格式／尺寸正確；未登入不可讀尚未attach／private資產；不存在ID／猜路徑／受限角色為404／403；Nginx只serves一般public uploads，不能讀同層`.sku-private`。
6. 以新會員及guest在桌機／手機看Family、variant圖、會員價、購物車、Quote／結帳及訂單快照；比較DB、畫面與合成receipt。移除／替換圖片須確認attach DB交易及失敗清理，不刪其他商品共用舊asset。
7. 建立商品／圖片「已重建清單」與公司內容owner複核；缺圖／缺文案商品保持draft／inactive，不以零價格或錯誤mock圖公開。

要求工具輸出商品敏感資料或原圖，不在一般部署報告外流；本輪不讀取現有主機/uploads中的商品資料。磁碟、備份及回滾也需包含新上傳圖片，不能只回復DB。

## 3. LINE 與通知的分階段初始化

資料從空開始，沒有import舊line_bindings。正式Line Login channel及Messaging API bot/channel由公司指定管理員控管；兩者使用不同credential。嚴格使用 HTTPS callback `https://<核准API host>/api/line/callback` 與 site origin `https://<核准Frontend origin>/`，在provider console逐字匹配。正式上線前以channel驗證環境做 authorization code、state/session、nonce、PKCE、aud/iss/expiry及friendship；endpoint不接受任意Host／origin。

正式步驟：先部署含Webhook raw body signature驗證、`line_bindings`／consent／`line_webhook_receipts` schema的API；外部Webhook URL先開monitor／mock驗收再於console設定；從LINE平台驗送達簽章、destination、duplicate redelivery與時序；先允許會員自行opt-in binding但將push worker保持disabled，或公司決定將LINE全留待後續；對每種Webhook event指定回200／retry策略，不能在DB不可用時假ack掉事件。之後另批准outbox worker，再核對專用帳戶schema／grants／TLS／server UUID、friendship、DB reservations與只處理activation timestamp之後的新事件，分小量內部測試。任何真實訊息測試需事先取得測試帳號、內容、收件者及send窗口授權。

解除／opt-out須保留line_binding_audit；同意版本及時間可查；unfollow會取消尚未執行事件，已inflight/uncertain需依現行reservation政策查核，不能另發補償訊息。provider redelivery透過event receipt去重。Callback、Webhook與通知三個開關及console URL要同步記錄／review，切換時不可把舊channel的會員關係映射到新ID。

驗收只使用合成fake subject／簽章和stub identity／mock sender。Production readiness測試須保證無真 token、secret、provider DNS/API出口。正式channel設定、LINE API真實推播、真實callback console異動都需要單獨授權，沒有因部署決策自動包含。

## 4. 點數正式啟用後續

按批准policy在DB建立新規則／版本需確定 earn base、折扣／退貨處理、grant event、maturity／minimum、expires、部分refund／cancel reversal、debt、有效點數展示、會員通知與受理申訴。只有「每整元1點」已定案；折抵價值未定，必須確保UI/API不表示可折現，也不能開mall／redemption/lifecycle造成不可逆effects。

目前 Phase 3 `points_earn_policy` 加單快照路徑只有NODE_ENV=test＋TEST_APPROVED可用，production會拒絕VERSION。部署新版即使現金訂單從零開始，若點數延後啟用，新站已下的訂單也須決定不回溯或另選生效點，設置grant/backfill boundary；這是新單cutover政策，不是舊站遷移。點數實作／旗標／候選及驗收另立Phase 5；本輪不啟用。

## 5. LINE／點數初始狀態矩陣

|功能|新庫初始狀態|上線前最低決策／檢查|
|---|---|---|
|LINE binding|disabled|callback origin、channel、consent文案、資料保留、解除策略、PCI/個資窗口|
|LINE push|mock／disabled|正式worker封裝、DB grants/TLS、sender journal、重送與inflight unknown；真訊息批准|
|Earn points|disabled；production新版policy未實作|批准核發規則、已完成正式P1 transaction設計與測試後另建candidate|
|Points UI/API|disabled／明確不可用|不可宣稱會員可累點或折抵；cash首發通過不自動打開|
|Points mall/redemption/lifecycle|disabled|折抵價值、期限、核發／撤點政策與SKU limit DB整合全部驗收後才可談啟用|
