# cosmetic_v2 正式部署前檢查清單（baseline-8：正式庫以 baseline-7 建立，再增量執行 052）

對象：負責 Ubuntu 部署的你與本機 DBA。每一項都要有「誰確認、何時、證據檔」才算完成。
任何一項未完成：不部署、不啟用正式商城。
現有線上資料皆為測試資料，首發直接以全新 `cosmetic_v2` 上線，**不遷移、不保留舊資料**；舊 `cosmetic` 僅在切換穩定前保留為程式回退點（見 F）。

部署路徑：開發 repo（本 repo）→ 已審查 commit → 正式 repo `chiuhsiaohsuan/cosmetic_web_pages`（本機 `C:\Users\user\Desktop\網頁\cosmetic`）→ 公司 Ubuntu 建置後端與資料庫。

## 上線阻擋項目（2026-11-30 整理）

以下 6 項任一未完成，就無法進入 H 節的維護窗口。建議先處理前兩項，它們最可能拖到時程。完成狀態同步記在交接文件的「上線阻擋項目」表。

| 項目 | 負責 | 為什麼會卡住 | 詳見 |
| --- | --- | --- | --- |
| Cloudflare Tunnel 與維護白名單（進行中：前置工程 11/30 完成，Tunnel 已改經 Nginx 8081、Port 80／3000 已隔離；待維護窗口正式驗收） | 主機管理者 | 白名單失效時，維護窗口無法進行 | G 節「API 流量路徑」 |
| 2026、2027 年日曆簽核（已完成：2026-12-01 簽核通過；資料庫匯入在維護窗口內執行） | 網站負責人 | 沒有核准的日曆，點數商城兌換開不起來，而兌換必須首發就開放 | D 節 |
| 正式匯款資訊、SMTP 寄件帳號（已完成：2026-12-01 資料已提供，SMTP 使用 Brevo、測試信已收到；維護窗口內寫入環境檔） | 公司 | 缺任一項，後端會拒絕開啟商城 | C 節 |
| LINE Login channel、Messaging API、LIFF app、圖文選單（已完成：2026-12-01 資料已提供並通過格式檢查；secret 另行交付，維護窗口內寫入環境檔） | 公司（LINE 管理者） | LINE 會員專區與綁定決定首發就要 | C 節「LINE 會員專區」 |
| 建立 `cosmetic_v2`（010→051），900／901 驗證通過（已完成：2026-12-01 以 baseline-7 建立，900／901 全部符合） | DBA | 新版沒有資料庫無法啟動 | B 節 |
| 新目錄安裝 release、環境檔、金鑰檔、PM2 兩個程序（已完成準備：2026-12-01 Step 2 `CONFIG_OK`、worker `check_ok`；PM2 啟動與切換在維護窗口） | 主機管理者 | 同上 | C、G 節 |

## A. 建置包與演練

- [ ] Windows rehearsal4（`.tmp/cosmetic_e2e_v2b4_rehearsal/build-and-verify-b4.ps1`）6 步全 PASS，留存 `evidence-b4-*.json`。
- [ ] rehearsal4 最小 smoke test S1 PASS（README 所列；S2 視核准）。
- [x] **演練站整輪驗收（2026-12-01，網站負責人）：** 開發電腦的演練站（`tools/rehearsal`：baseline-7、PM2 `NODE_ENV=production`、release 前端、Mailpit）依 H 節第 6 步的端到端清單逐項測試，全部通過：註冊與登入、商品購買到出貨、取消與退款、點數兌換與返點、療程預約、worker 逾期自動取消、權限隔離。驗收期間修正出貨提示用詞（`82ae027`）。
      - 演練站沒有 LINE，也不能用手機連線，所以 LINE 綁定、LIFF 與手機實機項目仍要在維護窗口內於正式網域驗收（H 節第 6 步）；正式網域上的整份清單也要在窗口內重新驗一次。
- [ ] Ubuntu 上傳的 `backend/schema/cosmetic_v2/` 逐檔 `sha256sum` 與 MANIFEST 相同
      （010 `c5a844c9…19fb8`、020 `9541d930…fd83`、030 `e112a5f0…a5fa`、035 `990b34c4…fc26`、040 `f7b30448…7c0b`、050 `6c4311f9…e8e7`、051 `f41e396c…dd65`、900 `51fda526…a702`、901 `bfd378a2…d6a0`、MANIFEST `371257ce…ffa41d`）。
- [ ] 部署的程式碼來自已審查、已 commit 的版本：以 `fix/phase4-npm-security` 同步當下的最新 commit 為候選版本，同步前確認 `git status` 沒有未 commit 變更（2026-11-27 起工作樹已無未 commit 變更）。
- [ ] 同一候選 commit 同步至正式 repo `cosmetic_web_pages`：記錄開發 repo commit hash 與正式 repo commit hash 的對應；不帶入 `.env`、`.tmp/`、測試資料匯出、UAT 設定。須包含日曆原始檔 `backend/data/points-mall-calendars/` 與 `backend/tools/points-mall-calendar-init.cjs`（點數商城需要）。
- [ ] 前端正式建置一律使用 `npm run build`（預設 `production` 設定，入口 `main.release.ts`，API 指向 `https://api.chengyi-group.com.tw`）；不使用 `release-local`／`feature-local`／`demo`／`https-test`。
- [ ] 建庫只用 `backend/schema/cosmetic_v2/`（baseline-7，89 tables；依 MANIFEST order 執行 010→051）；**不使用** `backend/schema/fresh-install-001.sql`（2026-11-06 舊空庫方案，48 tables）。
- [x] Linux 非正式隔離驗證（Windows 測試不能替代，`UBUNTU_DEPLOYMENT.md` 記錄為 NOT TESTED）：核對 `uname -m`、glibc、Node／npm 版本後 `npm ci --include=optional` 與 `npm ci --prefix backend --omit=dev --include=optional`（不可複製 Windows `node_modules`）；Sharp PNG／JPEG／WebP 編解碼；以服務帳號權限實測上傳讀寫（禁止 777）。
      → 2026-11-26 開發筆電 Docker（ubuntu:26.04、glibc 2.43、Node 24.18.0／npm 11.16.0）演練 PASS，見 `verification/linux-rehearsal-20261126/`；2026-12-01 已在正式主機執行（Step 2：`npm ci`、Sharp 三種格式、服務帳號上傳讀寫皆通過）。
- [ ] 正式 CORS 來源與實際前端網域一致，並以實際網域驗證 LIFF 預約 preflight（`X-Booking-Client`、`X-Line-Id-Token`）。
      → 2026-11-26 確認：正式網址只有 `https://chengyi-group.com.tw`（Firebase Hosting；http 會 301 導向 https）。`www.chengyi-group.com.tw` 沒有 DNS 紀錄，因此 CORS **不加 www**。程式中的 canonical、sitemap、robots.txt、隱私權政策也都只用不含 www 的網址。若日後要讓 www 可用，應在 Firebase 設成「導向」不含 www 的網址，CORS 仍不需更動。

## B. Ubuntu MySQL 建置權限（root@localhost，本機 DBA 執行；不擴充 chengyi）

**操作程序（Step 1，2026-12-01 定稿；逐步指令與預期結果見交接文件「Step 1｜cosmetic_v2 建庫操作步驟」）：**
1. 1-0 在新目錄 `/home/chengyi/cosmetic_v2_release` 取得 `release/v2`（舊目錄不動），以 MANIFEST 核對 9 個檔案 SHA-256 全部相符。
2. 1-1 唯讀事前檢查：版本、`@@server_uuid`、`bind_address`、`log_bin`／`log_bin_trust_function_creators`，且 `cosmetic_v2` 與三個帳號都不存在。
3. 1-2 先建立環境檔 `/home/chengyi/cosmetic-secrets/cosmetic-v2.env`（目錄 0700、檔案 0600），作為 040 密碼唯一的落腳處。
4. 1-3 以 `sudo mysql` 依序執行 010→035；迴圈在第一個失敗的檔案停止並顯示錯誤（不使用 `set -e`，以免中斷 SSH 連線）。**標準輸出一律丟棄（`> /dev/null`），只把錯誤寫入 `build.log`**：baseline-7 的 010 會印出 definer 的隨機密碼（帳號已鎖定、不能登入），不可寫進紀錄。
5. 1-4 執行 040：兩組 RANDOM PASSWORD 只顯示一次，立即寫入環境檔的 `DB_PASSWORD`（`cosmetic_v2_app`）與 `POINTS_MALL_CHECKOUT_DB_PASSWORD`（`cosmetic_v2_mall`），再 `clear`；此步輸出不導向檔案或 `tee`。
6. 1-5 執行 050、051；1-6 執行 900（root）與 901（`cosmetic_v2_app@127.0.0.1` 走 TCP），並確認以 socket／`localhost` 登入被拒（`ERROR 1045`）。
7. 1-7 證據（`build.log`、900／901 輸出、`SHA256SUMS`）保存在 `~/cosmetic_v2_build/`（0700）；回報時不得包含密碼或環境檔內容。
8. 中途失敗：先停止回報，不自行重跑。確認要重來時，清除範圍只限 `DROP DATABASE cosmetic_v2` 與 `DROP USER` 三個新帳號，並清空環境檔中的兩組密碼；絕不可對 `cosmetic`／`chengyi` 執行 DROP。

- [x] **正式 MySQL 啟用 `validate_password`（2026-12-01 首次建庫時發現）：** baseline-6 的 010 以無密碼的 `CREATE USER … ACCOUNT LOCK` 建立 definer，被拒絕（`ERROR 1819 at line 5`），而第 4 行 `CREATE DATABASE cosmetic_v2` 已執行，留下一個空的 `cosmetic_v2`。baseline-7 改為 `IDENTIFIED BY RANDOM PASSWORD ACCOUNT LOCK`；已在 mysql:8.4.13＋`component_validate_password`（MEDIUM）重現原錯誤並驗證修正後 010→051、900、901 全部通過。不更改主機的密碼政策。
      - 重跑前的清理：確認殘留的 `cosmetic_v2` 沒有任何資料表後，只執行 `DROP DATABASE cosmetic_v2;`（三個帳號都未建立，不需 DROP USER）；再從 1-0 以 baseline-7 重新核對雜湊。
- [x] 識別：`@@server_uuid = 79d759e3-84d7-11f1-9681-000c29897e75`、MySQL 8.4.13、`bind_address = 127.0.0.1`（不開放 3306、不改防火牆）。
- [x] 目標不存在：`cosmetic_v2` Schema、`cosmetic_v2_definer/mall/app` 帳號皆不存在；存在即 STOP。
- [x] root 具備 CREATE、CREATE USER、CREATE VIEW、CREATE ROUTINE、TRIGGER、GRANT OPTION、SET_ANY_DEFINER（觸發器／View／函式使用其他 DEFINER）。
- [x] Binary logging：`log_bin = ON`、`log_bin_trust_function_creators = OFF` → 035 的 `CREATE FUNCTION` 需要 root 具 SUPER（已宣告 `READS SQL DATA`）。不更改這兩個系統變數。
- [x] DEFINER `cosmetic_v2_definer@localhost` 為 ACCOUNT LOCK；`cosmetic_v2_mall`／`cosmetic_v2_app` 為 `@127.0.0.1`、RANDOM PASSWORD（只顯示一次，私下保存，不貼到對話或檔案）。**2026-12-01 決定維持 MySQL 產生的隨機密碼，不改為自訂**（只供程式使用，存在環境檔中；自訂密碼也不可寫進公開 repo 的 040）。`root` 維持以 `sudo mysql` 登入，不另設密碼。
- [x] 建置後執行 900（root）與 901（以 `cosmetic_v2_app` 執行）：tables 89、fk 182、checks 109（含 050、051）、triggers 55、views 1、routines 1、auditView 2、rows 0；站台帳號 auditRows 2，SHOW GRANTS 無 TRIGGER/EXECUTE/DDL/GRANT OPTION。
- [x] 三個鎖定讀取 GRANT 已存在且精確：`order_items UPDATE(id)`、`commerce_refund_items UPDATE(refund_id)`、`service_schedule_resources UPDATE`。
- [x] 050（root 執行）：建立 `shipping_methods`，站台帳號 SELECT/INSERT/UPDATE、商城帳號 SELECT。
- [x] 051（root 執行，接在 050 之後）：混合結帳。建立 `points_mall_order_links`（商城帳號 SELECT/INSERT、站台帳號 SELECT），兌換單新增 `linked_hold`／`linked_released` 狀態（同名 CHECK 置換）。執行後 900 須為 tables 89、fk 182、checks 109。
- [ ] **052 合併匯款（2026-12-03 新增，baseline-8；正式庫已於 12-01 以 baseline-7 建好，故為增量升級）：** 新增 `order_payment_groups`，只記錄同一次購物車結帳建立的訂單（商品訂單、各療程訂單、尚待付運費的點數兌換單）共用一筆匯款；不更動任何既有資料表。兌換單的運費仍走點數商城原本的申報與核帳（含營業日曆期限與扣點），由前台／後台在同一次操作中代為送出。站台帳號只有 SELECT, INSERT（不可 UPDATE／DELETE，也不可鎖定讀取），商城帳號無權限。
      - **時機：** 在主機部署含合併匯款的後端（`git pull` + `pm2 restart`）**之前**執行。後端若先上，訂單照樣成立，只是合併匯款會失敗並提示顧客分別匯款；舊版後端不會用到這張表。
      - **指令（root，socket）：** 先核對雜湊 `sha256sum backend/schema/cosmetic_v2/052-payment-groups.sql` = `62517374fbf4f1feaf29753829d60a5836439b0b027ad2535292ebaf692eac27`，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/052-payment-groups.sql`。
      - **驗證：** 900 = tables 90、fk 184、checks 110（其餘不變：triggers 55、views 1、routines 1、auditView 2）；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 多一行 `GRANT SELECT, INSERT ON cosmetic_v2.order_payment_groups`。
      - **回退：** 表內只有合併關係、沒有金額或狀態，必要時可在沒有資料時 `DROP TABLE cosmetic_v2.order_payment_groups;`（後端會自動視為沒有合併匯款）。
      - **演練站已驗證（2026-12-03）：** 套用後 900 = 90／184／110；購物車同時買商品（#9，NT$ 870）與療程（#10，NT$ 1,600）→ 一次結帳建立合併匯款 #9 → 會員申報一次 NT$ 2,470 → 後台「確認整筆收款」一次 → 兩張皆「已付款／已成立」，療程開放預約。另驗證「只換點數商品（郵局運費 NT$ 80）＋療程（NT$ 1,600）」：合併匯款 #11 → 會員申報一次 NT$ 1,680（含匯款時間）→ 後台確認一次 → 兌換單運費核帳完成並扣點（`paid`），療程已付款可預約，兩筆申報同為末五碼 24680。
- [ ] **053 事業部副標（2026-12-04 新增，baseline-9，增量升級）：** `business_divisions` 新增兩個可空欄位 `eyebrow`（英文小標，60 字）、`intro`（副標，200 字），改在後台「商品分類 › 編輯事業部」編輯；既有的美妝／食品／生技三筆會填入目前前台顯示的文字，所以畫面不會變。沒有新增資料表、外鍵、check 或權限（站台帳號原本就能 UPDATE 這張表）。
      - **時機：** 在主機部署含副標功能的後端**之前**執行。後端若先上也不會壞：前後台照常運作，只是不顯示副標，在後台儲存副標會提示「資料庫尚未套用 053」。
      - **指令（root，socket）：** 先核對雜湊 `sha256sum backend/schema/cosmetic_v2/053-division-copy.sql` = `5280434e136d3a443b61465a07d5733c45f42e60941a2dcbf2aca9860a4f0491`，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/053-division-copy.sql`。
      - **驗證：** 900 仍為 tables 90、fk 184、checks 110；`sudo mysql -e "SELECT code,eyebrow,intro FROM cosmetic_v2.business_divisions"` 美妝／食品／生技三筆有文字，療程為 NULL。
      - **回退：** 不需要回退；舊版後端不讀這兩個欄位。若一定要移除：`ALTER TABLE cosmetic_v2.business_divisions DROP COLUMN intro, DROP COLUMN eyebrow;`。
      - **演練站已驗證（2026-12-04）：** 套用後 900 = 90／184／110；後台把美妝的副標改成其他文字並儲存 → 前台 /products/beauty 立即顯示新副標 → 改回原文也正常。
- [ ] **054 行銷活動（2026-12-06 新增，baseline-10，增量升級）：** 新增 `promotions`（活動本身：類型、適用對象〔所有人 / 會員限定〕、折數、滿額門檻、贈點、前台顯示文字、期間、啟用）、`promotion_targets`（打折的適用事業部 / 分類 / 商品）、`promotion_sku_prices`（特價規格與價格）三張表。活動只停用、不刪除；編輯時會整批替換適用範圍與特價清單。權限：站台帳號 promotions 可 SELECT / INSERT / UPDATE，兩張清單可 SELECT / INSERT / DELETE；商城帳號不使用。**第 1 階段只有後台管理與預覽，結帳與前台尚未讀取活動。**
      - **時機：** 在主機部署含「行銷活動」後台的後端**之前**執行。後端若先上也不會壞：其他功能照常，只有後台「行銷活動」頁顯示「資料庫尚未套用 054（行銷活動）」。
      - **指令（root，socket）：** 先核對雜湊 `echo "94e200a815a7e32b188f6085568223eb90c0ff2ee1aa524243b62caa548d3bb3  backend/schema/cosmetic_v2/054-promotions.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/054-promotions.sql`。
      - **驗證：** 900 為 tables 93、fk 187、checks 114；`sudo mysql -e "SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'" | grep promotion` 應有三行（promotions：SELECT, INSERT, UPDATE；promotion_targets、promotion_sku_prices：SELECT, INSERT, DELETE）。
      - **回退：** 舊版後端不讀這三張表，不需要回退。若一定要移除（會刪掉已建立的活動）：`DROP TABLE cosmetic_v2.promotion_sku_prices, cosmetic_v2.promotion_targets, cosmetic_v2.promotions;`。
      - **演練站已驗證（2026-12-06）：** 套用後 tables 93、fk 187、checks 114；CHECK 擋下缺折數的打折、缺門檻或缺優惠內容的滿額、贈點與倍數同時設定、非會員限定的贈點、非全館的滿額、結束早於開始；後台建立四種活動、修改（版本衝突回 409、不能改類型）、停用、預覽（精華液分類 85 折：880 → 748、1,280 → 1,088），療程規格與療程事業部會被拒絕。
- [ ] **055 活動價訂單（2026-12-06 新增，baseline-11，增量升級）：** `order_items` 原本的 CHECK（`chk_sku_order_snapshot`）規定單價只能等於原價或會員價快照，用活動價下單會被資料庫拒絕。055 以同名重建這條 CHECK，只多允許價格依據 `promotion`（單價大於 0 且低於原價快照），其餘條件一字未改。不新增資料表、外鍵或權限，CHECK 數量不變。
      - **時機：** 054 之後、在主機部署「結帳套用活動價」（行銷活動第 2 階段）的後端**之前**執行。若後端先上而 055 未執行，有活動進行中時含活動價的訂單會建立失敗（沒有活動時不受影響）。
      - **指令（root，socket）：** `echo "fb7c7f145b495ad3b34fdf05f0b43ce34a7afd8480000ea231b501fc4ef3f5e5  backend/schema/cosmetic_v2/055-promotion-price-basis.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/055-promotion-price-basis.sql`。
      - **驗證：** 900 仍為 tables 93、fk 187、checks 114；`sudo mysql -N -e "SELECT LOCATE('promotion',CHECK_CLAUSE)>0 FROM information_schema.check_constraints WHERE constraint_schema='cosmetic_v2' AND constraint_name='chk_sku_order_snapshot'"` 應為 1。
      - **回退：** 尚未有活動價訂單時，可用 020 中原本的條件重建同名 CHECK；已有活動價訂單後舊條件會不成立，不能回退（改為停用所有活動即可）。
      - **演練站已驗證（2026-12-06）：** 套用後 checks 114、條件含 promotion，既有訂單資料全部符合新條件。
- [ ] **056 前台展示（2026-12-06 新增，baseline-12，增量升級）：** 新增 `product_tags`（商品標籤：名稱、色調、排序、是否列入快速選購目錄）、`product_tag_items`（商品屬於哪些標籤）、`product_family_display_tags`（卡片上顯示的那一個標籤，必須是該商品的標籤之一）、`storefront_blocks`（公告列、側邊小卡片、快速選購自訂連結；連結只能是站內路徑或 https）。不涉及價格、庫存或訂單。權限：站台帳號 product_tags 可 SELECT / INSERT / UPDATE，兩張標籤清單可 SELECT / INSERT / DELETE，storefront_blocks 可 SELECT / INSERT / UPDATE / DELETE；商城帳號不使用。
      - **時機：** 在主機部署含「前台展示」的後端**之前**執行。後端若先上也不會壞：商品照常顯示（沒有標籤、沒有目錄），後台「前台展示」頁顯示「資料庫尚未套用 056」。
      - **指令（root，socket）：** `echo "56989bc330d699460ffe5917da6320d8d4137cc6669c3b3e13ae2a56974a6e70  backend/schema/cosmetic_v2/056-storefront-display.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/056-storefront-display.sql`。
      - **驗證：** 900 為 tables 97、fk 190、checks 118。
      - **回退：** 舊版後端不讀這四張表，不需要回退。若一定要移除（會刪掉標籤與小卡片）：`DROP TABLE cosmetic_v2.product_family_display_tags, cosmetic_v2.product_tag_items, cosmetic_v2.product_tags, cosmetic_v2.storefront_blocks;`。
      - **演練站已驗證（2026-12-06）：** 套用後 tables 97、fk 190、checks 118；拒絕沒有網址的目錄連結、javascript: 與 // 開頭的連結、顯示未勾選的標籤。
- [ ] **057 標籤顏色與樣式（2026-12-07 新增，baseline-13，增量升級）：** `product_tags.tone` 由 3 種顏色擴充為 10 種（綠、金、白底、墨黑、淺綠、玫瑰、粉霧、赭紅、霧藍、藕紫），並新增 `shape` 欄位（直式書籤 ribbon、橫式標牌 label、圓角標籤 pill、線框標籤 outline，預設 ribbon）。既有標籤保留原本顏色、樣式為直式書籤，前台外觀不變。不新增資料表、外鍵、CHECK 或權限。
      - **時機：** 056 之後、在主機部署含「標籤樣式」的後端**之前**執行。後端若先上也不會壞：前台暫不顯示標籤（商品照常），後台「前台展示」頁顯示「資料庫尚未套用 057」。
      - **指令（root，socket）：** `echo "20a5805cee83e1d10700cee347e848287f69ca18510d5b6c91eeb6dd92626ace  backend/schema/cosmetic_v2/057-tag-styles.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/057-tag-styles.sql`。
      - **驗證：** 900 仍為 tables 97、fk 190、checks 118；`sudo mysql -N -e "SELECT COLUMN_TYPE FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='product_tags' AND column_name='shape'"` 應顯示 `enum('ribbon','label','pill','outline')`。
      - **回退：** 舊版後端不讀 shape，不需要回退。若一定要回退，須先把新顏色改回 green / gold / neutral，再 `ALTER TABLE cosmetic_v2.product_tags DROP COLUMN shape, MODIFY tone enum('green','gold','neutral') NOT NULL DEFAULT 'green';`。
      - **演練站已驗證（2026-12-07）：** 套用後 tables 97、checks 118，既有兩個標籤保留原顏色並為直式書籤；四種樣式在商品列表（電腦、手機）與商品頁皆正確顯示；批次加上 / 移除標籤正常。
- [ ] **058 優惠組合（2026-12-07 新增，baseline-14，增量升級）：** 行銷活動新增兩種類型：「搭配優惠」`mix_match`（指定範圍任選 N 件，每組打折、折抵金額或固定價格擇一）與「組合價」`bundle`（指定規格與數量配成一組，以組合價販售）。`promotions` 新增 `min_quantity`、`set_price` 兩欄，`chk_promotions_kind_values` 以同名重建（原四種類型的規則一字未改，只附加新規則）；新增 `promotion_bundle_items`（+1 表、+2 FK、+1 CHECK），站台帳號 SELECT／INSERT／DELETE。訂單仍是一個規格一列、各自扣庫存；組合折扣分攤進各列的 `goods_paid_snapshot`，退款以折後實付計算。
      - **時機：** 057 之後、在主機部署含「優惠組合」的後端**之前**執行。後端若先上也不會壞：結帳與前台視為沒有優惠組合，其餘活動照常；只有後台「行銷活動」頁會顯示「資料庫尚未套用 058」，所以請先套用 058 再重啟。
      - **指令（root，socket）：** `echo "5c4d5440804c7d9aa3b0f25c0a5f93d86ade3b6da1be5f0140dee984c3489357  backend/schema/cosmetic_v2/058-combo-promotions.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/058-combo-promotions.sql`。
      - **驗證：** 900 為 tables 98、fk 192、checks 119；`sudo mysql -N -e "SELECT COLUMN_TYPE FROM information_schema.columns WHERE table_schema='cosmetic_v2' AND table_name='promotions' AND column_name='kind'"` 應包含 `'mix_match','bundle'`。
      - **回退：** 舊版後端不讀新類型與新欄位，不需要回退。若一定要回退，須先確認沒有 mix_match／bundle 活動（有的話不能刪，因訂單快照會引用），再刪除 `promotion_bundle_items`、以 054 的原條件重建 `chk_promotions_kind_values`、移除兩欄並把 `kind` 改回四種。
      - **演練站已驗證（2026-12-07）：** 套用後 tables 98、fk 192、checks 119，站台權限 99 表／67 可寫；CHECK 擋下「搭配優惠同時設兩種獎勵」「組合價設指定範圍」「打折活動帶組合價」三種錯誤資料。後台建立「玫瑰精華雙入組」（30ml＋50ml 組合價 1,900）與「精華任選 2 件 NT$ 1,500」；會員在商品頁按「整組加入購物車」，再加 2 件 30ml，購物車提示兩個優惠都已符合；報價為會員優惠 −270、組合價 −170、搭配優惠 −80、滿額 −100、免運，應付 3,300；成立訂單 #20，兩列實付 2,160／1,140（合計 3,300），各規格分別扣庫存。
- [ ] **059 選購指南自訂、小卡片圖示／圖片、搭配優惠依商品標籤（2026-12-07 新增，baseline-15，增量升級）：** `promotion_targets.target_type` 增加 `tag`（打折與搭配優惠可指定「帶有某商品標籤的商品」）；新增 `storefront_catalog_sections`（選購指南自訂區塊：精選標籤／某事業部的分類／自訂連結，可設預設展開或收合；+1 表、+1 FK、+1 CHECK）；`storefront_blocks` 新增 `icon`、`image_path`、`section_id`（+1 FK、+1 CHECK：圖示與圖片擇一、只有小卡片可帶、只有連結可指定區塊）。站台帳號對新表 SELECT／INSERT／UPDATE／DELETE。不涉及價格、庫存、訂單資料。
      - **時機：** 058 之後、重啟含本次功能的後端之前執行（可與 058 同一次維護）。後端若先上也不會壞：前台照常顯示公告、小卡片與自動目錄；只有後台「快速選購目錄」與小卡片圖示／圖片、打折或搭配優惠選標籤範圍時會提示「資料庫尚未套用 059」。
      - **指令（root，socket）：** `echo "e8221a3540b071ba40b286fca8311e578cde9aa40d7693d808b362c279b99beb  backend/schema/cosmetic_v2/059-storefront-guide.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/059-storefront-guide.sql`。
      - **上傳目錄：** 小卡片圖片存在 `UPLOAD_ROOT/storefront/`（第一次上傳時自動建立，權限同其他上傳目錄），不需另外設定。
      - **驗證：** 900 為 tables 99、fk 194、checks 121；站台權限 100 表／68 可寫。
      - **回退：** 舊版後端不讀新欄位與新表，不需要回退。若一定要回退：先刪除 `target_type='tag'` 的範圍列、把 `storefront_blocks` 的三欄清空後移除（連同 FK／CHECK），再刪除 `storefront_catalog_sections`，最後把 `target_type` 改回三種。
      - **演練站已驗證（2026-12-07）：** 套用後 tables 99、fk 194、checks 121，站台權限 100 表／68 可寫。後台建立「優惠組合」標籤並點選加到兩項商品（自動儲存，列上顯示「✓ 已儲存」，頁首提示 4 秒後消失）；「改為自訂目錄」建立精選／三個事業部／更多，調整排序、把事業部設為預設收合、新增「優惠組合」連結；小卡片設定「客服對話」圖示，另新增一張上傳圖片的卡片；以「優惠組合」標籤建立搭配優惠。前台選購指南依自訂順序顯示且可收合、小卡片顯示圖示與圖片、優惠組合頁的「去選購」連到該標籤商品；會員購物車 2 件 30ml 提示「已符合」，報價：原價 1,760、會員 −180、搭配優惠（標籤）−380、滿額 −100、免運，應付 1,100（測試時暫停演練站 #5、#6、#12 並調低組合價，測完已恢復）。
- [ ] **060 商品排序（置頂商品）（2026-12-08 新增，baseline-16，增量升級）：** 新增 `product_family_pins`（`family_id` 主鍵、`sort_order`；+1 表、+1 FK 至 `product_families`，無 CHECK）。前台「預設排序」先列置頂商品（依後台拖曳的順序），其餘商品照舊依上架時間新到舊。站台帳號 SELECT／INSERT／DELETE（後台每次整份替換，不需要 UPDATE）。不涉及價格、庫存、訂單資料。
      - **時機：** 059 之後、重啟含本次功能的後端之前執行（可與 058、059 同一次維護）。後端若先上也不會壞：前台照舊依上架時間排序；只有後台「前台展示 › 商品排序」會提示「資料庫尚未套用 060（商品排序）」。
      - **指令（root，socket）：** `echo "9694a7c65d70e3557e5d25879afa16fb06eb60326ad769b9204086c4c2a44119  backend/schema/cosmetic_v2/060-product-pins.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/060-product-pins.sql`。
      - **驗證：** 900 為 tables 100、fk 195、checks 121；站台權限 101 表／69 可寫。
      - **回退：** 舊版後端不讀這張表，不需要回退。若一定要回退：`DROP TABLE cosmetic_v2.product_family_pins`（只有排序資料，刪除後前台回到依上架時間排序）。
      - **演練站已驗證（2026-12-08）：** 套用後 tables 100、fk 195、checks 121，站台權限 101 表／69 可寫。
- [x] **061 綠界物流（2026-12-09 新增，baseline-17，增量升級）：** `shipping_methods` 加 `ecpay_subtype`（超商取貨只能是 UNIMARTC2C／FAMIC2C／HILIFEC2C，寄送到地址只能是 TCAT／POST；+1 CHECK）。新增 `order_logistics`（用綠界物流下單的訂單：收件人、門市或郵遞區號＋地址、物流單號與最新貨態；+1 FK、+2 CHECK）與 `order_logistics_events`（綠界貨態通知與查詢紀錄，同一物流單／代碼／時間只存一次；+1 FK）。站台帳號：`order_logistics` SELECT／INSERT／UPDATE，`order_logistics_events` SELECT／INSERT；點數商城帳號：`order_logistics` INSERT（單獨兌換的訂單在兌換時記錄收件人與門市）。付款方式不變（先匯款、收款後才建立物流單，不開放取貨付款）；不涉及價格、庫存、點數。
      - **正式主機執行結果：** 2026-12-09 套用 061（`order_logistics` 已存在），環境檔加入 `ECPAY_*`；先以綠界測試環境驗證（設定檢查 `ECPAY OK stage`，測試單 #4 建立物流單並出貨），2026-12-10 換成正式金鑰，設定檢查為 `ECPAY OK production`；正式主機目前為 release `912ce8e`。測試單 #4 的物流單建立於測試環境，在正式環境查不到，worker 每 6 小時補查會記一筆 `failed`，建立滿 45 天後不再補查；不需處理。
      - [ ] **尚待主機管理者：** 下方「維護模式例外」的 Nginx 設定。
      - **時機：** 060 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：配送方式照舊人工出貨，後台設定綠界物流時會提示「資料庫尚未更新（061）」。
      - **指令（root，socket）：** `echo "5b16c7ad21986327c321b818ef537a31c3ffa65f3146c7abe23ac810d0658e48  backend/schema/cosmetic_v2/061-ecpay-logistics.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/061-ecpay-logistics.sql`。
      - **驗證：** 900 為 tables 102、fk 197、checks 124；站台權限 103 表／71 可寫；點數商城帳號權限 53 表。
      - **環境檔（`cosmetic-v2.env`，0600）：** 依 `backend/deploy/production.env.template` 的「綠界物流」段落填入 `ECPAY_LOGISTICS_*` 與寄件人 `ECPAY_SENDER_*`（金鑰只放在主機環境檔，不進版本庫、不貼到對話）。先用 `ECPAY_LOGISTICS_ENV=stage` 搭配綠界公開測試商店驗證，再換成正式金鑰與 `production`。`TRUSTED_CARRIER_HOSTS` 加上 `www.hilife.com.tw`（萊爾富查件頁）。修改後 `pm2 restart cosmetic-api --update-env`。
      - **網路：** 綠界從 `postgate.ecpay.com.tw` 以 HTTPS 443 呼叫 `/api/logistics/ecpay/notify`（API 經 Cloudflare Tunnel 對外）。
      - **維護模式例外（主機管理者操作）：** 比照 `/api/line/webhook`，在 `cosmetic-api-tunnel` 的 Nginx 8081 server 區塊、`location /api/` **之前**加入 `location = /api/logistics/ecpay/notify { proxy_pass http://後端; }`（`proxy_pass` 與其他 proxy 設定照抄 LINE webhook 那一段），讓維護期間綠界的貨態通知照常進來；後端以 CheckMacValue 與 MerchantID 驗證，偽造的通知一律拒絕。只放行 notify：`/api/logistics/ecpay/map`、`map-reply` 是顧客瀏覽器使用的結帳頁面，維護期間本來就不對外。修改後 `sudo nginx -t` 通過再 `sudo systemctl reload nginx`；從非白名單網路以 `curl -s -X POST https://api.chengyi-group.com.tw/api/logistics/ecpay/notify` 應回 `0|CheckMacValue Error`（代表已到後端），而其他 `/api/` 路徑仍回 503。未加例外時，維護期間的通知會被擋，綠界會隔天重送，也可在訂單按「更新物流狀態」補抓。
      - **點數商城啟動檢查：** 綠界物流啟用且 061 已套用時，點數商城會確認自己的帳號有 `order_logistics` INSERT；缺少時兌換保持關閉，API 日誌顯示「points mall checkout stays closed: POINTS_PRODUCTION_SCHEMA_INCOMPLETE order_logistics INSERT (061)」。補上 061 最後一行的 GRANT 後重啟即可。
      - **排程查詢貨態：** `cosmetic-commerce-worker` 每 `ECPAY_REFRESH_HOURS` 小時（預設 6；0 = 關閉；僅在 `ECPAY_LOGISTICS_ENABLED=true` 時執行）向綠界查詢「45 天內建立、尚未送達或退回、12 小時沒有貨態通知」的物流單，每次最多 30 筆、連續失敗 3 次即停到下一輪，補抓漏收的通知。有查詢時 worker 日誌出現 `"logistics":{"checked":…,"changed":…,"failed":…}`；查詢失敗記為 `logisticsError`，不會讓 worker 停止。改環境檔後 `pm2 restart cosmetic-commerce-worker --update-env`。
      - **取件門市關轉：** 綠界通知門市關轉時，訂單顯示「請重新選擇取件門市」並通知會員（站內通知 `pickup_store_closed`／兌換單 `redemption_store_closed`）；不需要也不允許重新建立物流單。會員在訂單明細按「重新選擇門市」從超商地圖選新門市，系統隨即請綠界改送（7-ELEVEN、全家走綠界 API）；綠界不接受時保留會員的選擇，後台訂單顯示「向綠界更新取件門市」可再試。萊爾富沒有更新 API：請到綠界廠商後台更新取件門市，再在後台訂單按「已在綠界後台更新」。會員送出新門市的 `POST /api/orders/:id/logistics/store` 是舊訂單寫入入口關閉後唯一放行的路徑（僅限本人訂單、僅在門市關轉時）。
      - **批次出貨：** 後台「訂單管理」右上「綠界批次出貨」列出待建立物流單／已建立待寄件的訂單，可一次建立（最多 20 筆，郵局同一重量、黑貓同一尺寸）與依物流業者分開列印託運單。
      - **後台設定：** 後台「配送方式」逐一選擇「綠界物流」服務（例如 7-11 → 7-ELEVEN 交貨便、全家 → 全家店到店、黑貓 → 黑貓宅急便、郵局 → 中華郵政）。未選的配送方式維持人工出貨。
      - **回退：** 把環境檔的 `ECPAY_LOGISTICS_ENABLED` 改為 false 並重啟即回到人工出貨（已建立的物流單請到綠界後台處理）。舊版後端不讀新欄位與新表，不需要回退資料庫。
- [ ] **062 商品評論（2026-12-10 新增，baseline-18，增量升級）：** 新增 `product_reviews`（會員對買過的一般商品評論：每筆訂單的每項商品一則，1～5 星，心得選填 10～500 字，暱稱或匿名；心得狀態 待審核／已公開／已退回／已隱藏，退回與隱藏只能選五項公開理由之一（可加補充說明）；品牌回覆；+1 表、+3 FK 至 `product_families`、`orders`、`users`，+2 CHECK）。站台帳號 SELECT／INSERT／UPDATE；點數商城帳號無。不涉及價格、庫存、訂單、點數資料。
      - **範圍（2026-12-10 決定，參考 Amazon、Sephora、@cosme、Bazaarvoice 的做法）：** 只做一般商品（療程、點數商城不開放）；寫評論不送點數；顯示暱稱或「匿名」，標示「已購買」。**星等送出即計入平均，任何狀態都計入，審核不影響分數**；只有文字心得先審核後公開，退回或隱藏只能依「評論刊登規範」（`/review-policy`）的五項理由。只給星等不需審核。會員隨時可修改，改過的心得重新審核。管理員帳號不能評論。可評論的條件：本人的訂單、已出貨且未取消。審核結果以站內通知告知會員（不推 LINE）。
      - **時機：** 061 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：商品頁不顯示評論，會員訂單與後台「商品評論」會提示「資料庫尚未套用 062（商品評論）」。
      - **指令（root，socket）：** `echo "3cb7706aba67e1f53ad659dc5616739be525fd7fc636e987fe5cae87d9b5a52d  backend/schema/cosmetic_v2/062-product-reviews.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/062-product-reviews.sql`。
      - **驗證：** 900 為 tables 103、fk 200、checks 126；站台權限 104 表／72 可寫。
      - **回退：** 舊版後端不讀這張表，不需要回退。若一定要回退：`DROP TABLE cosmetic_v2.product_reviews`（會刪除所有評論）。
- [ ] **063 優惠券（2026-12-10 新增，baseline-19，增量升級）：** 新增 `coupons`（優惠代碼與會員優惠券的設定；+1 表、+3 CHECK）、`member_coupons`（發給會員的每一張券；+1 表、+3 FK 至 `coupons`、`users`、`orders`，+1 CHECK）、`coupon_redemptions`（訂單使用的優惠券，每筆訂單一張；+1 表、+4 FK，+1 CHECK）。站台帳號三表皆 SELECT／INSERT／UPDATE；點數商城帳號無。既有資料表、價格、庫存、點數不變。
      - **範圍（2026-12-10 決定）：** 兩種都做：顧客在結帳輸入的「優惠代碼」，以及發到會員「我的優惠券」的會員優惠券（生日券：生日月份〔台北時間〕自動發放，每人每年一張，改生日也不會多拿；首購券：自動發給還沒有訂單的會員〔含現有會員〕，限第一筆訂單；也可在後台輸入 Email 手動發放）。折扣：固定金額、打折（可設最多折抵）、免運費，皆可設最低消費。代碼可設「所有人（含訪客）」或「限會員」、總次數、每人次數（訪客以收件手機計算）。每筆訂單一張，在行銷活動之後折抵，只適用一般商品（療程、點數商城不適用）；折抵金額按比例分攤到各商品的實付金額，部分退款照常計算。**付款前取消（會員取消、後台取消、逾期未付款）退回優惠券；付款後取消或退貨不退回。** 發券以站內通知告知會員（不推 LINE）。
      - **時機：** 062 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：結帳輸入代碼會顯示「目前無法使用優惠券」，其餘結帳照常；「我的優惠券」為空；後台「優惠券」提示「資料庫尚未套用 063（優惠券）」。
      - **指令（root，socket）：** `echo "3d37624a97a1f9c4234d80f492d23950f0624d71b1769774d756cddecbf21e0e  backend/schema/cosmetic_v2/063-coupons.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/063-coupons.sql`。
      - **驗證：** 900 為 tables 106、fk 207、checks 131；站台權限 107 表／75 可寫。
      - **自動發券：** 由 `cosmetic-commerce-worker` 每 10 分鐘檢查一次（會員打開「我的優惠券」時也會立即補發）。上線後先在後台建立並啟用生日券／首購券才會開始發；同一期間各只能啟用一張。**首購券一啟用就會發給所有還沒有訂單的現有會員**，請確認面額與期限後再啟用。
      - **回退：** 舊版後端不讀這三張表，不需要回退資料庫；舊版結帳不提供優惠券。若一定要回退：依序 `DROP TABLE cosmetic_v2.coupon_redemptions, cosmetic_v2.member_coupons, cosmetic_v2.coupons`（會刪除所有優惠券與使用紀錄；已成立訂單的金額與快照不受影響）。
- [ ] **064 活動標籤與刪除（2026-12-11 新增，baseline-20，增量升級）：** `promotions` 與 `coupons` 各加 `campaign_tag`（後台用的活動標籤，例如「開幕慶」「聖誕優惠」，最多 20 字，前台不顯示、不影響價格）與 `deleted_at`（後台刪除：只能刪已停用的活動／優惠券；資料列保留給訂單與使用紀錄，只從後台清單隱藏），並各加一個 CHECK（`chk_promotions_deleted_off`、`chk_coupons_deleted_off`：已刪除的一定是停用，+2 CHECK）。已刪除的優惠代碼保留代碼，不能再用同一組代碼。無權限變更（站台帳號原本就有 UPDATE）。不涉及價格、庫存、訂單、點數資料。
      - **時機：** 063 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：後台清單照常顯示（沒有標籤），儲存標籤或按「刪除」時會提示「資料庫尚未套用 064（活動標籤）」。
      - **指令（root，socket）：** `echo "4ce7d3099a8017fb76fd630bbfc93a342a9c77b5be2de4ccd9baf5b8db601c2c  backend/schema/cosmetic_v2/064-campaign-tags.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/064-campaign-tags.sql`。
      - **驗證：** 900 為 tables 106、fk 207、checks 133；站台權限 107 表／75 可寫。
      - **回退：** 舊版後端不讀這兩個欄位，不需要回退（已刪除的列在舊版後台會重新出現，皆為停用）。若一定要回退：`ALTER TABLE cosmetic_v2.promotions DROP CHECK chk_promotions_deleted_off, DROP COLUMN deleted_at, DROP COLUMN campaign_tag;` 與 `ALTER TABLE cosmetic_v2.coupons DROP CHECK chk_coupons_deleted_off, DROP COLUMN deleted_at, DROP COLUMN campaign_tag;`。
- [ ] **065 分區搭配（2026-12-11 新增，baseline-21，增量升級）：** 搭配優惠可分成 2～3 區（例如「精華 1 件 + 乳霜 1 件 NT$ 1,500」），每區各有適用範圍（事業部／分類／商品／商品標籤）與件數，每組須從各區挑滿件數；同時屬於多區的商品由系統安排，讓顧客湊到最多組。新增 `promotion_zones`（各區件數，+1 表、+1 FK、+1 CHECK）與 `promotion_zone_targets`（各區範圍，+1 表、+1 FK）；站台帳號 SELECT／INSERT／DELETE，商城帳號無。不改既有資料表，不涉及庫存、訂單、點數資料。後端會同時把各區範圍合併寫入 `promotion_targets`、件數合計寫入 `min_quantity`，所以只讀 058 的程式仍看得到一個有效的搭配優惠。另外 `storefront_catalog_sections.source` 增加 `mixes`：選購指南可加一個「進行中的搭配優惠」區塊，標題由管理員自訂（例如「活動專區」）；「優惠組合」頁改為只列組合價。
      - **時機：** 064 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：既有搭配優惠照常計算，只有儲存「分區挑選」或新增「進行中的搭配優惠」目錄區塊時，會提示資料庫尚未套用 065。
      - **指令（root，socket）：** `echo "771e6d0188f20116833cfa1edd025dd0fe222c6c56f5af9192628e59cb7fae55  backend/schema/cosmetic_v2/065-mix-zones.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/065-mix-zones.sql`。
      - **驗證：** 900 為 tables 108、fk 209、checks 134；站台權限 109 表／77 可寫。
      - **回退（注意價格）：** 舊版後端不讀分區，會把分區搭配當成「從各區合併範圍任選 N 件」，可能多折。**回退後端前，先到後台把所有分區搭配停用。** 資料表可保留；若一定要移除：`DROP TABLE cosmetic_v2.promotion_zone_targets; DROP TABLE cosmetic_v2.promotion_zones;`（先刪 targets）。選購指南若已有「進行中的搭配優惠」區塊，回退後端前也請先刪除該區塊（舊版後端不認得這種區塊）；欄位可保留。
- [ ] **066 綠界金流（2026-12-15 新增，baseline-22，增量升級；第 1 階段：資料庫與後端）：** 待付款的訂單可改用綠界付款：信用卡一次付清、ATM 虛擬帳號、超商代碼。新增 `ecpay_payments`（每次線上付款一筆：自己的 MerchantTradeNo、金額、狀態 started／awaiting_payment／paid／failed、綠界交易編號與付款方式、ATM 帳號或超商代碼與繳費期限、卡號末四碼、是否為模擬付款、何時讓訂單變成已付款；+1 表、+2 FK、+1 CHECK）與 `ecpay_payment_events`（每一則驗證過的綠界通知、顧客返回與查詢結果，只增不改；+1 表、+1 FK、+1 CHECK）；站台帳號 ecpay_payments SELECT／INSERT／UPDATE、events SELECT／INSERT，商城帳號無。不改既有資料表：訂單的 `payment_method` 仍是 `bank_transfer`（代表先付款後出貨），付款方式記在新表。綠界確認付款（CheckMacValue 與金額都相符）後，訂單變成已付款的方式與後台「確認收款」相同（通知會員、療程開放預約、可建立物流單）。ATM／超商代碼取號後，訂單付款期限會延到綠界的繳費期限（只延不縮）。後台模擬付款（SimulatePaid=1）只在 stage 視為付款，正式環境只記錄不入帳。退款仍由管理員在綠界廠商後台人工退刷，網站記錄參考號。
      - **時機：** 065 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：線上付款會回「線上付款目前無法使用」，其餘照舊。程式第 1～4 階段已於 2026-12-15 完成（前台付款畫面、合併付款與兌換單運費、後台顯示）；**開啟 `ECPAY_PAYMENT_ENABLED` 前，依下方「開啟順序」先套用 067、完成 Nginx 例外。**
      - **指令（root，socket）：** `echo "82224bfbbfe7c6f4f184ea3c8003fe5afc5d4ea3ffd3b5aa9b70250a8e4cb334  backend/schema/cosmetic_v2/066-ecpay-payments.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/066-ecpay-payments.sql`。
      - **驗證：** 900 為 tables 110、fk 212、checks 136；站台權限 111 表／79 可寫。
      - **環境檔：** 依 `backend/deploy/production.env.template` 的「綠界金流」段落手動加入 `ECPAY_PAYMENT_*`（金鑰只放主機環境檔，不進版本庫、不貼到對話），`ECPAY_PAYMENT_API_BASE` 填 API 的 https 網址（不含路徑）。改完 `pm2 restart cosmetic-api cosmetic-commerce-worker --update-env`。**正式網站對外開放時不可使用 `stage`**：stage 的測試卡付款會讓真實訂單變成已付款（但沒有收到錢）。stage 只在本機演練站，或正式主機的維護窗口（只開放公司 IP）內使用；否則直接用正式金鑰，以一筆小額真實訂單驗證後到綠界廠商後台退刷。
      - **補查：** `cosmetic-commerce-worker` 每 5 分鐘向綠界查詢「10 分鐘～3 小時前開始、還沒有結果的信用卡付款」與「1 小時內到期或一天內剛到期的 ATM／超商代碼」，每次最多 5 筆、同一筆 10 分鐘內不重查（綠界限制查詢頻率）。有查詢時 worker 日誌出現 `"ecpay":{"checked":…,"paid":…,"errors":…}`。
      - **網路：** 綠界主機以 HTTPS 443 呼叫 `/api/payments/ecpay/notify`（付款結果）與 `/api/payments/ecpay/info`（ATM 帳號／超商代碼取號），都是伺服器對伺服器；顧客付款或取號後，瀏覽器會 POST 到 `/api/payments/ecpay/result`，再轉回前台訂單頁（`FRONTEND_URL`）。這三個路徑在 CSRF 與 JSON 解析之前掛載，各自以 CheckMacValue 驗證。
      - **維護模式例外（主機管理者操作）：** 比照 061 的 `/api/logistics/ecpay/notify`，在 `cosmetic-api-tunnel` 的 Nginx 8081 server 區塊、`location /api/` **之前**加入 `location = /api/payments/ecpay/notify` 與 `location = /api/payments/ecpay/info` 兩段（`proxy_pass`、`proxy_set_header X-Real-IP $remote_addr` 等設定照抄 LINE webhook 那一段），讓維護期間會員在 ATM／超商繳費的結果照常入帳。`/result` 不放行：它是顧客的瀏覽器，維護期間本來就不對外（付款結果仍由 notify 記錄，會員之後回到訂單頁即可看到）。修改後 `sudo nginx -t` 通過再 `sudo systemctl reload nginx`；從非白名單網路 `curl -s -X POST https://<API 網域>/api/payments/ecpay/notify` 與 `/info` 應回 `0|CheckMacValue Error`（金流未開啟時為 `0|Disabled`，都代表已到後端），其他 `/api/` 路徑仍回 503。未加例外時，維護期間的通知會被擋；綠界之後會重送，worker 的補查與後台「向綠界查詢」也能補抓。
      - **後台（第 4 階段）：** 「付款核對」列表以標籤顯示線上付款方式（例如「信用卡」「ATM 轉帳待繳」）；展開訂單可看到每筆線上付款（方式、金額、狀態、繳費帳號或代碼、期限、特店訂單編號、綠界交易編號、綠界訊息）與「向綠界查詢」按鈕；會員已取得帳號／代碼時提醒不要再手動確認匯款，以免重複收款。「訂單與出貨」的付款方式欄顯示「信用卡」「ATM 轉帳」「超商代碼」（合併付款加註「（合併）」，未繳費加註「（待繳費）」）。點數商城「兌換訂單」需付運費的單有「線上付款紀錄」按鈕（同樣可向綠界查詢）。狀態「已付款・未入帳到訂單」（例如付款前訂單已被取消）或「模擬付款」需人工處理：到綠界廠商後台退刷，網站記錄參考號。
      - **開啟順序：** ① 套用 066、067 → ② 部署含第 1～4 階段的 release，重啟 `cosmetic-api`、`cosmetic-commerce-worker` → ③ Nginx 例外（上一項）→ ④ 環境檔加入正式金鑰、`ECPAY_PAYMENT_ENV=production`、`ECPAY_PAYMENT_ENABLED=true`，重啟兩個程序 → ⑤ 以一筆小額真實訂單刷卡，確認訂單自動變成已付款、後台「付款核對」看得到綠界交易編號，再到綠界廠商後台退刷並在網站記錄 → ⑥ 取一組 ATM 帳號確認顯示與期限（可不繳費，到期後訂單照原規則逾期）。
      - **演練（2026-12-15，綠界公開測試商店 3002607）：** 信用卡（測試卡、3D 驗證碼 1234）付款後由顧客返回自動入帳、ATM 取得虛擬帳號並延長訂單期限、超商代碼取得代碼、模擬付款通知入帳且重送不重複、竄改金額的通知回 `0|CheckMacValue Error`、向綠界查詢（QueryTradeInfo）回覆驗證通過，均正常。
      - **回退：** 環境檔 `ECPAY_PAYMENT_ENABLED` 改為 false 並重啟即停止線上付款（已付款的訂單不受影響；已取號但未繳費的顧客請改用匯款）。舊版後端不讀這兩張表，不需要回退資料庫。若一定要移除：先 `DROP TABLE cosmetic_v2.ecpay_payment_events` 再 `DROP TABLE cosmetic_v2.ecpay_payments`（會刪除線上付款紀錄；訂單本身的付款狀態不受影響）。
- [ ] **067 綠界金流：兌換單運費（2026-12-15 新增，baseline-23，增量升級；第 3 階段）：** 點數商城兌換單需付的運費可線上付款（單獨付，或與同一次結帳的一般／療程訂單合併一次付清）。兌換單新增狀態 `paid_online`（運費已線上付清、點數與庫存已扣，不寫 payments、不走審核日曆；付款紀錄就是 ecpay_payments 那一筆；`chk_points_redemption_payment_state` 同名替換），商城帳號新增 ecpay_payments 與 order_payment_groups 的 SELECT（商城權限 53→55 表）。不新增資料表、FK、CHECK。兌換單 24 小時付款期限不變；有可繳的 ATM／超商代碼（或 30 分鐘內開始的刷卡）時，商城不讓兌換單逾期或取消，也不接受匯款回報。付款確認後由 API 程序內的商城每分鐘同步（付款當下也會立即同步）扣點並改為已付款；點數有負債時留給管理員處理。
      - **時機：** 066 之後、重啟含本次功能的後端之前執行。067 未執行時，兌換單運費維持匯款（線上付款會回「兌換商品的運費目前請以銀行轉帳付款」），其他訂單不受影響。
      - **指令（root，socket）：** `echo "e3a4c58613209b24d4843b3577621ffda4e10229ee9ca19d41b4c0b126ea4188  backend/schema/cosmetic_v2/067-ecpay-mall-shipping.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/067-ecpay-mall-shipping.sql`。
      - **驗證：** 900 仍為 tables 110、fk 212、checks 136；商城帳號 `SHOW GRANTS FOR 'cosmetic_v2_mall'@'127.0.0.1'` 含 ecpay_payments 與 order_payment_groups 的 SELECT。
      - **演練（2026-12-15，本機 release worktree＋綠界測試環境）：** 套用後 900 為 tables 110、fk 212、checks 136，商城帳號兩項 SELECT 齊全。情境：商品＋療程合併以信用卡付款（兩張單同時變已付款）、兌換單＋療程以 ATM 付款（付款前會員取消被擋 409，付款後兌換單立即變 paid_online 並扣點）、單獨兌換單以超商代碼付款（不列入逾期取消，付款後 paid_online）；綠界測試環境實際刷卡（合併單）與取得 ATM 帳號（兌換單）皆成功。
      - **回退：** 環境檔關閉 `ECPAY_PAYMENT_ENABLED` 即停止線上付款。若要移除 067：先確認沒有 `payment_state='paid_online'` 的兌換單（有的話不能回退，這些單已扣點），再以 051 的 CHECK 與 enum 定義替換回去，並 `REVOKE SELECT ON cosmetic_v2.ecpay_payments`、`order_payment_groups FROM 'cosmetic_v2_mall'@'127.0.0.1'`。
- [ ] **068 付款方式開關與超商取貨付款（2026-12-15 新增，baseline-24，增量升級）：** 新增 `payment_method_settings`（後台「設定 › 付款方式」：銀行轉帳／信用卡／ATM／超商代碼／超商取貨付款各一個開關；沒有資料列＝預設：超商取貨付款關閉，其餘開放）。站台帳號 SELECT／INSERT／UPDATE（站台權限 111→112 物件、可寫 79→80），商城帳號不變。不改既有資料表、訂單、庫存與點數。
      - **時機：** 067 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：付款方式維持預設（超商取貨付款關閉），後台開關頁顯示「尚未套用 068」且不能變更。
      - **指令（root，socket）：** `echo "61a5f72a1a0f87fecd504c60bdd4707560ffc0ba7c4efa86eb990a307f536dc7  backend/schema/cosmetic_v2/068-payment-settings.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/068-payment-settings.sql`。
      - **驗證：** 900 為 tables 111、fk 212、checks 137；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 payment_method_settings 的 SELECT, INSERT, UPDATE。
      - **規則：** 開關只能「收窄」：環境檔沒啟用的綠界金流／綠界物流，後台開了也不會出現（開關頁會寫原因）。銀行轉帳關閉時隱藏匯款選項並拒絕匯款回報，線上付款照常。超商取貨付款＝綠界物流 C2C 代收（IsCollection=Y，代收金額＝訂單總額，不另收手續費）：限一般商品（購物車有療程或兌換商品時不提供）、限綁定綠界的 7-11／全家／萊爾富取貨、NT$ 20,000 以內；訂單成立即為「已成立／未付款」，可直接建立物流單；取件（2067／3022 等）自動改為已付款；逾期未取退回（2074／3020 等）自動取消並回補庫存、退還優惠券並通知會員；建立物流單後會員不能自行取消。
      - **開啟前確認：** 綠界物流合約已開通「取貨付款（代收貨款）」，且代收款撥付方式已在綠界廠商後台設定；先在測試環境或以一筆小額訂單確認物流單的代收金額正確。
      - **演練（2026-12-15，本機 release worktree＋綠界物流測試環境 2000933）：** 套用後 900 為 tables 111、fk 212、checks 137。後台開啟超商取貨付款並留下 payment_setting 稽核；郵局（宅配）選超商取貨付款被拒；7-11 訂單實際向綠界測試環境建立代收物流單；模擬貨態 2068→2067 後訂單變已出貨／已付款並通知；另一筆 2068→2074 後自動取消、庫存 +1、會員收到取消通知，重送同一通知不重複處理；已建立物流單的訂單會員取消被擋；未建立物流單者可取消。
      - **回退：** 後台把超商取貨付款關閉即停止新訂單（既有訂單照原流程取件／退回）。若要移除 068：先確認不再需要開關（移除後全部回到預設），`DROP TABLE cosmetic_v2.payment_method_settings`（GRANT 隨之失效）。
- [ ] **069 線上刷退（2026-12-16 新增，baseline-25，增量升級）：** 新增 `ecpay_card_refunds`（退款審核按「刷退並完成退款」時，透過綠界 CreditDetail/DoAction 把退款退回原信用卡；每筆退款一列，記錄刷卡付款、金額、送出的步驟與綠界回覆）。站台帳號 SELECT／INSERT／UPDATE（站台權限 112→113 物件、可寫 80→81），商城帳號不變。不改既有資料表、訂單、庫存與點數。
      - **時機：** 068 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：退款審核不顯示線上刷退，照舊手動登錄。
      - **指令（root，socket）：** `echo "f6062fe263fcaf312a2b23b2f027267c112b541deec185425b5e048ca2850a49  backend/schema/cosmetic_v2/069-ecpay-card-refunds.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/069-ecpay-card-refunds.sql`。
      - **驗證：** 900 為 tables 112、fk 214、checks 138；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 ecpay_card_refunds 的 SELECT, INSERT, UPDATE。
      - **開啟：** 環境檔加 `ECPAY_CARD_REFUND_ENABLED=true`（需綠界金流已設定）後重啟。開啟後先以一筆小額信用卡訂單申請退款並線上刷退，到綠界廠商後台確認該交易已退刷（或已放棄授權）、金額正確。
      - **規則：** 只限以綠界信用卡付款的訂單（ATM／超商代碼仍須匯款退還）。先送 R（退刷，需綠界已請款）；整筆退款而 R 被拒時（付款當天尚未請款）改送 N（放棄授權），再不行送 E 後 N。部分退款在付款當天無法刷退，頁面會提示隔天再試。累計刷退不超過該筆刷卡金額（合併付款的多張訂單合計）。每天 20:15～20:30 不受理。送出前先寫入「傳送中」，沒收到綠界回覆就保持「傳送中」且不會再送，需到綠界後台確認後手動登錄。刷退成功後自動核准退款（憑證「綠界刷退 交易編號」）並回收點數。
      - **演練（2026-12-16，本機 release worktree＋綠界金流測試環境 3002607）：** 套用後 900 為 tables 112、fk 214、checks 138，站台帳號 113 個物件、含 ecpay_card_refunds 的 SELECT, INSERT, UPDATE。以測試卡付款的訂單（NT$ 870）申請整筆退款後線上刷退：R 被拒（尚未請款），N 回覆 RtnCode 1「Succeeded.」，刷退紀錄為 done／RN；同一會員有進行中的商城點數保留，退款登錄被既有規則擋下（手動登錄同樣被擋），頁面顯示「已刷退…尚待完成退款登錄」，再按不會再次呼叫綠界。合併付款訂單的部分退款顯示「隔天再操作」提示。
      - **回退：** 環境檔移除 `ECPAY_CARD_REFUND_ENABLED` 即回到手動退刷。若要移除 069：`DROP TABLE cosmetic_v2.ecpay_card_refunds`（刷退紀錄會一併消失，先匯出備查）。
- [ ] **070 人工後續處理（2026-12-16 新增，baseline-26，增量升級）：** 新增 `ecpay_payment_settlements`（綠界回覆已付款、但訂單已取消或已用其他方式付款而未入帳的線上付款，管理員到綠界後台退刷後在「付款核對」登錄處理方式；登錄前會出現在今日待辦「線上付款待處理」）與 `commerce_refund_accounts`（會員申請退款時填寫的退款帳戶，只限非信用卡付款的訂單，只有管理員看得到）。站台帳號兩表皆 SELECT／INSERT（站台權限 113→115 物件），商城帳號不變。不改既有資料表、訂單、庫存與點數。
      - **時機：** 069 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：已付款未入帳的付款仍會列出，但「登錄已處理」會顯示尚未套用 070；會員填寫的退款帳戶不會保存（管理員照舊向會員詢問）。
      - **指令（root，socket）：** `echo "7bd5ef4daa86ece2bfa349ed75749d4e58c40a88d976ff684bb15a695785c0bd  backend/schema/cosmetic_v2/070-manual-followups.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/070-manual-followups.sql`。
      - **驗證：** 900 為 tables 114、fk 217、checks 140；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 ecpay_payment_settlements 與 commerce_refund_accounts 的 SELECT, INSERT。
      - **演練（2026-12-16，本機 release worktree＋綠界金流 3002607／物流 2000933 測試環境）：** 套用後 900 為 tables 114、fk 217、checks 140，站台帳號 115 個物件。已取消訂單上一筆已付款未入帳的付款出現在今日待辦與付款核對；未填處理方式被拒；登錄後從清單消失並留下稽核；會員無法讀取。會員以 ATM 付款的訂單申請退款並填寫退款帳戶（銀行代碼錯誤被拒），退款審核顯示帳戶。
      - **回退：** 若要移除 070：先匯出兩表備查，`DROP TABLE cosmetic_v2.ecpay_payment_settlements, cosmetic_v2.commerce_refund_accounts`（GRANT 隨之失效）；後端仍可運作（見「時機」）。
- [ ] **071 訂單編號（2026-12-17 新增，baseline-27，增量升級）：** `orders` 新增 `order_no`（例如 `261217K7Q4M2`＝台北下單日期 yymmdd＋6 碼英數隨機碼，不含 0/O、1/I/L；唯一索引＋格式 CHECK），既有訂單依下單日期補發；新增觸發器 `trg_orders_order_no`（BEFORE INSERT，DEFINER `cosmetic_v2_definer@localhost`）在每筆新訂單寫入時產生編號。definer 帳號新增 orders 的 SELECT、TRIGGER 與 `UPDATE (order_no)`（觸發器填入編號用）；站台與商城帳號不變。`orders.id` 仍是內部編號（網址、API、關聯），不改。
      - **時機：** 070 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：畫面、信件與 LINE 會照舊顯示 #id；後台以新編號搜尋則查不到。
      - **指令（root，socket）：** `echo "e9acaf03993a24b68b8551eb1bf4c62f9cdb00c4afe08718648d959daca989a0  backend/schema/cosmetic_v2/071-order-numbers.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/071-order-numbers.sql`。
      - **驗證：** 900 為 tables 114、fk 217、checks 141、triggers 56、wrongDefiner 0；`SELECT COUNT(*),SUM(order_no IS NULL),COUNT(DISTINCT order_no) FROM cosmetic_v2.orders` 第二欄為 0、第一與第三欄相同；`SHOW GRANTS FOR 'cosmetic_v2_definer'@'localhost'` 含 `GRANT SELECT, UPDATE (\`order_no\`), TRIGGER ON \`cosmetic_v2\`.\`orders\``。
      - **若 ADD UNIQUE KEY 失敗（補發的隨機碼恰好重複，機率極低）：** 這時觸發器尚未建立。執行 `ALTER TABLE cosmetic_v2.orders DROP COLUMN order_no` 後，整份 071 重新套用一次即可。
      - **演練（2026-12-17，本機 release worktree）：** 81 筆既有訂單全部補發、無重複、格式與台北下單日期一致；900 為 tables 114、fk 217、checks 141、triggers 56、wrongDefiner 0。首次演練發現觸發器以 definer 身分設定 NEW.order_no 需要該欄 UPDATE 權限（缺少時建立訂單回 ER_COLUMNACCESS_DENIED_ERROR），已加入 `GRANT UPDATE (order_no)`，並撤回後以最終檔案重新套用驗證。新訂單取得編號；會員訂單列表與明細、合併付款、站內通知、後台訂單與付款核對皆顯示新編號，後台可用完整編號或開頭搜尋。
      - **回退：** `DROP TRIGGER cosmetic_v2.trg_orders_order_no`；`REVOKE UPDATE (order_no), SELECT, TRIGGER ON cosmetic_v2.orders FROM 'cosmetic_v2_definer'@'localhost'`；`ALTER TABLE cosmetic_v2.orders DROP CHECK chk_orders_order_no, DROP INDEX uq_orders_order_no, DROP COLUMN order_no`。後端照舊運作，畫面改回顯示 #id。
- [ ] **072 到貨通知與低庫存提醒（2026-12-17 新增，baseline-28，增量升級）：** 新增 `restock_requests`（會員在售完的規格登記到貨通知；每位會員每個規格一筆，最多 50 項；補貨後背景工作每 5 分鐘檢查一次，送出一則站內通知並記錄 notified_at）與 `stock_alert_settings`（今日待辦「低庫存」的門檻，一列；未設定時為 5）。站台帳號 restock_requests SELECT／INSERT／UPDATE／DELETE、stock_alert_settings SELECT／INSERT／UPDATE（站台權限 115→117 物件、可寫入 83→85），商城與 definer 帳號不變。不改既有資料表、訂單、庫存與點數。
      - **時機：** 071 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：商品頁的「到貨通知我」會回覆尚未開放，低庫存門檻顯示預設值 5 且無法儲存。
      - **指令（root，socket）：** `echo "0d8f1ace454fa89850fc882297a9ba31231a7f9867ffdff066a9a5e4c534c59d  backend/schema/cosmetic_v2/072-restock-and-stock-alerts.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/072-restock-and-stock-alerts.sql`。
      - **驗證：** 900 為 tables 116、fk 220、checks 142、triggers 56、wrongDefiner 0；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 `restock_requests` 與 `stock_alert_settings` 兩行。
      - **演練（2026-12-17，本機 release worktree）：** 900 數值如上。有現貨的規格登記回 409；售完後會員登記、重新整理仍顯示已登記、可取消；訪客只看到登入連結；補貨後背景工作送出站內通知「到貨通知：商品已補貨」並記錄 notified_at，通知點擊導向商品頁。
      - **回退：** `DROP TABLE cosmetic_v2.restock_requests, cosmetic_v2.stock_alert_settings`（GRANT 隨表移除）。後端照舊運作，到貨通知回覆尚未開放、低庫存門檻回到預設 5。
- [ ] **073 會員常用超商取貨門市（2026-12-17 新增，baseline-29，增量升級）：** 新增 `member_store_addresses`（會員中心「常用收件地址」的超商取貨地址：從綠界門市地圖選取的 7-ELEVEN／全家／萊爾富門市，連同取件人姓名與手機；每位會員最多 10 筆，由 API 檢查；結帳選同一家超商取貨時可直接帶入）。站台帳號 SELECT／INSERT／UPDATE／DELETE（站台權限 117→118 物件、可寫入 85→86），商城與 definer 帳號不變。不改既有資料表、訂單、庫存與點數。
      - **時機：** 072 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：超商取貨地址區塊不顯示已存門市，儲存時回覆尚未開放；宅配地址照常。
      - **指令（root，socket）：** `echo "f2f9848a6391a0cd2bd03e4529ca57c582e59e7f094cd7eb0e2f010afbbdfdab  backend/schema/cosmetic_v2/073-member-store-addresses.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/073-member-store-addresses.sql`。
      - **驗證：** 900 為 tables 117、fk 221、checks 144、triggers 56、wrongDefiner 0；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 `member_store_addresses` 一行。
      - **演練（2026-12-17，本機 release worktree）：** 900 數值如上。會員中心按「新增超商地址」→ 選擇門市 → 門市地圖（以綠界測試商店 2000933 回傳）帶回 `/member/profile?section=addresses`，表單保留姓名與手機並帶入門市，儲存後列表顯示「7-ELEVEN 鼓南門市」；結帳選 7-11 時自動帶入該門市，下拉可改選。
      - **回退：** `DROP TABLE cosmetic_v2.member_store_addresses`（GRANT 隨表移除）。後端照舊運作，超商取貨地址回覆尚未開放。
- [ ] **074 收藏清單、購物車遺留提醒、評論照片、換貨申請（2026-12-18 新增，baseline-30，增量升級）：** 新增四張表：`member_favorites`（會員收藏的商品，每人最多 200 筆）、`cart_reminders`（購物車放置一天未結帳時提醒一次）、`product_review_photos`（評論最多 3 張照片，存放在 /uploads 之外，評論公開後才顯示）、`exchange_requests`（出貨後 14 天內的換貨申請，後台核准／不核准／標示已寄出新品；不動金額與庫存）。站台帳號：`member_favorites`、`product_review_photos` SELECT／INSERT／DELETE，`cart_reminders` SELECT／INSERT／UPDATE／DELETE，`exchange_requests` SELECT／INSERT／UPDATE（站台權限 118→122 物件、可寫入 86→90），商城與 definer 帳號不變。不改既有資料表、訂單、庫存與點數。
      - **時機：** 073 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：收藏、評論照片與換貨申請回覆尚未開放，購物車提醒略過。
      - **指令（root，socket）：** `echo "51ca7dc831339940d28a6cbd460da98c3553781e6bbb17d1c2a72ce7be6f2b9b  backend/schema/cosmetic_v2/074-member-extras.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/074-member-extras.sql`。
      - **驗證：** 900 為 tables 121、fk 227、checks 145、triggers 56、wrongDefiner 0；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 `member_favorites`、`cart_reminders`、`product_review_photos`、`exchange_requests` 四行。
      - **演練（2026-12-18，本機 release worktree）：** 900 數值如上。商品頁加入收藏後「我的收藏」列出；會員為已出貨訂單的評論加入照片，作者可看、前台在審核前讀不到（404）；會員送出換貨申請（想換其他規格），後台核准並填寫說明，會員端顯示「已核准，請寄回商品」與說明，並收到兩則站內通知；「再買一次」帶入購物車；後台銷售報表近 30 天／近 12 個月數字與付款方式、熱銷商品（只列一般商品）正確。
      - **照片目錄：** 評論照片寫在既有的 `${UPLOAD_ROOT}.sku-private/review-photos/`（第一次上傳時自動建立；該目錄本來就由服務帳號讀寫、不經 Nginx 對外、已在備份範圍），不需另外設定。
      - **回退：** `DROP TABLE cosmetic_v2.exchange_requests, cosmetic_v2.product_review_photos, cosmetic_v2.cart_reminders, cosmetic_v2.member_favorites`（GRANT 隨表移除）。後端照舊運作，上述功能回覆尚未開放。
- [ ] **075 滿額贈／加價購、推薦好友、後台兩步驟驗證、登入紀錄（2026-12-18 新增，baseline-31，增量升級）：**
  - **滿額贈／加價購：** `promotions` 新增兩種活動（滿額贈：贈品人工包裝、有自己的庫存；加價購：指定規格以優惠價加購）與其欄位，並新增 `order_gifts`（每筆訂單拿到的贈品；取消時退回贈品庫存）。
  - **推薦好友：** `coupons.auto_issue`／`member_coupons.source` 各加兩個值（推薦見面禮、推薦感謝券），並新增 `member_referral_codes`、`member_referrals`。
  - **後台兩步驟驗證：** 新增 `admin_totp`。金鑰以 JWT_SECRET 衍生的金鑰加密保存；備用碼只存雜湊。
  - **登入紀錄：** 新增 `login_events`，保留 90 天，由背景工作清除。管理員從新裝置登入時，會寄信到該管理員的 Email。
  - **權限：** 站台帳號權限如下，商城與 definer 帳號不變；站台權限 122→127 物件、可寫入 90→95。既有 enum 值與資料列都保留；價格、庫存、訂單與點數不變。
    - `order_gifts`、`member_referrals`：SELECT／INSERT／UPDATE
    - `member_referral_codes`：SELECT／INSERT
    - `admin_totp`：SELECT／INSERT／UPDATE／DELETE
    - `login_events`：SELECT／INSERT／DELETE
      - **時機：** 074 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：新活動種類與推薦好友回覆尚未套用 075，兩步驟驗證頁顯示尚未開放（登入照舊只需密碼），登入紀錄不寫入。
      - **指令（root，socket）：** `echo "7157a7b56096227c4f7d70ec93d9ff3cab9a994540dbdeb0d4fd36e79600c530  backend/schema/cosmetic_v2/075-gifts-referrals-security.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/075-gifts-referrals-security.sql`。
      - **驗證：** 900 為 tables 126、fk 236、checks 149、triggers 56、wrongDefiner 0；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 `order_gifts`、`member_referral_codes`、`member_referrals`、`admin_totp`、`login_events` 五行。
      - **演練（2026-12-18，本機 release worktree）：** 900 與權限數值如上，並逐項確認：
        - **滿額贈：** 建立活動後購物車顯示門檻提示；訂單記下贈品，贈品庫存 5→4；出貨單與揀貨單列出贈品；會員取消後庫存回到 5。
        - **加價購：** 購物車列出加購商品，報價套用加購折扣。
        - **推薦好友：** 用推薦碼註冊後建立推薦關係並發放見面禮；推薦人頁面顯示已推薦 1 位。
        - **兩步驟驗證：** 開啟後只輸入密碼會要求驗證碼；錯誤的碼被拒；正確的碼與備用碼都可登入，同一組備用碼不能再用；新裝置登入有寄出通知信；可用備用碼關閉。
        - **登入紀錄：** 會員中心「帳號安全」與後台「帳號安全」都列出最近登入紀錄。
      - **兩步驟驗證的緊急處理（手機與備用碼都遺失）：** DBA 執行 `DELETE FROM cosmetic_v2.admin_totp WHERE user_id=<管理員 id>`，該帳號即可只用密碼登入，再重新設定。
      - **回退：** 先停用新種類活動，再依序執行：
        - `DROP TABLE cosmetic_v2.login_events, cosmetic_v2.admin_totp, cosmetic_v2.member_referrals, cosmetic_v2.member_referral_codes, cosmetic_v2.order_gifts`（GRANT 隨表移除）。
        - `promotions` 新欄位與兩個 enum 值：先確認沒有 kind 為 gift／addon 的列，再以 ALTER 移除。
        - 推薦券 enum 值：先確認沒有使用中的推薦券再移除。
        - 後端照舊運作，上述功能回覆尚未開放。
- [ ] **076 線上客服（2026-12-20 新增，baseline-32，增量升級）：**
  - **內容：** 新增 `chat_conversations`（每位會員一個對話；訪客以稱呼＋Email 開始，瀏覽器保存隨機代碼，資料庫只存雜湊；IP 只存 HMAC，用來限制同一位址建立的訪客對話數）、`chat_messages`（純文字，最多 1000 字）、`chat_settings`（一列：客服按鈕開關、客服時間、說明，預設「週一至週五 10:00–18:00」）。超過 365 天沒有新訊息的對話由背景工作刪除。
  - **權限：** 站台帳號權限如下，商城與 definer 帳號不變；站台權限 127→130 物件、可寫入 95→98。既有資料表與資料列不變。
    - `chat_conversations`：SELECT／INSERT／UPDATE／DELETE
    - `chat_messages`：SELECT／INSERT／DELETE
    - `chat_settings`：SELECT／UPDATE
      - **時機：** 075 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：前台不顯示客服按鈕，後台「線上客服」顯示尚未開放。
      - **指令（root，socket）：** `echo "7b6475fd672efd473ce9b39f01889acfc033a5057250b2890beede4bb6ceb216  backend/schema/cosmetic_v2/076-customer-chat.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/076-customer-chat.sql`。
      - **驗證：** 900 為 tables 129、fk 239、checks 153、triggers 56、wrongDefiner 0；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 `chat_conversations`、`chat_messages`、`chat_settings` 三行。
      - **Nginx／Cloudflare：** 不需變更（仍走 `/api/`；訪客對話代碼以 `X-Chat-Token` 標頭傳送，同網域請求不經 CORS 預檢限制）。
      - **演練（2026-12-20，本機 working tree）：** 900 為 tables 129、fk 239、checks 153、triggers 56、wrongDefiner 0；站台權限 130 物件／98 可寫入。訪客輸入稱呼與 Email 後留言，後台工作總覽「客服訊息待回覆」與左側選單顯示 2（另一則為會員留言）；後台回覆後訪客視窗約 5 秒內出現回覆；會員關閉視窗時按鈕顯示 1 則新回覆；標示已處理後移到「已處理」。隱藏欄位被拒（400）、Email 格式錯誤被拒、同一 IP 一小時內建立訪客對話超過上限回 429、同一對話一分鐘超過 8 則回 429；未登入讀後台列表回 401。
      - **回退：** `DROP TABLE cosmetic_v2.chat_messages, cosmetic_v2.chat_conversations, cosmetic_v2.chat_settings`（GRANT 隨表移除）。後端照舊運作，前台不顯示客服按鈕。
- [ ] **077 線上客服快速回覆範本、收藏降價通知（2026-12-20 新增，baseline-33，增量升級）：**
  - **內容：** 新增 `chat_quick_replies`（後台回覆時一鍵帶入的範本，最多 50 則）；`member_favorites` 新增 `price_seen_cents`（背景工作上次看到的最低會員價）與 `price_notified_at`（上次降價通知時間，同一商品 7 天內最多通知一次）。既有資料列保留，新欄位為 NULL，第一次檢查只記錄價格、不發通知。
  - **權限：** 站台帳號 `chat_quick_replies` SELECT／INSERT／UPDATE／DELETE；`member_favorites` 加 UPDATE（原為 SELECT／INSERT／DELETE）。商城與 definer 帳號不變；站台權限 130→131 物件、可寫入 98→99。
      - **時機：** 076 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：範本區顯示尚未開放，降價檢查略過。
      - **指令（root，socket）：** `echo "93ea7626211d30f92ba622d715fa185fdff7698a6096c619a9cad94c4ed7a46e  backend/schema/cosmetic_v2/077-chat-replies-price-drops.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/077-chat-replies-price-drops.sql`。
      - **驗證：** 900 為 tables 130、fk 239、checks 154、triggers 56、wrongDefiner 0；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 `chat_quick_replies` 一行，`member_favorites` 一行含 UPDATE。
      - **演練（2026-12-20，本機 working tree）：** 900 為 tables 130、fk 239、checks 154、triggers 56、wrongDefiner 0；站台權限 131 物件／99 可寫入。後台新增 2 則範本，回覆時插入範本並送出；會員對話旁顯示最近訂單與即將到來的療程；會員已讀後的第一則回覆產生「客服已回覆您的留言」站內通知，點通知打開客服視窗。收藏商品第一次檢查只記錄 NT$ 790；會員價改為 690 後背景工作發出「收藏商品降價了」通知，點通知開啟商品頁。庫存異動紀錄列出 159 筆，可依類型篩選，系統原因顯示中文。
      - **回退：** `DROP TABLE cosmetic_v2.chat_quick_replies`；`ALTER TABLE cosmetic_v2.member_favorites DROP COLUMN price_notified_at, DROP COLUMN price_seen_cents`；`REVOKE UPDATE ON cosmetic_v2.member_favorites FROM 'cosmetic_v2_app'@'127.0.0.1'`。後端照舊運作。
- [ ] **078 線上客服訪客回覆 Email 與常見問題（2026-12-22 新增，baseline-34，增量升級）：**
  - **內容：** `chat_conversations` 新增 `guest_mailed_at`（訪客對話中，客服回覆超過 3 分鐘未讀時寄出 Email 的時間；同一段未讀只寄一封，訪客看過後的下一則回覆才會再寄）。新增 `chat_faqs`（前台客服視窗的「常見問題」按鈕，點選即顯示答案；最多 12 則，由 API 檢查）。既有資料列保留，新欄位為 NULL。
  - **權限：** 站台帳號 `chat_faqs` SELECT／INSERT／UPDATE／DELETE（`chat_conversations` 已有 UPDATE）。商城與 definer 帳號不變；站台權限 131→132 物件、可寫入 99→100。
      - **時機：** 077 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：不寄訪客 Email，前台不顯示常見問題，後台常見問題區顯示尚未開放，其餘照常。
      - **指令（root，socket）：** `echo "667f6c7d2cd570b8779f0eef7b0121034767056e768da8efc2909bf2fbba91da  backend/schema/cosmetic_v2/078-chat-guest-mail-faqs.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/078-chat-guest-mail-faqs.sql`。
      - **驗證：** 900 為 tables 131、fk 239、checks 155、triggers 56、wrongDefiner 0；`SHOW COLUMNS FROM cosmetic_v2.chat_conversations LIKE 'guest_mailed_at'` 有一列；`SHOW GRANTS FOR 'cosmetic_v2_app'@'127.0.0.1'` 含 `chat_faqs` 一行。
      - **演練（2026-12-22，本機 working tree）：** 900 為 tables 131、fk 239、checks 155、triggers 56。訪客留言後客服回覆 2 則，3 分鐘內不寄；超過 3 分鐘寄出 1 封（含 2 則回覆、HTML 已跳脫、無連結）；未讀前再回覆不再寄；訪客看過後的下一則回覆寄出第 2 封，只含新回覆。後台新增常見問題後，前台客服視窗顯示按鈕，點選立即顯示答案。
      - **寄信：** 由 API 程序每分鐘檢查一次，使用既有的 SMTP 設定（`MAIL_*`），不需新增設定；`MAIL_DISABLED=true` 時不寄。
      - **回退：** `DROP TABLE cosmetic_v2.chat_faqs`；`ALTER TABLE cosmetic_v2.chat_conversations DROP COLUMN guest_mailed_at`。後端照舊運作，不寄訪客 Email、不顯示常見問題。
- [ ] **079 移除服務人員與預設常見問題（2026-12-22 新增，baseline-35，增量升級）：**
  - **內容：** `service_schedule_resources` 新增 `removed_at`（後台移除服務人員的時間；資料列保留給過去的時段與預約）。API 只在該人員未來的時段都沒有預約、也沒有待確認申請時才允許移除，移除時會關閉其未來仍開放的時段，並關閉其可承接療程；再次新增同名人員會恢復。`chat_faqs` 為空時寫入 6 則預設常見問題（已有任何一則就不寫入），後台可修改或刪除。
  - **權限：** 不變（站台帳號已有 `service_schedule_resources` 的 UPDATE 與 `chat_faqs` 的 INSERT）。站台權限仍為 132 物件、100 可寫入。
      - **時機：** 078 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：後台按「移除」會顯示資料庫尚未套用 079，其餘照常。
      - **指令（root，socket）：** `echo "1a57b6f8a783a00784977671757e46328efd93282b201ec8acca78248960e05f  backend/schema/cosmetic_v2/079-staff-removal-faq-defaults.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/079-staff-removal-faq-defaults.sql`。
      - **驗證：** 900 為 tables 131、fk 239、checks 155、triggers 56、wrongDefiner 0；`SHOW COLUMNS FROM cosmetic_v2.service_schedule_resources LIKE 'removed_at'` 有一列；`SELECT COUNT(*) FROM cosmetic_v2.chat_faqs` 原本為 0 時變為 6。
      - **回退：** `ALTER TABLE cosmetic_v2.service_schedule_resources DROP COLUMN removed_at`（已移除的人員會重新出現，其時段維持關閉）。預設常見問題可在後台刪除。後端照舊運作。
- [ ] **080 療程包堂（2026-12-25 新增，baseline-36，增量升級）：**
  - **內容：** 新增 `service_packages`（每個療程的包堂方案：堂數 2–50、售價、會員價；同一療程同堂數只有一筆，停用的方案保留給舊訂單）；`service_entitlements` 新增 `sessions_total`（預設 1）、`sessions_used`（預設 0）、`package_id`，並以 CHECK 確保已用堂數不超過總堂數；新增 `service_session_logs`（每完成一堂一筆，同一訂單同堂次只有一筆）。既有療程訂單一律視為 1 堂，行為不變。
  - **權限：** 站台帳號新增 `service_packages` 的 SELECT／INSERT／UPDATE、`service_session_logs` 的 SELECT／INSERT；點數商城帳號不變。站台權限變為 134 物件、102 可寫入。
      - **時機：** 079 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：前台只顯示單堂，後台儲存包堂方案會顯示資料庫尚未套用 080，其餘照常。
      - **指令（root，socket）：** `echo "7902e6f8061678d1434884aa9c6cfca31a599aeb63dd224a93df8844ca60baf2  backend/schema/cosmetic_v2/080-service-packages.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/080-service-packages.sql`。
      - **驗證：** 900 為 tables 133、fk 243、checks 158、triggers 56、wrongDefiner 0；`SHOW TABLES FROM cosmetic_v2 LIKE 'service_%'` 含 `service_packages` 與 `service_session_logs`；`SHOW COLUMNS FROM cosmetic_v2.service_entitlements LIKE 'sessions_%'` 有兩列。
      - **回退：** 尚未有人購買包堂時，可依序 `DROP TABLE cosmetic_v2.service_session_logs`、`ALTER TABLE cosmetic_v2.service_entitlements DROP CHECK chk_service_entitlement_sessions, DROP FOREIGN KEY fk_service_entitlement_package, DROP COLUMN package_id, DROP COLUMN sessions_used, DROP COLUMN sessions_total`、`DROP TABLE cosmetic_v2.service_packages`。已有包堂訂單時不要回退資料庫，只回退後端（舊後端會把包堂訂單當成單堂處理，需人工對照）。
- [ ] **081 評論敏感字遮蔽（2026-12-25 新增，baseline-37，增量升級）：**
  - **內容：** 新增 `review_masked_terms`（敏感字詞清單，每個 1–30 字、不重複；表為空時寫入 10 個療效用語）；`product_reviews` 新增 `mask_terms`（審核時從該則評論另外選出要遮蔽的字詞，JSON 陣列）。商品頁以一字一個 * 顯示這些字詞，會員自己的原文不變、後台可看原文。既有評論不變（NULL）。
  - **權限：** 站台帳號新增 `review_masked_terms` 的 SELECT／INSERT／DELETE；`product_reviews` 已有 UPDATE。點數商城帳號不變。站台權限變為 135 物件、103 可寫入。
      - **時機：** 080 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：評論照常顯示、不遮蔽，後台加字詞會顯示資料庫尚未套用 081。
      - **指令（root，socket）：** `echo "cbbc26738a810abe07979e1efe3eca59125b3f403b9677d5ba7709b0b2054bcd  backend/schema/cosmetic_v2/081-review-masking.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/081-review-masking.sql`。
      - **驗證：** 900 為 tables 134、fk 243、checks 159、triggers 56、wrongDefiner 0；`SELECT COUNT(*) FROM cosmetic_v2.review_masked_terms` 原本不存在時為 10；`SHOW COLUMNS FROM cosmetic_v2.product_reviews LIKE 'mask_terms'` 有一列。
      - **回退：** `ALTER TABLE cosmetic_v2.product_reviews DROP COLUMN mask_terms`、`DROP TABLE cosmetic_v2.review_masked_terms`（商品頁評論恢復顯示原文；已用遮蔽通過的評論需再檢查）。後端照舊運作。
- [ ] **082 會員自行新增優惠碼（2026-12-25 新增，baseline-38，增量升級）：**
  - **內容：** `member_coupons.source` 增加 `code`（會員在「我的優惠券」輸入優惠代碼後存成自己的優惠券，每個代碼每人一次，期限到代碼結束；使用時仍計入代碼的總次數與每人次數）。既有值與資料不變。
  - **權限：** 不變（站台帳號已有 `member_coupons` 的 SELECT／INSERT／UPDATE）。站台權限仍為 135 物件、103 可寫入。
      - **時機：** 081 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：會員按「新增」會顯示資料庫尚未套用 082，其餘照常。
      - **指令（root，socket）：** `echo "ba1a70467e5781fc8c2cb1287274551948019bc59006f81fe405fb543566f019  backend/schema/cosmetic_v2/082-coupon-code-wallet.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/082-coupon-code-wallet.sql`。
      - **驗證：** 900 為 tables 134、fk 243、checks 159、triggers 56、wrongDefiner 0；`SHOW COLUMNS FROM cosmetic_v2.member_coupons LIKE 'source'` 的型別含 `'code'`。
      - **回退：** 尚無會員新增優惠碼時，可改回原本的 enum（`ALTER TABLE cosmetic_v2.member_coupons MODIFY COLUMN source enum('birthday','first_order','manual','referral_welcome','referral_reward') NOT NULL`）；已有 `code` 資料時不要回退資料庫，只回退後端。
- [ ] **083 註冊同意會員權益與條款（2026-12-25 新增，baseline-39，增量升級）：**
  - **內容：** `users` 新增 `terms_accepted_at`（同意時間，UTC）與 `terms_version`（同意的條款版本，例如 `2026-12-25`）。註冊須勾選「會員權益與條款」及「隱私權政策」，後端拒絕未勾選的註冊並記下時間與版本。既有會員為 NULL，不需補勾。
  - **權限：** 不變（站台帳號已有 `users` 的 SELECT／INSERT／UPDATE）。站台權限仍為 135 物件、103 可寫入。
      - **時機：** 082 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：照常註冊（仍須勾選），只是不會記下同意時間與版本，PM2 日誌會出現 `apply schema 083` 提醒。
      - **指令（root，socket）：** `echo "41d3360d46a89431eada7c422474c5e13ffbd88f5c1f1665b90893d455e5b7a1  backend/schema/cosmetic_v2/083-member-terms-consent.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/083-member-terms-consent.sql`。
      - **驗證：** 900 為 tables 134、fk 243、checks 159、triggers 56、wrongDefiner 0；`SHOW COLUMNS FROM cosmetic_v2.users LIKE 'terms_%'` 有兩列。
      - **回退：** `ALTER TABLE cosmetic_v2.users DROP COLUMN terms_accepted_at, DROP COLUMN terms_version`（會失去已記錄的同意紀錄，建議只回退後端）。
- [ ] **084 會員等級 白鑽 / 藍鑽 / 紅鑽（2026-12-27 新增，baseline-40，增量升級）：**
  - **內容：** 新表 `member_tier_settings`（藍鑽 / 紅鑽的近 12 個月消費門檻與等級免運門檻，預設 10,000 / 30,000、免運未設定）與 `member_tier_events`（等級異動紀錄）；`users` 新增 `tier`（預設 white）、`tier_since`、`tier_until`；`coupons.audience` 加 blue / red、`auto_issue` 加 tier_blue / tier_red；`member_coupons.source` 加 tier_upgrade；`promotions.audience` 加 blue / red；`points_redemption_items` 新增 `min_tier`（預設 white）。既有會員全部從白鑽開始，套用時不重算；之後由背景工作每 10 分鐘補升近 12 個月已達門檻的會員。
  - **權限：** 站台帳號 `member_tier_settings` SELECT／UPDATE、`member_tier_events` SELECT／INSERT。站台權限變為 137 物件、105 可寫入；商城帳號不變。
      - **時機：** 083 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：所有會員視為白鑽，等級頁顯示「即將推出」，後台會員等級頁顯示「資料庫尚未套用 084」。
      - **指令（root，socket）：** `echo "4528a5d50ea914538de60fa180d08eaba480a4f779cf4217c9b3bc9dafd4f63f  backend/schema/cosmetic_v2/084-member-tiers.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/084-member-tiers.sql`。
      - **驗證：** 900 為 tables 136、fk 244、checks 160、triggers 56、wrongDefiner 0；`SELECT tier,min_spend FROM cosmetic_v2.member_tier_settings` 有 blue / red 兩列；`SELECT tier,COUNT(*) FROM cosmetic_v2.users GROUP BY tier` 全為 white。
      - **回退：** 尚未有藍鑽 / 紅鑽會員、等級券或等級活動時，可只回退後端（資料表留著無害）。已有資料時不要回退資料庫。
- [ ] **085 顯示用會員號（2026-12-28 新增，baseline-41，增量升級）：**
  - **內容：** `users` 新增 `member_no`（唯一，格式 CY＋台北年份兩碼＋四碼流水號，例如 CY260001）；新表 `member_no_counters`（每年一列流水號）。套用時依會員編號（id）順序替既有會員編號，年份取套用當年；之後新註冊會員立即取號，背景工作每 10 分鐘補上漏編的會員。只有會員（role = member）有會員號。
  - **權限：** 站台帳號 `member_no_counters` SELECT／INSERT／UPDATE。站台權限變為 138 物件、106 可寫入；商城帳號不變。
      - **時機：** 084 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：會員頁不顯示會員號，後台仍顯示 #編號。只執行一次；重複執行會在第一句停下（Duplicate column），不會改動資料。
      - **指令（root，socket）：** `echo "92a5298b2f524422c8e8e166e9719146dbed5bbc9418c281b3424b7011f1ffbc  backend/schema/cosmetic_v2/085-member-numbers.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/085-member-numbers.sql`。
      - **驗證：** 900 為 tables 137、fk 244、checks 161、triggers 56、wrongDefiner 0；`SELECT COUNT(*),COUNT(member_no) FROM cosmetic_v2.users WHERE role='member'` 兩數相同；`SELECT * FROM cosmetic_v2.member_no_counters` 一列，last_no 等於會員數。
      - **回退：** 只回退後端即可（欄位與資料表留著無害）。會員號一經發出不再更改，不要回退資料庫。
- [ ] **086 註冊問卷：職業與得知管道（2026-12-28 新增，baseline-42，增量升級）：**
  - **內容：** `users` 新增 `occupation`（職業，選填，最多 50 字）、`signup_source`（得知管道：friend 親友介紹 / social 社群媒體 / onsite 現場體驗 / other 其他）、`signup_source_note`（選「其他」時填寫的說明，最多 50 字）。註冊頁的得知管道為必填；既有會員維持空白，不補問。後台會員詳細資料顯示這兩項。
  - **權限：** 不變（站台帳號已有 `users` 的 SELECT／INSERT／UPDATE）。站台權限仍為 138 物件、106 可寫入。
      - **時機：** 085 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：照常註冊，只是不會記下職業與得知管道，PM2 日誌會出現 `apply schema 086` 提醒。只執行一次。
      - **指令（root，socket）：** `echo "aaf22de367bcf894136e35bedb2a17a9f3656bfc633132c26101d8dcb4ce28fb  backend/schema/cosmetic_v2/086-member-signup-survey.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/086-member-signup-survey.sql`。
      - **驗證：** 900 與 085 後相同（tables 137、fk 244、checks 161、triggers 56、wrongDefiner 0）；`SHOW COLUMNS FROM cosmetic_v2.users WHERE Field IN ('occupation','signup_source','signup_source_note')` 有三列。
      - **回退：** 只回退後端即可（欄位留著無害）。
- [ ] **090 會員線上改期 / 取消預約（2026-12-30 新增，baseline-46，增量升級）：**
  - **內容：** 新表 `service_booking_settings`（一列設定）：`member_change_hours` 預設 24，0 表示不開放線上改期與取消。會員在已確認預約開始前這麼多小時以前，可以在會員中心「我的療程」自行取消（這堂療程回到可預約），或選新時段送出改期申請（和預約申請一樣由後台確認；確認前原預約保留）。會員取消時，網站寄信到 `COMMERCE_ALERT_EMAIL`。後台「療程預約」可改小時數。`service_booking_requests` 新增 `reschedule`（標示改期申請）與 `ended`（已確認的預約後來被取消或改期），讓會員中心的預約紀錄顯示正確狀態。
  - **權限：** 站台帳號 `service_booking_settings` 有 SELECT／UPDATE；站台權限變為 146 物件、114 可寫入；商城帳號不變。
      - **時機：** 089 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：會員看不到改期與取消按鈕（維持請聯繫服務人員），後台顯示資料庫尚未套用 090。只執行一次；重複執行會在最後的 ALTER 停下（Duplicate column），不會改掉後台設定的小時數。
      - **指令（root，socket）：** `echo "571e0d0ea204a975563919563d68240db889ac51e39d66ba868106c46f24e714  backend/schema/cosmetic_v2/090-member-booking-changes.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/090-member-booking-changes.sql`。
      - **驗證：** 900 為 tables 145、fk 259、checks 169、triggers 56、wrongDefiner 0；`SELECT member_change_hours FROM cosmetic_v2.service_booking_settings` 一列（24）；`SHOW COLUMNS FROM cosmetic_v2.service_booking_requests LIKE 'ended'` 一列。
      - **回退：** 只回退後端即可（資料表留著無害）。
- [ ] **091 療程儲值金（2026-12-30 新增，baseline-47，增量升級）：**
  - **內容：** 新表 `stored_value_plans`（後台儲值方案：儲值金額 100～200,000、贈送金額不超過儲值金額）、`stored_value_accounts`（每位會員一列：本金與贈送金）、`stored_value_topups`（綠界信用卡／ATM／超商代碼線上儲值，交易編號以 T 開頭，與訂單共用同一個綠界回傳網址；以及後台登錄的門市儲值）、`stored_value_entries`（每筆異動：儲值、支付療程、取消訂單退回、退款退回、退還儲值金）、`stored_value_order_uses`（每張療程訂單用了多少本金與贈送金）。儲值金只能支付療程；不足的部分照原本方式付款；每次扣款先扣本金、本金用完再扣贈送金；未付款訂單取消時退回；已付款訂單退款時，儲值金支付的比例退回儲值金、其餘照常退款（信用卡刷退金額會自動扣掉退回儲值金的部分）。會員要求退還時，後台退還剩餘本金（已儲值本金扣除已使用金額），贈送金不退。點數與會員等級照療程訂單計算，儲值本身不計。
  - **權限：** 站台帳號 `stored_value_entries` 有 SELECT／INSERT，其餘四表 SELECT／INSERT／UPDATE；站台權限變為 151 物件、119 可寫入；商城帳號不變。
      - **時機：** 090 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：前台不顯示儲值金，後台「儲值金」頁顯示資料庫尚未套用 091。只執行一次；重複執行無害（CREATE TABLE IF NOT EXISTS）。
      - **指令（root，socket）：** `echo "d01811a57710e144f2ca42fcbd504388c62ae315b20ec662fe5c1160f6a71b03  backend/schema/cosmetic_v2/091-stored-value.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/091-stored-value.sql`。
      - **驗證：** 900 為 tables 150、fk 263、checks 172、triggers 56、wrongDefiner 0；`SHOW TABLES FROM cosmetic_v2 LIKE 'stored\_value\_%'` 五列。
      - **回退：** 只回退後端即可（資料表留著無害）。若已有會員儲值，回退前先確認餘額另行記錄，回退後會員看不到儲值金。
- [ ] **092 低分回覆處理備註與儲值方案上架期間（2026-12-31 新增，baseline-48，增量升級）：**
  - **內容：** `survey_responses` 新增 `follow_up_note`（低分回覆「標示已處理」時可填的處理備註，最多 200 字；改回待處理時清除）。`stored_value_plans` 新增 `start_date`、`end_date`（上架期間，台北日期，兩端都含，可不填；CHECK `chk_stored_value_plan_period` 開始日不晚於結束日）。期間外的方案不顯示給會員、不能線上儲值；後台仍列出（標示未開始／已結束），門市儲值仍可選。
  - **權限：** 不變（站台帳號已有兩表的 SELECT／INSERT／UPDATE）。站台權限仍為 151 物件、119 可寫入；商城帳號不變。
      - **時機：** 091 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：標示已處理照常（不能填備註，填了會提示尚未套用 092）；儲值方案不能設定期間，啟用的方案照常顯示。只執行一次；重複執行會在第一句停下（Duplicate column），不會改動資料。
      - **指令（root，socket）：** `echo "d747187e0e84165450ae1d2f9d1d076aab67bbdaf1edefb88cec1d10860b82a8  backend/schema/cosmetic_v2/092-follow-up-notes-and-plan-periods.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/092-follow-up-notes-and-plan-periods.sql`。
      - **驗證：** 900 為 tables 150、fk 263、checks 173、triggers 56、wrongDefiner 0；`SHOW COLUMNS FROM cosmetic_v2.survey_responses LIKE 'follow\_up\_note'` 一列；`SHOW COLUMNS FROM cosmetic_v2.stored_value_plans WHERE Field IN ('start_date','end_date')` 兩列。
      - **回退：** 只回退後端即可（欄位留著無害）。
- [ ] **093 療程未到紀錄（2026-12-31 新增，baseline-49，增量升級）：**
  - **內容：** 新增 `service_no_shows`（後台每次標示「未到」一列：預約時間、是否扣堂、扣堂時為第幾堂、標示時間與人員；CHECK `chk_service_no_show`；FK 對 `service_entitlements`、`users`）。扣堂＝這一堂視同完成（寫入 `service_session_logs`，最後一堂或單堂會完成訂單）；不扣堂＝取消這次預約，會員可重新預約。會員在「我的療程」看得到自己的未到紀錄，未到次數只在後台顯示。
  - **權限：** 站台帳號 `service_no_shows` 有 SELECT／INSERT；站台權限變為 152 物件、120 可寫入；商城帳號不變。
      - **時機：** 092 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：按「未到」會提示資料庫尚未套用 093，其餘照常。只執行一次；重複執行無害（CREATE TABLE IF NOT EXISTS）。
      - **指令（root，socket）：** `echo "bc43bf880d8d55e1e7e51c01587750149b7881aed3e18d18dbd301c07c81d8a3  backend/schema/cosmetic_v2/093-service-no-shows.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/093-service-no-shows.sql`。
      - **驗證：** 900 為 tables 151、fk 266、checks 174、triggers 56、wrongDefiner 0；`SHOW TABLES FROM cosmetic_v2 LIKE 'service\_no\_shows'` 一列。
      - **回退：** 只回退後端即可（資料表留著無害）。
- [ ] **094 點數活動：手動送點、問卷獎勵與推薦好友點數（2026-12-31 新增，baseline-50，增量升級）：**
  - **內容：** 新表 `point_campaigns`（後台「行銷 › 點數活動」，管理方式比照優惠券：名稱、活動標籤、發放方式〔手動發放 / 問卷獎勵 / 推薦好友・推薦人 / 推薦好友・新會員〕、贈送點數 1～100000、期間、啟用、刪除；CHECK `chk_point_campaigns`）；新表 `point_campaign_grants`（每次發放一列，即發放紀錄；同一事件不重複發；FK 對 `point_campaigns`、`users`；CHECK `chk_point_campaign_grants`）；`surveys` 新增 `reward_point_campaign_id`（問卷選擇的問卷獎勵，FK `fk_survey_reward_point_campaign`）；`survey_responses` 新增 `reward_points`（這份回覆送出的點數）。推薦點數在新會員第一筆訂單完成後才發，雙方都拿；手動發放同一活動每位會員一次。點數立即可用、12 個月到期，沿用既有點數批次（`admin_grant`）與異動紀錄（`adjust`），點數資料表不變。優惠券獎勵照舊，可與點數並用。
  - **權限：** 站台帳號 `point_campaigns` 有 SELECT／INSERT／UPDATE、`point_campaign_grants` 有 SELECT／INSERT；站台權限變為 154 物件、122 可寫入；商城帳號不變。
      - **時機：** 093 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：點數活動頁提示資料庫尚未套用 094，問卷只能送優惠券，推薦好友照舊只送優惠券。只執行一次；重複執行會在 surveys 加欄位那句停下（Duplicate column），不會改動資料。
      - **指令（root，socket）：** `echo "fc2491bb897378ff6fee66ab5a1b16d6e39bfa692f0c71d271201050cbd0f165  backend/schema/cosmetic_v2/094-reward-points.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/094-reward-points.sql`。
      - **驗證：** 900 為 tables 153、fk 269、checks 176、triggers 56、wrongDefiner 0；`SHOW TABLES FROM cosmetic_v2 LIKE 'point\_campaign%'` 兩列；`SHOW COLUMNS FROM cosmetic_v2.surveys LIKE 'reward\_point\_campaign\_id'` 一列。
      - **回退：** 只回退後端即可（資料表與欄位留著無害）。已發出的點數保留在會員帳上。
- [ ] **095 評論送點數（2027-01-01 新增，baseline-51，增量升級）：**
  - **內容：** 點數活動的發放方式與發放紀錄來源各多兩種：`review_rating`（商品評論・評分：送出星等就給，幾顆星都一樣）、`review_text`（商品評論・心得 / 照片：後台審核通過時再給）；每則評論各最多一次。`product_reviews` 新增 `text_submitted_at`（心得或照片的送出時間；活動期間內送出、活動結束後才審核通過的仍會給）。095 之前寫的評論不補送。不新增資料表、約束與權限，既有資料不變。
      - **時機：** 094 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：評論照常使用、不送點數；建立這兩種點數活動時會提示尚未套用 095。只執行一次；重複執行會在 product_reviews 加欄位那句停下（Duplicate column），不會改動資料。
      - **指令（root，socket）：** `echo "a33f3b447ba0e810c5f2420e761aa043b61a734512971c030a99c2a4d3cbacc0  backend/schema/cosmetic_v2/095-review-points.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/095-review-points.sql`。
      - **驗證：** 900 的數字與 094 相同（tables 153、fk 269、checks 176、triggers 56、wrongDefiner 0）；`SHOW COLUMNS FROM cosmetic_v2.product_reviews LIKE 'text\_submitted\_at'` 一列；`SHOW COLUMNS FROM cosmetic_v2.point_campaigns LIKE 'auto\_issue'` 的類型含 `review_text`。
      - **回退：** 先在後台停用這兩種點數活動，再回退後端（欄位留著無害）。已發出的點數保留在會員帳上。
- [ ] **087 包堂加贈、優惠券適用對象與療程首次體驗券（2026-12-28 新增，baseline-43，增量升級）：**
  - **內容：** `service_packages` 新增 `bonus_sessions`（加贈堂數，0～20，CHECK `chk_service_package_bonus`）與 `gift_note`（加贈贈品，最多 100 字）；`service_entitlements` 新增 `bonus_sessions`、`gift_note`、`gift_given_at`、`gift_given_by`（訂單保存加贈內容與贈品交付紀錄）；`coupons` 新增 `scope`（適用對象：goods 商品 / treatment 療程 / all 商品與療程，預設 goods）；`coupons.auto_issue` 與 `member_coupons.source` 加入 first_treatment（療程首次體驗券：像首購券一樣自動發給從未購買療程的會員，限第一次購買單堂療程）。既有方案、訂單與優惠券意義不變。
  - **權限：** 不變（站台帳號已有 `coupons`、`service_packages`、`service_entitlements` 的 SELECT／INSERT／UPDATE）。站台權限仍為 138 物件、106 可寫入。
      - **時機：** 086 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：包堂照常販售（不能設定加贈）、優惠券都視為商品券、療程不能使用優惠券。只執行一次；重複執行會在第一句停下（Duplicate column），不會改動資料。
      - **指令（root，socket）：** `echo "42b2942b6cae070414c23ff7675dcdc04309c53bf851f1a51912bf591e61d3c3  backend/schema/cosmetic_v2/087-treatment-gifts-and-trial-coupons.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/087-treatment-gifts-and-trial-coupons.sql`。
      - **驗證：** 900 為 tables 137、fk 244、checks 162、triggers 56、wrongDefiner 0；`SHOW COLUMNS FROM cosmetic_v2.coupons LIKE 'scope'` 一列；`SELECT COUNT(*) FROM cosmetic_v2.coupons WHERE scope<>'goods'` 為 0。
      - **回退：** 只回退後端即可（欄位留著無害）。若已有適用療程或療程首次體驗券的優惠券，回退後端前先停用這些優惠券。
- [ ] **088 療程後續關懷與問卷：包堂剩餘堂數提醒、療程回訪提醒、後台自建問卷，以及會員註冊時間（2026-12-28 新增，baseline-44，增量升級）：**
  - **內容：**
    - 新表 `service_followup_settings`：一列設定，包堂提醒天數（預設 60，0 為關閉）。
    - 新表 `service_revisit_settings`：每項療程的回訪提醒天數，沒有設定就不提醒。
    - 新表 `surveys`、`survey_trigger_products`、`survey_questions`：後台建立的問卷、題目（單選、複選、下拉、單行 / 多行文字、數字、日期、星級評分、推薦分數 0–10、分類標題）與自動發送的指定商品。內建一份「療程體驗問卷」（開放中，每堂療程完成 3 小時後邀請，30 天內可填，不推 LINE、不送獎勵）。
    - 新表 `survey_invitations`：每位會員每個事件一份邀請，附專屬連結（不需登入即可填寫，也可從 LINE 開啟）。
    - 新表 `survey_responses`：答案（JSON）、填寫方式（邀請 / 公開連結）、送出的獎勵優惠券。
    - `member_coupons.source` 新增 `survey`（填問卷送的優惠券）。
    - `users` 新增 `registered_at`（註冊時間，給會員資料分析使用）。083 之後註冊的會員以同意條款的時間補上，更早的會員維持空白。
    - 提醒與自動邀請由背景工作每 10 分鐘產生。提醒只在站內，LINE 推播要在 `COMMERCE_LINE_KINDS` 列出 `package_sessions_left`、`service_revisit`；問卷邀請是否推 LINE 由每份問卷的設定決定。
  - **權限：** 站台帳號 `service_followup_settings` 有 SELECT／UPDATE；`service_revisit_settings`、`survey_invitations`、`survey_responses` 有 SELECT／INSERT／UPDATE；`surveys`、`survey_questions` 有 SELECT／INSERT／UPDATE／DELETE；`survey_trigger_products` 有 SELECT／INSERT／DELETE。站台權限變為 145 物件、113 可寫入；商城帳號不變。
      - **時機：** 087 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：不會送出提醒或問卷，後台「回訪提醒」與「問卷」顯示資料庫尚未套用 088，會員分析沒有註冊月份，註冊照常（PM2 日誌出現 `apply schema 088` 提醒）。只執行一次；重複執行會在最後的 ALTER 停下（Duplicate column），前面的建表、內建問卷與設定不會重複。
      - **指令（root，socket）：** `echo "296ad8bfe66491684a5a49375be80838c60b7264527db489066560f185ff9357  backend/schema/cosmetic_v2/088-service-followups-and-surveys.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/088-service-followups-and-surveys.sql`。
      - **驗證：** 900 為 tables 144、fk 259、checks 168、triggers 56、wrongDefiner 0；`SELECT package_idle_days FROM cosmetic_v2.service_followup_settings` 一列（60）；`SELECT title,status FROM cosmetic_v2.surveys` 一列（療程體驗問卷、open）；`SELECT COUNT(*) FROM cosmetic_v2.survey_questions` 為 8；`SHOW COLUMNS FROM cosmetic_v2.users LIKE 'registered_at'` 一列。
      - **回退：** 只回退後端即可（資料表與欄位留著無害）。問卷答案是會員與顧客填的資料，不要回退資料庫。
- [ ] **089 問卷低分提醒（2026-12-30 新增，baseline-45，增量升級）：**
  - **內容：** `survey_responses` 新增 `low_score`（任一星級評分 1–2 顆星或推薦分數 0–6 即為低分）、`followed_up_at` / `followed_up_by`（後台「標示已處理」的時間與管理員），以及索引 `idx_survey_response_low`。套用時會把已收到的回覆補上低分標記（之後在後台顯示為待處理一次）。收到低分回覆時，網站會寄信到 `COMMERCE_ALERT_EMAIL`，後台「工作總覽」與「問卷」列出尚未處理的低分回覆。
  - **權限：** 沒有新表與新權限（站台帳號原本就有 `survey_responses` 的 SELECT／INSERT／UPDATE）；站台權限維持 145 物件、113 可寫入。
      - **時機：** 088 之後、重啟含本次功能的後端之前執行。後端若先上也不會壞：問卷照常收件，只是不標低分、不寄提醒，後台顯示資料庫尚未套用 089。只執行一次；重複執行會在 ALTER 停下（Duplicate column），不影響資料。
      - **指令（root，socket）：** `echo "f52c51255d1b200cfc1b8767b6176536f267cc2cf7fd8b08c93c0255e950539b  backend/schema/cosmetic_v2/089-survey-low-scores.sql" | sha256sum -c` 須顯示「正確」/ OK，再 `sudo mysql --default-character-set=utf8mb4 < backend/schema/cosmetic_v2/089-survey-low-scores.sql`。
      - **驗證：** 900 不變：tables 144、fk 259、checks 168、triggers 56、wrongDefiner 0；`SHOW COLUMNS FROM cosmetic_v2.survey_responses LIKE 'low_score'` 一列；`SELECT COUNT(*) FROM cosmetic_v2.survey_responses WHERE low_score=1` 為已收到的低分回覆數。
      - **回退：** 只回退後端即可（欄位留著無害）。
- **正式主機建庫完成（2026-12-01，Step 1 第二次執行，baseline-7）：** 900 = tables 89、fk 182、checks 109、triggers 55、views 1、routines 1、auditView 2、crossFK／wrongDefiner／wrongRoutine 0、rows 0，view 擁有者為 `cosmetic_v2_definer@localhost`；901 以 `cosmetic_v2_app@127.0.0.1`（TCP）執行，auditRows 2；站台帳號權限涵蓋 90 個物件（89 表＋1 view）、58 個可寫入，無 TRIGGER／EXECUTE／ALTER／CREATE／DROP／GRANT OPTION，三個欄位級鎖定權限齊全，`points_redemption_orders` 與 `points_mall_*` 只讀、`products` 無 DELETE；以 `localhost` 登入被拒（ERROR 1045）。兩組資料庫密碼只存在環境檔。1-7 證據：`~/cosmetic_v2_build/build.log` ERROR 0，SHA-256 build.log `a1b51e5d…79869eb`、900-output.txt `9d81410a…f240ff2b17`、901-output.txt `19153cf5…f904fe8683`；第一次失敗的紀錄保留為 `build-attempt1.log`。
- 參考：2026-11-26 已在 MySQL 8.4.13 容器（log_bin ON、trust OFF）以 root 依序執行 010→040、900，並以 `cosmetic_v2_app@127.0.0.1`（TCP）執行 901，上述數值與 GRANT 全部相符，`localhost` 登入被拒。見 `verification/linux-rehearsal-20261126/mysql-900-901.txt`。正式主機仍須照本節逐項執行。

## C. 正式環境設定與金鑰（只確認「已設定」，不在對話中輸出值）

**操作程序（Step 2，2026-12-01 定稿；逐步指令與兩支設定程式見交接文件「Step 2｜新版後端安裝與正式設定」，程式含公司資料，只放在主機 `~/cosmetic_v2_build/`，不進 repo）：** `git pull` 更新 release → `npm ci --prefix backend --omit=dev --include=optional` 並檢查 Sharp PNG／JPEG／WebP → 建立 `UPLOAD_ROOT=/home/chengyi/cosmetic-uploads` 與 `.sku-private`（750）→ `make-env.cjs` 以 `production.env.template` 產生環境檔（保留 Step 1 的兩組資料庫密碼，新產生 `JWT_SECRET`、兩把會員金鑰、報價金鑰；只能執行一次，重跑會停止）、核准檔 `sku-approval.json` 與 `sku-quote.key`（皆在 `/home/chengyi/cosmetic-secrets/`，目錄 700、檔案 600）→ 以 nano 填入三個機密（Brevo SMTP key、LINE Login 與 Messaging API 的 channel secret）→ `check-config.cjs` 以伺服器自己的啟動檢查驗證（核准檔 10 scopes、商城設定、LINE 格式、Brevo SMTP 登入、兩個資料庫帳號與 server UUID），須回 `CONFIG_OK` → `workers/commerce.cjs --check` 須回 `check_ok`。此步**不碰 PM2、不啟動新版**（新舊版 PM2 名稱都是 `cosmetic-api`，切換在維護窗口）。已在 Linux 容器驗證兩支程式（含拒絕重跑、缺機密時 `CONFIG_FAIL`）。
- [x] **Step 2 正式主機執行結果（2026-12-01）：** release `6acd7dd`、Node v24.18.0／npm 11.16.0；`npm ci` 無錯誤；`SHARP_OK png,jpeg,webp`；上傳目錄讀寫正常（750）；`make-env` 產生 368 個配送區域、核准檔有效至 2027-12-31；`check-config` 為 `CONFIG_OK`（10 scopes、商城設定、LINE 格式、匯款說明 4 行、Brevo SMTP 登入、站台與商城帳號連線及 server UUID）；`workers/commerce.cjs --check` 為 `check_ok`；機密目錄 700、三檔 600。舊版 PM2：id 0 `cosmetic-api`，`/home/chengyi/cosmetic_web_pages/backend/server.js`，online，無背景工作程式。
- [ ] **核准檔到期即停止購物（重要）：** `sku-approval.json` 的 `expiresAt` 每次請求都會檢查，過期後購物車、報價與結帳立即停止。首發設為 2027-12-31 23:59:59（台北），須在到期前更新核准檔並重啟；建議與 2028 年日曆更新一起排在 2027 年 12 月上旬，並設行事曆提醒。
      - **提醒：** 行事曆 2027-12-01 與 2027-12-20 各一次。
      - **更新方式（核准檔無簽章，只改日期）：** 先備份 `sku-approval.json`，以 nano 只修改 `expiresAt`（照原格式，例如延至 2028 年底，其他欄位不動），確認權限仍為 600，再 `pm2 restart cosmetic-api --update-env`。驗證：前台加入購物車可進入結帳頁。日期格式錯誤時 API 會啟動失敗，還原備份後再重啟即可。

- [ ] `DB_HOST=127.0.0.1`（帳號 host 為 127.0.0.1，必須走 TCP，不可用 socket／`localhost`）、`DB_NAME=cosmetic_v2`、`DB_USER=cosmetic_v2_app`。
- [ ] **點數商城兌換（2026-11-26 決定首發包含）** 的設定：
      - `POINTS_MALL_CHECKOUT_DB_USER=cosmetic_v2_mall` 與其密碼（040 產生；不可等於 `DB_USER`、不可為 root）、`POINTS_MALL_CHECKOUT_DB_UUID=<@@server_uuid>`；並**明確設定** `POINTS_MALL_CHECKOUT_DB_NAME=cosmetic_v2`（不會沿用 `DB_NAME`，漏設時結帳以 `DB_TARGET_REQUIRED` 保持關閉且不寫日誌，2026-11-26 演練發現）。完整設定以 `backend/deploy/production.env.template` 為準。
      - `POINTS_MALL_SHIPPING_RULE`：`fixed`（固定運費）、`free`（免運）或 `threshold_free:<點數門檻>`，由營運決定。非 `free` 時必須有 `COMMERCE_BANK_TRANSFER_INSTRUCTIONS`，且資料庫中須有**已核准並選用的日曆**（D 節），否則結帳啟動檢查失敗、維持關閉。
      - `POINTS_MALL_FULFILLMENT_ENABLED=true`（兌換商品需走出貨流程時）。
      - `POINTS_MALL_CHECKOUT_ENABLED=true`：**在維護窗口內完成日曆匯入後才設定**（見 H 節第 5 步）。啟動檢查失敗時結帳會自動保持關閉，原因記錄在 API 日誌「points mall checkout stays closed」。
- [ ] `MEMBER_SECURITY_ENABLED`、JWT secret（新產生，不沿用測試值）、Cookie 安全屬性（HTTPS）、CSRF。
- [ ] `COMMERCE_BANK_TRANSFER_INSTRUCTIONS`（正式匯款資訊經人工核對）、`POINTS_MALL_SHIPPING_RULE`、SMTP 正式寄件設定、LINE 相關設定（未啟用者保持關閉）。
      - 2026-12-01 公司資料已齊（實際值與 secret 不記錄於本 repo）：匯款資訊已由網站負責人核對；SMTP 使用 Brevo（`MAIL_PORT=587`，加密欄位留空；登入與專用 SMTP key 取自 Brevo 後台的 SMTP 分頁），寄件人 `service@chengyi-group.com.tw`，網域已在 Brevo 驗證（DKIM、DMARC），測試信已收到；網域 DNS 由 Cloudflare 管理，回信以 Cloudflare Email Routing 轉寄。LINE Login channel、兩個 LIFF（`/liff/member`、`/liff/booking`）、Bot User ID、預約連結（`lin.ee`）已提供並通過程式格式檢查。
      - `TRUSTED_CARRIER_HOSTS`（主機名稱須完全相符、僅 https）：`fmec.famiport.com.tw`（全家，已確認）；黑貓 `www.t-cat.com.tw`、郵局 `postserv.post.gov.tw`、7-11 交貨便 `eservice.7-11.com.tw` 待以實際查詢頁核對。未列入的查詢連結不會顯示給會員，貨號仍會顯示。
- [ ] **訪客結帳（2026-12-03 決定首發包含；不需資料表變更）：** 未登入的顧客可在購物車選「以訪客身分結帳」購買一般商品（點數兌換與療程仍限會員）。後端為每次訪客結帳建立一個無法登入的「訪客購買身分」（`users.role='guest'`，Email 為保留網域 `@guest.invalid`），沿用既有購物車、報價、成立訂單與匯款申報流程，以一般售價計價、不累積點數、不出現在後台會員管理列表；後台訂單列表以「訪客」標示。
      - `FRONTEND_URL` 必須是正式網站網址（例如 `https://<網站網域>`，結尾不加 `/`）：訪客訂單確認信中的「查看訂單與申報匯款」連結（`/guest-order?t=…&o=…`，90 天有效）以此組成；忘記密碼信也使用同一設定。
      - 分享頁（`/api/share/products/:id`、`/api/share/offers`、`/api/share/offers/:id`，商品頁與優惠組合頁的「分享」按鈕使用）也以 `FRONTEND_URL` 組成轉址目標；未設定時預設 `https://chengyi-group.com.tw`。上線後可用 LINE 傳一個商品分享連結給自己，確認預覽顯示該商品名稱與主圖。維護窗口期間 `/api` 只開放公司 IP，LINE / Facebook 抓不到預覽屬正常。
      - 確認信透過正式 SMTP 寄出，內含訂單編號、應付金額、匯款期限與 `COMMERCE_BANK_TRANSFER_INSTRUCTIONS`。寄送失敗時訂單仍成立，頁面會提示顧客記下訂單編號並聯絡客服。
      - 緊急關閉：`.env` 加 `GUEST_CHECKOUT_ENABLED=false` 後 `pm2 restart cosmetic-api`，購物車會提示「目前未開放訪客結帳，請登入會員」；已成立的訪客訂單與連結不受影響。
      - 演練站已驗證（2026-12-03）：商品頁「立即購買」→ 購物車「以訪客身分結帳」→ 成立訂單（#13–#15，NT$ 960＝一般價 880＋郵局 80）→ Mailpit 收到確認信 → 以另一個瀏覽器開啟信中連結直接打開該筆訂單 → 申報匯款後為「待確認」；訪客開啟會員中心其他頁面會被導向登入；後台訂單列表顯示「訪客」。
- [ ] **LINE 會員專區（2026-11-27 決定首發包含）**，需在 LINE Developers 與官方帳號後台準備：
      - LINE Login channel（與官方帳號同一個 Provider，否則 LINE 使用者 ID 對不上綁定）：`LINE_LOGIN_CHANNEL_ID`／`SECRET`、`LINE_CALLBACK_URL=https://<API 網域>/api/line/callback`、`LINE_SITE_URL=https://<網站網域>/`、`LINE_BINDING_ENABLED=true`；Messaging API 的 `LINE_MESSAGING_CHANNEL_SECRET`、`LINE_BOT_USER_ID`（綁定時查核好友）。
      - 在同一個 LINE Login channel 新增 LIFF app：Endpoint `https://<網站網域>/liff/member`、Scope 含 `openid`、Size Full。填入 `LINE_LIFF_MEMBER_ID`（LIFF ID）、`LINE_LIFF_CHANNEL_ID`（該 channel ID，須等於 LIFF ID 的前段）、`LINE_LIFF_LOGIN_ENABLED=true`。
      - 官方帳號圖文選單新增「會員專區」，連結 `https://liff.line.me/<LINE_LIFF_MEMBER_ID>`。
      - 實機驗收（正式網域、手機 LINE）：未綁定 → 以 Email 登入 → 在會員專區綁定 LINE → 回到會員專區；關閉後再從圖文選單開啟應自動登入。管理員帳號不能用 LINE 登入（設計如此）。
      - LINE 推播已於 2026-12-09 開啟（見 G 節「LINE 推播」）。
- [ ] `.env` 權限僅限執行帳號讀取；未進版控。
- [ ] `NODE_ENV=production`、`COSMETIC_ENV_FILE` 指向 release 目錄外的環境檔（0600 或受控 0640；定為 `/home/chengyi/cosmetic-secrets/cosmetic-v2.env`，於 B 節 Step 1-2 建立）；production 不得出現任何非空 `SKU_TEST_*`（否則拒絕啟動）。
- [ ] `UPLOAD_ROOT` 為 release 目錄外的持久絕對路徑，同層 `${UPLOAD_ROOT}.sku-private` 由服務帳號可讀寫、不經 Nginx 對外；兩者都納入備份。
- [ ] `SKU_PROD_*` 旗標首次啟動**全部 false**（僅用於 H 節的後端連線確認，之後於維護窗口內改為全開）；`SKU_PROD_APPROVAL_FILE`（核准範圍、期限、精確 DB host/port/schema）與 `SKU_PROD_QUOTE_KEY_FILE`（獨立 32-byte、canonical base64，不可等於 JWT_SECRET）放在 release 外、0600／受控 0640、父目錄不可 group/world-write。
- [ ] 新 `JWT_SECRET` 生效時，所有 API 程序同步切換（避免舊程序以舊 key 接受請求）；新舊會員 ID 可能重用，切換後所有使用者必須重新登入。

## D. 日曆（人工審閱與核准）

**首發包含點數商城兌換，本節為上線阻擋項目。** 運費匯款的核帳期限（提交後第 2 個工作日 23:59:59）依此日曆計算；沒有已核准的日曆，兌換結帳無法開啟（運費規則為 `free` 時除外）。

- [x] 2026（115 年，245 工作日／120 休假日，raw sha `0edd80d3…`）與 2027（116 年，244／121，raw sha `e30df188…`）由負責人逐日比對 DGPA 公告，簽核 `REVIEW-CHECKLIST.md`。**2026-12-01 網站負責人簽核通過**：重新下載官方檔案 SHA-256 與 MANIFEST 相同（11/20 後未修正）；平日放假日 2026 年 16 天、2027 年 17 天與清單逐日一致，均無週末補班日；`verify` 通過。`MANIFEST.json` 的 `review.status` 已改為 `approved`（僅紀錄，不影響日曆內容與雜湊）。
- [ ] 匯入／核准／選用由專責流程執行；日曆寫入權限不授予站台或商城帳號。目前狀態：檔案審查已核准，資料庫尚未匯入（維護窗口內執行）。
- [x] `REVIEW-CHECKLIST.md` B 節的公司規則已確認（2026-11-26 回覆）：只依政府辦公日曆、補假與小年夜為非工作日、颱風停班的人工處理方式、每年更新 2028 年日曆的負責人（2027 年 12 月下旬前須完成）、匯入／核准／選用是否由不同管理員執行。
- [ ] 日曆操作需要正式環境的管理員 ID，因此在維護窗口內、建立第一位管理員之後，由 DBA 以 `backend/tools/points-mall-calendar-init.cjs` 對 2026、2027 各執行 `import` → `approve --source-confirmed` → `select`（見 H 節第 5 步）。事前在本機執行 `verify` 確認原始檔雜湊。

## E. 管理員與營運資料初始化（全新 Schema 為空）

- [ ] 第一位管理員的建立程序（註冊 → Email 驗證 → 由 DBA 以一次性、可稽核的方式升級角色）已書面化並核准。
      - **後台管理員只有一組**（2026-12-01 決定）：以公司目前的 Email 註冊，姓名欄填 `admin`。舊版可以直接用 `admin` 登入（舊前端沒有檢查 Email 格式），新版登入與註冊都要求有效 Email，而且註冊驗證碼、忘記密碼、變更 Email 都要寄信，所以登入時輸入的是公司 Email，不是 `admin`。
      - **密碼由管理員本人設定**（2026-12-01 確認）：網站負責人在新網站以 Email 註冊（需輸入寄到信箱的驗證碼），註冊時自行設定密碼。網站規則為至少 8 碼、最多 72 UTF-8 bytes、不強制字元組合；管理員帳號建議至少 12 碼、與其他網站不同，並用密碼管理工具保存。
      - **DBA 只升級角色、不碰密碼**：以 `email_canonical` 找到唯一一筆、`is_deleted=0` 的會員，執行 `UPDATE users SET role='admin', auth_version=auth_version+1 WHERE id=<該 id> AND role='member' AND auth_version=<原值>`，確認只影響 1 列（演練站的 `rehearsal.cjs promote-admin` 為同一做法）。資料庫只存密碼雜湊，DBA 看不到密碼。升級後須**重新登入**才會取得管理員工作階段。
      - 之後可在會員中心「帳號安全」→「修改密碼」變更（需再次驗證身分），或用登入頁「忘記密碼」重設。管理員**不能用 LINE 一鍵登入**（設計如此），只能以 Email＋密碼登入。
      - 平日購物與驗收用的一般會員請另開帳號，不要用管理員帳號。
- [ ] 事業部（`is_active=1` 且 `show_in_nav=1` 才會公開）、分類（名稱全域唯一）、商品／SKU、圖片。
- [ ] 點數發放**不需設定**：正式版採固定政策 `commerce-completion-8d-v2`（商品實付每 NT$1 累積 1 點、不含運費、訂單完成後第 8 天生效、有效 12 個月），正式版訂單發點不使用 `points_rules`，該表保持空白即可，不必在後台建立或啟用點數規則（2026-11-27 決定維持固定）。
- [ ] 配送政策（`fulfillment_profile`、核准的配送區域 `縣市|區`）。
- [ ] 點數商城：可兌換的商品／SKU、所需點數、兌換上限與庫存；決定運費規則（C 節 `POINTS_MALL_SHIPPING_RULE`）。
- [ ] **配送通路與運費（2026-11-26 決定，功能已完成）：** 一般商品與點數商城都依配送通路收費，由後台「配送方式」管理（新增、運費、適用範圍、開放／關閉；不可刪除）。訂單保存下單當時的通路名稱、送貨方式與運費，之後修改不影響既有訂單。初始通路：超商 7-11／全家 60、郵局 80、宅配（黑貓／宅配通）130（空清單時頁面有「建立預設通路」按鈕）。運費 0 元的通路在點數商城視為免運。
- [ ] 核准檔 `policy.shippingMode` 必須為 `"methods"`（不再填 `shippingFee`）；`shippingRegions` 仍限制「寄送到地址」的可配送區域，超商取貨不受區域限制。
- 日曆後台管理功能：決定上線後再做（2027 年 117 年日曆公布前完成）；首發由 DBA 以工具匯入 2026、2027。
- [ ] 點數商城每日作業（**沒有自動排程**）：逾期未付運費的兌換單不會自動取消，被保留的點數與庫存會一直佔用。須指定管理員每個工作日到後台點數商城按「檢查逾期與核帳提醒」，確認後批次逾期處理，並處理逾期未核帳的匯款。
- [ ] 療程：時長規則、資源資格、排班。
- [ ] 文章、新聞、Banner、網站設定與圖片：空庫不會自動帶回，逐類決定由誰重建。
- [ ] 商城功能的開啟方式（已決定，2026-11-26）：新版前端（`main.release.ts`）只有在 `COMMERCE_RELEASE_ENABLED=true` 時才會顯示網站，而它要求 10 個 `SKU_PROD_*` 全部開啟，並且郵件、匯款說明、LINE 預約連結都已就緒。因此**不對外逐步開放**，改為在 H 節的維護窗口內一次全開，由公司 IP 完成資料建立與驗收後才對外開放。
- [ ] Sitemap（2026-12-08 改為自動）：商品、療程、文章由後端 `GET /api/sitemap.xml` 在讀取時即時產生（`backend/routes/sitemap.js`，快取 1 小時），上下架不必再更新檔案；`public/robots.txt` 同時指向它與只含 15 個固定頁面的 `public/sitemap.xml`（固定頁面清單在 `shared/sitemap-pages.json`，兩者共用）。上線後確認 `curl -s https://api.chengyi-group.com.tw/api/sitemap.xml | grep -c "<loc>"` 大於 15，且網址都是 `https://chengyi-group.com.tw/…`。Search Console 只能提交自己網域下的 sitemap，API 網域的 sitemap 由 Google 經 robots.txt 讀取，不需手動提交。

## G. 主機、程序與代理

2026-11-30 已實地確認：MySQL 8.4.13 與 `@@server_uuid`、舊版目錄 `/home/chengyi/cosmetic_web_pages` 與 commit `0a29858`、主機 RAM 3.3 GiB、MySQL AppArmor 為 enforce、流量路徑 Cloudflare Tunnel → Nginx 8081 → Express、Port 80／3000 已隔離（見 F 節與本節「API 流量路徑」）。下一項的作業系統與工具版本仍是 2026-11-07 開發者提供的資訊，安裝新版時核對。

- [ ] 重新核對：Ubuntu 26.04 LTS x86_64、glibc 2.43、Node 24.18.0、npm 11.16.0（本機鎖檔以 npm 11.18.0 建立，需實測 `npm ci`）、Nginx 1.28.3、PM2 程序 `cosmetic-api`。
- [ ] 目前後端執行目錄為 `/home/chengyi/cosmetic_web_pages/backend`（正式 repo 的 clone）。新版**不在原目錄就地覆蓋**：另開新目錄取得同一候選 tag、安裝、驗證後，再把 PM2 指向新目錄；舊目錄保留作為回退。
- [ ] Nginx：`/api` 與 `/uploads` 代理至 Express；API 的 404／錯誤不可被改成 SPA `index.html`；TLS 有效；上傳 body limit 足夠多圖上傳；API port 不直接對外。
- [ ] **API 流量路徑（阻擋項目，2026-11-30 發現）：** 舊版回退備份的範圍包含 Cloudflared，表示主機上有 Cloudflare Tunnel。若 `api.chengyi-group.com.tw` 經 Tunnel 進入，Nginx 看到的 `$remote_addr` 都是 `127.0.0.1`，H 節以 `$remote_addr` 做的維護白名單會讓公司也被擋，或讓所有人都被放行。
      - 確認方式：查看 Cloudflared 設定的 ingress 與 DNS 紀錄；從公司網路存取 API，看 Nginx access log 記錄到的來源 IP。
      - 若經 Tunnel：維護白名單改用 Cloudflare 提供的真實 IP（`set_real_ip_from 127.0.0.1;`、`real_ip_header CF-Connecting-IP;`），或改在 Cloudflare 端設存取規則；事前從非白名單網路實測會回 503。
      - **2026-11-30 隔離驗收 PASS**（測試入口 127.0.0.1:8082、測試網域 `api-proxy-check`、`real_ip_header CF-Connecting-IP`、可信來源 127.0.0.1；證據 `/var/backups/cosmetic-nginx-prechange/2026-11-30_21-56-34-maintenance-test`，診斷日誌 `/var/log/nginx/cosmetic-tunnel-diagnostic.log`）：已確認 API 經 Cloudflare Tunnel 進入，IPv4／IPv6 真實來源都能辨識。公司網路 204；手機行動網路與熱點 503；外部偽造 `CF-Connecting-IP` 被 Cloudflare 以 403 擋下且未到 Nginx；外部偽造 `X-Forwarded-For` 503；正式商品 API 200。
      - **2026-11-30 前置工程完成**：Nginx 8081 正式代理建置、API 與商品圖片相容性、Port 80／3000 網路隔離（規則已永久保存）、正式 Tunnel 改經 Nginx、Tunnel 回退與恢復演練、正式維護設定準備、8082 診斷環境清理（證據 `/var/backups/cosmetic-nginx-prechange/2026-11-30_22-36-16-diagnostic-cleanup`，封存 SHA-256 3/3）全部 PASS。Cloudflare 控制台的臨時路由與 DNS 須另行確認已刪除（主機輸出無法證明）。
      - 公司對外 IP 已確認為固定 IP（2026-12-01）。
      - 留待維護窗口正式驗收：正式維護模式與正式 LINE Webhook；新版 Express `trust proxy` 與本機可信代理邊界（本機程序仍可自行送出受信任的 `CF-Connecting-IP`，需靠主機存取控制）；主機實際重開機後的恢復。Nginx Port 80 重複站台的警告仍在，已有網路隔離保護，暫不處理。
      - 程式碼查證：登入、CSRF、會員與 LINE 的 Cookie 都依 `NODE_ENV=production` 加上 Secure，不依賴 `trust proxy` 或 `req.secure`，後端也沒有用 `req.protocol` 組網址，因此代理以 HTTP 連到後端不影響 HTTPS 與 Secure Cookie。正式網域的登入與圖片存取仍在 H 節第 6 步實測。
      - **真實來源 IP（2026-12-11）：** 正式 Nginx 8081 以 `real_ip_header CF-Connecting-IP`（只信任本機 cloudflared）算出訪客 IP，再以 `proxy_set_header X-Real-IP $remote_addr` 傳給後端，並清空 `CF-Connecting-IP`（2026-12-11 以 `nginx -T` 確認）。後端不使用 Express `trust proxy`，改由 `middleware/client-ip.js`：只有來自本機（127.0.0.1／::1）的請求才採用 `X-Real-IP`，其他來源維持連線位址。訪客結帳（每小時 10 次）、療程預約（每分鐘 240 次）、會員變更 Email（每小時 20 次）的 IP 限流因此按訪客分開計算，不再全站共用。**主機上每個代理到後端的 Nginx server 區塊都必須以 `proxy_set_header X-Real-IP $remote_addr` 覆寫此標頭**（目前三個區塊皆有），新增區塊時也要設定，否則訪客可自行偽造。
- [ ] 背景排程 worker（2026-11-26 盤點）：
      - **首發必須常駐：`workers/commerce.cjs`**（PM2 名稱 `cosmetic-commerce-worker`）。每 60 秒執行：逾期未付款訂單取消（實體商品回補庫存）、點數到期生效、點數失效、到期提醒。沒有它，逾期訂單會一直佔住庫存，會員點數也永遠不會生效。
      - 會員 Email 在請求當下直接寄出，不需要 worker。
      - `workers/commerce-local.cjs`、`workers/line-notifications.cjs` 為本機驗收專用，**不可**在正式環境執行。
      - `workers/line-official.cjs`（出貨 LINE 通知）僅在 `LINE_OFFICIAL_ENABLED=true` 時需要，首發未啟用。
- [ ] PM2 使用 `backend/ecosystem.config.cjs`：`COSMETIC_ENV_FILE=<絕對路徑> pm2 start ecosystem.config.cjs`，再 `pm2 save`、`pm2 startup` 讓兩個程序開機自動啟動。
- [ ] Worker 設定（環境檔）：`COMMERCE_WORKER_ENABLED=true`、`COMMERCE_WORKER_DB_UUID=<目標 DB 的 @@server_uuid>`；上線前先執行 `node workers/commerce.cjs --check`，須回傳 `check_ok`。
- [ ] Worker 停止時的處理：結束碼 2（交易結果不明或連錯資料庫）與 3（設定錯誤）**不會自動重啟**，須查看 `pm2 logs cosmetic-commerce-worker` 最後一筆 `halted`／`config_error` 紀錄，確認資料狀態後才 `pm2 restart`。PM2 列表此時顯示 `waiting restart`，但重啟次數不會增加，不能用狀態文字判斷；程式崩潰（結束碼 1）會在 30 秒後自動重啟。需安排有人每日查看 worker 狀態與日誌。
- [ ] 2026-11-26 已在 ubuntu:26.04 + MySQL 8.4.13 的 `cosmetic_v2`（以 `cosmetic_v2_app@127.0.0.1` 連線）實測：逾期未付款訂單被取消並產生站內通知；未到期與已付款訂單不受影響；重複執行不重複處理；DB UUID 錯誤時以結束碼 2 停止；非 production 拒絕啟動；日誌無密碼；PM2 在結束碼 2 時不重啟、崩潰時會重啟。
- [x] **LINE 推播（2026-12-09 開啟）：** 首發時未啟用（2026-11-26 決定首發不提供預約提醒）；2026-12-09 決定開啟，**療程預約提醒（前 24 小時與 2 小時）一併提供**。
      - **開啟程序（已執行）：** 以 LINE Developers 發行 long-lived Channel access token，只寫入環境檔 `LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`；以 `/v2/bot/info` 驗證回 200、`/v2/bot/message/quota` 為 `limited 200`（免費方案每月 200 則）；把上線以來累積的 7 則 `pending` 舊通知標記為 `suppressed`（保留未來的預約提醒）；`COMMERCE_LINE_SEND_APPROVED=true` 後 `--check` 為 `lineDelivery: line`，重啟 worker。
      - **推播類別（`COMMERCE_LINE_KINDS`，空白＝預設）：** 訂單成立、確認收款、已出貨、取件門市關轉、兌換商品出貨、兌換門市關轉、療程提醒；其餘（配送狀態更新、點數、取消、退款等）只留站內通知，後台「通知紀錄」顯示「不推播」。`all` 為全部推播。
      - **訊息內容：** 發送時讀取訂單編號、商品、金額、付款期限、物流業者／門市／單號，附直接開啟該筆訂單的連結；讀不到資料時改送站內通知的短句。
      - **額度用完：** LINE 回 429 時該則記為「寄送失敗」，worker 照常運作（站內通知不受影響）；用到 80% 與 100% 時「工作總覽」顯示提醒並寄信（`COMMERCE_ALERT_EMAIL`）。
      - **收件條件：** 已綁定 LINE、同意通知、未封鎖官方帳號。會員封鎖後再加回好友，系統只恢復好友狀態，通知維持關閉，由會員在會員中心自行勾選「接收出貨通知」。
      - **回退：** `COMMERCE_LINE_SEND_APPROVED=false` 後 `pm2 restart cosmetic-commerce-worker --update-env`。
- [x] **系統狀態提醒（2026-12-09）：** worker 每個週期寫入狀態檔（預設 `/tmp/cosmetic-commerce-worker-<DB_NAME>.json`，可用 `COMMERCE_WORKER_STATUS_FILE` 指定；API 與 worker 須為同一帳號、同一主機）。後台「工作總覽」在 worker 超過 10 分鐘沒有運作、因結果不明停止（halted）、已停止或設定錯誤時顯示「系統狀態需要處理」；環境檔設定 `COMMERCE_ALERT_EMAIL` 時，API 每 5 分鐘檢查一次，同一問題只寄一封。**付款通知（2026-12-22）：** 綠界 notify / info 回呼在 30 分鐘內有 3 則以上被拒（CheckMacValue 錯誤或寫入失敗）時，工作總覽同樣顯示並寄信；計數只存在 API 記憶體，重啟後歸零，同一波只寄一封。`pm2 restart` 造成的 2 分鐘內停止不算異常。

## F. 回退與切換

- [ ] 舊 `cosmetic` 為測試資料，不遷移；切換穩定前不 DROP、不 ALTER 舊 Schema 與帳號 `chengyi`，穩定後另案清除（清除前可留一份傾印備查，非必要）。
- [ ] 回退方式＝把站台設定與程式版本改回舊版並重啟；事先演練一次。
- [ ] **舊版不能用 Git 回退：** 主機上的舊版為 `main` @ `0a29858`（比正式 repo 的 `main` 舊 35 個 commit），另有本機修改與未追蹤檔案。回退時 PM2 指回原樣保留的舊目錄；舊目錄若受損，從下方的檔案備份還原。
- [x] **舊版檔案回退備份與隔離還原（2026-11-30 完成，執行帳號 chengyi＋sudo，執行人員待補登）：**
      - 備份：`/var/backups/cosmetic-rollback/2026-11-30_20-24-08/cosmetic-legacy-rollback.tar.gz`（42,571,564 bytes、1,891 項，目錄 0700、檔案 0600），SHA-256 與可讀性驗證 PASS。範圍：舊版完整專案、本機修改、未追蹤檔案、Git 資料、Node.js 依賴、環境設定、上傳圖片、PM2、Nginx、Cloudflared、MySQL 設定、健康檢查與既有資料庫備份。
      - 隔離還原：還原到 `/var/backups/` 下的臨時目錄，關鍵檔案 25/25、上傳檔 92/92、權限與擁有者 5/5 一致，SQL gzip 2/2 完整，正式環境差異 0。
      - 未覆蓋正式檔案、未啟動還原後的服務、未匯入 SQL、未修改舊資料庫。這不是完整主機映像，也不是資料庫與檔案的原子快照。
- [x] **舊版 MySQL SQL 備份與還原前置驗證（2026-11-30 21:06～21:09 完成，chengyi＋sudo，以 root@localhost 查詢）：**
      - 正式 MySQL 8.4.13，`cosmetic` 共 12 張表，Trigger／Routine／Event 皆為 0；MySQL 健康檢查與 systemd 補驗 PASS。
      - 正式 SQL 備份 `/var/backups/mysql/cosmetic_2026-11-30_18-34-44.sql.gz`（SHA-256 `f7d7b0b8…c966f79a`）；救援 SQL 備份 `/var/backups/mysql-recovery/cosmetic_recovery_2026-11-30_17-25-01.sql.gz`（SHA-256 `ea51eb5b…c2c044`）；gzip 驗證 2/2 PASS。
      - 資料列數基準（21:09 查詢當下，非備份時的原子快照）：articles 3、cart_item 0、news 3、order_items 3、orders 3、payments 2、product_detail_images 58、product_skin_types 99、products 27、skin_analysis_records 2、skin_types 5、users 5，合計 210。
      - 兩份備份都含 12 個 `DROP TABLE`、12 個 `CREATE TABLE`、11 個 `INSERT`：**禁止直接匯入正式 `cosmetic`**。
- [x] **舊版 MySQL 隔離還原演練（Step 0.7b，2026-11-30 23:00～23:01，開發電腦 Docker）：PASS。** SQL 備份 SHA-256 一致；匯入獨立的 MySQL 8.4.13 容器無錯誤；12 張表、Trigger／Routine／Event 0／0／0；12 張表的資料列數與 21:09 基準逐表一致（合計 210）。以隔離設定（資料庫與郵件都指向隔離容器，只開放 `127.0.0.1`）啟動舊後端，8 項基本 API 檢查 PASS，對外寄信 0 封。驗收後已刪除容器、資料卷、SQL 副本、程式碼與臨時密碼，證據只含數量與狀態碼。
      - **舊版回退須連同 `node_modules` 還原：** 舊版 `server.js` 需要 `cookie-parser` 與 `nodemailer`，但 `package.json` 與 `package-lock.json` 都沒有列出（舊主機的 `node_modules` 是另外安裝的）。回退時從檔案備份還原整個目錄，不可對舊版執行 `npm ci`／`npm install`，否則舊後端會啟動失敗。
      - **2026-12-01 3-0 查明：** 這兩個套件實際裝在 **`/home/chengyi/node_modules`**（專案目錄外，Node.js 往上層找到），11/30 的回退備份與舊目錄 tar 都沒有包含。3-0 的最終回退基準 `/var/backups/cosmetic-rollback/final-2026-12-01_21-08-07/` 已補 `home-node_modules.tar.gz`（含 `~/package.json`、`~/package-lock.json`），與 `cosmetic-legacy.tar.gz`、`cosmetic.sql.gz` 都通過 gzip 與 SHA-256 檢查。切換穩定前不可刪除或整理 `/home/chengyi/node_modules`；舊目錄若損壞，兩個 tar 都要解回 `/home/chengyi`。
- [ ] 舊版回退尚未完成的項目：
      - ~~DBA：舊 `cosmetic` 的 SQL 備份還原到隔離資料庫（不可覆蓋正式資料庫），核對 12 張表與 210 列基準。~~ 已於 Step 0.7b 在開發電腦 Docker 完成（見上方）；正式主機只有 3.3 GiB RAM 且 MySQL AppArmor 為 enforce，日後的 SQL 還原演練同樣在主機以外進行。
      - 主機管理者：以還原的檔案與資料庫在隔離埠啟動一次舊後端，健康檢查通過後關閉。（Step 0.7b 已在開發電腦以原始碼＋重新安裝套件驗證過；以備份中的 `node_modules` 在主機上啟動，併入下方的完整回退演練確認。）
      - 回退備份加密後異地保存一份（密碼另外保管）。
      - 記錄外部 Hosting 與 Cloudflare Tunnel 的現行設定，作為回退基準。
      - 依本節完整演練一次版本回退。
      - 維護窗口開始前，再建立一次最終回退基準（檔案＋SQL）。
- [ ] **回退分界：** 只有在新站尚未產生任何真實資料（會員、訂單、付款、庫存、圖片）前，才能直接切回舊版。一旦有新資料，改為關閉新結帳等寫入、保留查詢與取消、向前修復；不得以舊備份覆蓋或 DROP 新資料。
- [ ] **上線順序：** 正式 repo 合併到 `main` 會由 GitHub Actions 自動部署前端（Firebase `live`），而 `main.release.ts` 啟動時必須取得 `/api/commerce/capabilities`，否則整站只顯示「新版網站尚未準備完成，請稍後再試或聯繫客服」。切換一律依 **H 節維護窗口程序**進行。Firebase PR 預覽網址的網域不在後端 CORS 清單內，無法連正式 API，前端驗收改在 H 節以公司 IP 於正式網域進行。
- [ ] 回退前端：在 GitHub revert 合併 commit（再次觸發自動部署），或於 Firebase Hosting 主控台回滾至前一版。

## H. 切換當天：維護窗口程序（2026-11-26 決定採用）

原理：維護期間由 Nginx 讓 API 只對公司 IP 開放。一般訪客開啟網站時，新版前端取不到 `/api/commerce/capabilities`，會自動顯示「新版網站尚未準備完成，請稍後再試或聯繫客服」，即為維護畫面；公司 IP 則可看到完整網站，用來建立管理員、上架資料與驗收。

**維護窗口時長：3 天（2026-11-27 決定）。** 已公告維護時段為 2026-12-01～12-04（2026-12-01 確認；演練站驗收、公司 Email 收信、上架內容皆已確認）。www 導向暫不設定（網址只用不含 www 的正式網域）。

**事前（不影響現有網站）**
- [ ] A～G 節完成；正式 repo 的發布 PR（`release/v2` → `main`）已建立、CI 建置通過，但**尚未合併**。
- [x] 確認公司對外固定 IP（2026-12-01 確認為固定 IP）；驗收人員須使用公司有線網路的電腦。公司已同意驗收時可開 Windows 行動熱點。
- [ ] 手機驗收（LINE 綁定、LIFF 預約、手機版畫面）：公司沒有 Wi-Fi，行動網路的 IP 也不在白名單內。做法是在接公司有線網路的筆電上開啟 Windows「行動熱點」（設定 → 網路和網際網路 → 行動熱點，分享來源選「乙太網路」），手機連上這個熱點，對外 IP 即為公司 IP。
      - 事前向公司 IT 確認可以開熱點；開發筆電已確認有 Wi-Fi 網卡（Realtek 8852BE）。
      - 事前演練一次：手機連熱點後開啟 IP 查詢網站，顯示的 IP 須等於白名單中的公司 IP。
      - 熱點設定強密碼，驗收完立即關閉。
      - 備案：若不能開熱點，在驗收當下查詢手機行動網路的 IP，暫時加入白名單，測完立即移除。行動網路 IP 會變動，且可能與其他用戶共用，因此只作短時間使用。
- [x] 正式維護設定已預先寫好並通過 `nginx -t`（2026-11-30 前置工程「正式維護設定準備」PASS，尚未套用）。**以主機上已準備好的設定為準**；流量路徑為 Cloudflare Tunnel → Nginx 8081 → Express，白名單依 `CF-Connecting-IP` 判斷真實來源。結構如下（僅供理解，不含實際 IP）：

  ```nginx
  # http 區塊
  geo $cosmetic_maintenance_allow { default 0; 公司固定IP/32 1; }

  # Nginx 8081（Tunnel 的 Service URL）的 server 區塊
  set_real_ip_from 127.0.0.1;            # 只信任本機的 cloudflared
  real_ip_header CF-Connecting-IP;       # 以 Cloudflare 提供的真實來源判斷白名單
  location = /api/line/webhook { proxy_pass http://後端; }   # LINE 以簽章驗證，不受白名單限制
  location = /api/logistics/ecpay/notify { proxy_pass http://後端; }   # 綠界貨態通知以 CheckMacValue 驗證（061 起）
  location /api/ {
      if ($cosmetic_maintenance_allow = 0) { return 503; }
      proxy_pass http://後端;
  }
  ```
- [ ] 新後端目錄已安裝並驗證（G 節）；`cosmetic_v2` 已建立且 900／901 通過（B 節）；環境檔、核准檔（10 個 scope 全列）、報價金鑰檔已就位（C 節）。
- [x] 預先公告維護時段（2026-12-01～12-04）；匯款說明、LINE 預約連結、正式郵件設定已人工核對。

**窗口內（依序執行，每步記錄時間與結果）**

> **2026-12-01 定稿的實際操作（Step 3，逐步指令見交接文件「Step 3｜維護窗口當天」，以該程序為準）：** 3-0 最終回退基準（舊目錄 tar、舊資料庫 mysqldump、`~/.pm2/dump.pm2` 備份）→ 3-1 套用 Step 0.5c 準備的正式維護設定（Tunnel → Nginx 8081，依 `CF-Connecting-IP`；開關為 `cosmetic-api-tunnel` 裡 `map $host $cosmetic_api_maintenance` 的 `default`，0→1，3-10 改回 0，`/api/line/webhook` 例外放行）→ 3-2 `pm2 delete` 舊 `cosmetic-api` 後以 `ecosystem.config.cjs` 啟動新版兩個程序（新舊同名，須先刪舊），`pm2 save`／`pm2 startup`；設定已於 Step 2 以 `CONFIG_OK` 驗證，**不再採用下方第 2、3 步的「先全關再全開」** → 3-3 合併 PR → 3-4 第一位管理員 → 3-5 日曆 → 3-6 開啟兌換 →（3-6a，2026-12-03 新增：先執行 052 合併匯款升級，見 B 節，再拉取並重啟含合併匯款的後端）→ 3-7 上架 → 3-8 端到端驗收 → 3-9 sitemap → 3-10 先手動備份一次再解除維護。
>
> **日曆操作需要暫時的操作帳號（2026-12-01 發現）：** `points-mall-calendar-init.cjs` 只能以帳號密碼走 TCP 連線，但正式主機的 root 以 `sudo`（socket）登入、沒有密碼。3-5 改為建立只在該步使用的 `cosmetic_v2_calendar_op@127.0.0.1`（RANDOM PASSWORD），授予 `points_mall_calendar_years／versions／approvals／selections／selection_events` 的 SELECT, INSERT, UPDATE 與 `users` 的 SELECT, UPDATE (id)（供 `FOR UPDATE` 鎖定），完成 2026、2027 的 import → approve → select 後立即 `DROP USER`。此權限組合已在演練站以實際 import、approve、select 驗證全部 committed。
1. [ ] Nginx 套用維護設定並 `reload`；從非白名單網路確認 API 回 503。
2. [ ] PM2 指向新後端目錄，以 `SKU_PROD_*` 全關、`COMMERCE_RELEASE_ENABLED` 未設啟動；從公司 IP 以 `curl` 確認 `/api/commerce/capabilities` 回 200、資料庫連線正常。
3. [ ] 改為正式設定（10 個 `SKU_PROD_*` 全開、`COMMERCE_RELEASE_ENABLED=true`）後重啟；啟動檢查若有任何設定缺漏會拒絕啟動，須修正後才可繼續。從公司 IP 確認 capabilities 回傳 `enabled: true`。
4. [ ] 合併發布 PR 到 `main`，等待 GitHub Actions 部署完成。從非白名單網路開啟網站，確認顯示「新版網站尚未準備完成」；從公司 IP 開啟，確認是新版完整網站。
5. [ ] 建立第一位管理員（E 節程序），到後台「配送方式」建立通路並確認運費，上架事業部、分類、商品／SKU、療程、排班、文章、新聞、Banner。
   - [ ] 點數商城：DBA 以管理員 ID 對 2026、2027 日曆執行 `import` → `approve --source-confirmed` → `select`；在環境檔設定 `POINTS_MALL_CHECKOUT_ENABLED=true` 後 `pm2 restart cosmetic-api`；API 日誌**沒有**「points mall checkout stays closed」，且 `/api/points-mall/checkout-capabilities` 回傳 `enabled: true`。若仍關閉且日誌沒有原因，代表是設定檢查未通過（例如漏設 `POINTS_MALL_CHECKOUT_DB_NAME`），以 `services/points-mall-checkout-production.js` 的 `config()` 對同一份環境檔檢查原因（演練站的 `mall-on` 會自動顯示）。接著上架兌換商品與點數設定。
6. [ ] 公司 IP 端到端驗收：註冊與 Email 驗證、登入、商品購買→匯款→後台核款→出貨、取消、退款；點數商城兌換（扣點與庫存保留→運費匯款申報→後台核帳→出貨；會員取消返點與回補庫存；後台退款；逾期未付以「檢查逾期」批次處理後返點與回補庫存）；療程預約（含無 LINE 會員）、改期／取消、LINE 綁定與 LIFF 預約；**合併匯款**（購物車同時放商品與療程 → 一次結帳 → 我的訂單顯示合計並申報一次 → 後台「確認整筆收款」後所有訂單已付款、療程可預約；另測「只換點數商品＋療程」，確認兌換單運費一併核帳並扣點）；**訪客結帳**（無痕視窗加入商品 → 購物車「以訪客身分結帳」→ 以一般價成立訂單 → 確認信寄達且連結指向正式網址 → 用另一台裝置開啟連結並申報匯款 → 後台核款與出貨，訂單列表顯示「訪客」）；商品／療程／點數商城頁面以手機與電腦各看一次（版面已於 12-03 統一）；會員與管理員權限隔離。驗收用的訂單與帳號於對外開放前取消或標記，不留下會被誤認為真實交易的資料。
7. [ ] 確認 `https://api.chengyi-group.com.tw/api/sitemap.xml` 列出商品、療程與文章（E 節；已改為後端即時產生，不需再 commit sitemap）。
8. [ ] `pm2 ls` 確認 `cosmetic-api` 與 `cosmetic-commerce-worker` 都在執行；`pm2 logs cosmetic-commerce-worker` 有 `started`，沒有 `halted`／`config_error`。第 6 步驗收時建立一筆未付款訂單並將期限調到過去（或等期限經過），確認 worker 會自動取消並回補庫存。
9. [ ] 移除 Nginx 維護設定並 `reload`；從非白名單網路與手機行動網路確認網站正常。宣布維護結束。

**窗口內回退（第 9 步之前隨時可用，尚無真實顧客資料）**
- PM2 指回舊後端目錄並重啟；在 GitHub revert 合併 commit 或於 Firebase 主控台回滾前端；移除 Nginx 維護設定。第 9 步之後改依 F 節「回退分界」。
- [ ] **新 `cosmetic_v2` 每日備份**（腳本 `backend/deploy/cosmetic-v2-backup.sh`、排程 `backend/deploy/cosmetic-v2-backup.cron`；2026-12-01 在開發電腦 Docker 以 baseline-7 驗證 PASS）：
      - **備份範圍：**
        - 資料庫：`mysqldump --single-transaction`，含 Trigger、Routine、Event。只有全部資料表都是 InnoDB 才執行，否則停止。
        - 兩個上傳目錄：`cosmetic-uploads`、`cosmetic-uploads.sku-private`。後者會在第一次上傳 SKU 圖片時建立，還沒有時會略過。
        - `cosmetic-secrets`：環境檔、核准檔、報價金鑰。
        - 三個 `cosmetic_v2_*` 帳號的 `SHOW GRANTS`，不含密碼。
        - 每張表在 dump 前後各數一次筆數；兩次相同就記為 `rowsStable=yes`。
        - 全部檔案的 SHA-256。
      - **存放與保留：**
        - 位置：`/var/backups/cosmetic_v2/<時間>/`，目錄 700、檔案 600，由 root 以 socket 登入 MySQL，不存任何密碼。
        - 先寫到 `.partial-*`，驗證通過才改名，成功後更新 `LAST_OK`，並保留最近 14 份。
        - 下列情況會停止：可用空間不到 2 GiB、資料庫不存在、已有另一個備份在執行。
      - **還原檢查（`cosmetic-v2-backup restore-check <備份目錄>`）：**
        - 只能在隔離的 MySQL 8.4 上執行（開發電腦的 Docker）。來源主機（server_uuid 相同）或已經有 `cosmetic_v2` 的資料庫一律拒絕。
        - 依序執行：
          1. 以鎖定帳號、隨機密碼重建三個帳號。
          2. 暫時給 definer `cosmetic_v2.*` 的 EXECUTE（dump 裡 SQL SECURITY DEFINER 的 view 在 CREATE VIEW 時就需要）。
          3. 匯入 dump。
          4. 撤銷步驟 2 的暫時權限。
          5. 套用備份中的權限，並逐行比對。
          6. 比對結構：89 張表、182 個外鍵、109 個 check、55 個 Trigger，以及 Trigger 內容雜湊（執行 052 後為 90 張表、184 個外鍵、110 個 check；比對對象是備份當下記錄的數值，腳本不需修改）。
          7. 稽核 view 應有 2 列。
          8. 比對每張表的筆數。
          9. 比對上傳檔案數量。
          10. 只列出 secrets 的檔名，不解開。
        - `secrets.tar.gz` 不帶出主機，演練時可以不帶這個檔，缺少其他任何檔案都算失敗。
      - **Docker 驗證結果（2026-12-01）：**
        - 備份→還原 PASS，權限 174 行一致。
        - 含中文、emoji、CRLF、引號、反斜線的文章內容，還原前後 SHA-256 相同。
        - 保留份數的清理正常。
        - 下列情況都正確停止：竄改過的備份、同時執行兩個備份、空間不足、在來源主機或已有資料庫的伺服器上執行 restore-check。
      - **真實還原的注意事項：**
        - 照上面同樣的順序執行。
        - 兩個網站帳號還原後，以環境檔中的密碼 `ALTER USER … IDENTIFIED BY … ACCOUNT UNLOCK`。
        - **遺失 `cosmetic-secrets` 裡的 `MEMBER_EMAIL_HMAC_KEY`／`MEMBER_MAIL_ENCRYPTION_KEY`，會員 Email 就無法讀回，也無法用 Email 登入，等於資料遺失。**
        - 本機備份只能防誤刪與資料錯誤，防不了整台 VM 或磁碟損壞：需要加密的異地副本，與 F 節的異地保存一起處理。
      - [x] **上線前：** 主機管理者安裝腳本與排程並手動執行一次；接著把備份（不含 secrets）帶到開發電腦執行 `restore-check`，結果須為 PASS。此時資料幾乎是空的，目的是驗證主機上的程序。
            - **2026-12-01 完成：** 主機安裝時雜湊 2/2 相符、時區 Asia/Taipei、可用 19 GB；第一次備份 `2026-12-01_20-15-40` 為 `OK tables=89 rows=0 rowsStable=yes uploads=0`，secrets 3 個檔名都在。匯出副本在開發電腦 Docker（MySQL 8.4.13）執行 `restore-check` 為 **PASS**：權限 174 行一致、結構 89／182／109／55、Trigger 雜湊與 baseline-7 相同、稽核 view 2 列。演練後已刪除容器與開發電腦上的副本。
      - [ ] **窗口內：** 第 3-10 步解除維護前手動執行一次，作為驗收後的基準。
      - [ ] **上線後：** 第一週內用含真實資料的備份再做一次 `restore-check`，之後每月一次；演練完刪除開發電腦與主機上的匯出副本。
            - **2026-12-11 第一次（真實資料）：PASS。** 用異地加密副本 `cosmetic_v2-2026-12-11_21-01-54.tar.enc`（套用 064 前的手動備份）在開發電腦 Docker `mysql:8.4`（8.4.13）解密並還原：解密與 SHA256SUMS 相符；權限 3 帳號 192 行一致；結構 106／207／131／55、views 1、routines 1、wrongDefiner 0、triggerSha `9f611f8bf2bc4ade`；稽核 view 2 列；資料 106 表 930 列與備份相同（rowsStable=yes）；上傳 92 檔；secrets 列出 5 個檔名（未解開）。演練後已刪除容器（含資料卷）與下載的副本。
            - 第一次執行時 `mysql:8.4` 映像缺 `cmp`／`diff`，權限比對中止；已補裝 diffutils、清除半途匯入的資料庫與帳號後重跑。`restore-check` 已改為開始前先檢查所需工具，缺少時直接停止，不會匯入一半。
      - [ ] **每天：** 確認 `LAST_OK` 是當天日期，`/var/log/cosmetic-v2-backup.log` 最後一行是 `OK`，與 worker 日誌一起看。
- [ ] **異地加密備份（2026-12-11 新增；腳本 `backend/deploy/cosmetic-v2-offsite.sh`、排程 `backend/deploy/cosmetic-v2-offsite.cron`）：**
      - **做法：** 每天 04:30（每日備份 03:30 之後）取最新一份完整備份，先核對 SHA256SUMS，再在主機上以 AES-256（PBKDF2 20 萬次）加密成 `cosmetic_v2-<時間>.tar.enc`，自我測試能解開且檔案數相同後，以 rclone 上傳到主機以外的儲存（Google Drive、OneDrive、Backblaze B2、S3 等皆可），並附 `.sha256`；確認遠端大小相同才記為完成（`OFFSITE_LAST_OK`）。遠端保留最近 `KEEP_REMOTE` 份（預設 30）。同一份不重送；核對不過的備份不送。副本含資料庫、上傳圖片與 secrets，所以只以加密形式離開主機；腳本不輸出金鑰與內容。
      - **安裝（主機管理者，root）：**
        1. `sudo apt install rclone`，以 `sudo rclone config` 建立遠端（名稱自訂，例如 `gdrive`；授權在本人電腦的瀏覽器完成）。
        2. `sudo install -m 700 backend/deploy/cosmetic-v2-offsite.sh /usr/local/sbin/cosmetic-v2-offsite`
        3. `sudo cosmetic-v2-offsite init-key` 建立金鑰（`/root/.cosmetic-v2-offsite.key`，600）。**立刻把金鑰另存到主機以外**（例如密碼管理器）：主機毀損時沒有金鑰就打不開任何副本。金鑰只在自己的終端機以 `sudo cat` 查看，不貼到對話、Email 或 repo。金鑰建立後不可更換（舊副本需要它）。
        4. 以 root 建立 `/root/.cosmetic-v2-offsite.conf`（600），內容兩行：`OFFSITE_REMOTE=<遠端名稱>:cosmetic-v2-backups`、`KEEP_REMOTE=30`。
        5. 手動執行一次 `sudo cosmetic-v2-offsite`，最後一行須為 `OK <時間> sent as cosmetic_v2-….tar.enc`；`sudo cosmetic-v2-offsite status` 會列出遠端副本。
        6. `sudo install -m 644 backend/deploy/cosmetic-v2-offsite.cron /etc/cron.d/cosmetic-v2-offsite`
      - **還原演練（每月，與 restore-check 一起；開發電腦，全程在拋棄式容器內）：**
        1. 從 Google Drive `cosmetic-v2-backups` 下載最新的 `.tar.enc` 與 `.tar.enc.sha256` 到空資料夾 `C:\drill`。
        2. `docker run -d --name cv2-drill -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -v C:\drill:/drill -v <開發 repo>\backend\deploy:/scripts:ro mysql:8.4`，等 `docker logs cv2-drill` 出現 `ready for connections … port: 3306`。
        3. `docker exec -it cv2-drill bash`，`microdnf install -y diffutils`；`cat > /root/.cosmetic-v2-offsite.key` 貼上密碼管理器中的金鑰（Enter、Ctrl+D），`chmod 600`。
        4. `bash /scripts/cosmetic-v2-offsite.sh decrypt /drill/<檔名>.tar.enc /tmp/restore`，須為 `OK decrypted and verified`（`decrypt failed` 表示金鑰不對，立即確認保存的金鑰）。
        5. `bash /scripts/cosmetic-v2-backup.sh restore-check /tmp/restore/<時間>`，最後一行須為 `RESTORE_CHECK PASS`。
        6. `exit` 後 `docker rm -f -v cv2-drill` 並刪除 `C:\drill`（副本含會員資料與環境檔）。
      - **Docker 演練（2026-12-11，node:24 容器，假的 rclone 以本機資料夾當遠端，`cosmetic-v2-offsite.test.sh`）：** 18 項 PASS：無金鑰／無遠端／無備份時停止、金鑰 600 且不會被覆蓋或印出、只送最新一份且不重送、遠端檔案為加密（非 tar）、解密後與原檔相同、錯誤金鑰拒絕、被竄改的備份不送、遠端保留份數與 `.sha256` 一起清理、status 列出副本。
      - [ ] **每天：** `sudo cat /var/backups/cosmetic_v2/OFFSITE_LAST_OK` 是當天日期，`/var/log/cosmetic-v2-offsite.log` 最後一行是 `OK` 或 `SKIP`。
- [ ] **Cloudflare 快取商品圖片（2026-12-11 新增，選用）：** 後端對公開商品圖回 `Cache-Control: public, max-age=3600`（同一圖片編號永遠是同一個檔案；找不到或未公開回 `no-store`），回應不帶 Cookie。網址沒有副檔名，Cloudflare 預設不快取，需加一條 Cache Rule：
      1. Cloudflare 控制台 → 網域 → **Caching → Cache Rules → Create rule**，名稱例如「商品圖片」。
      2. 條件選 **Custom filter expression → Edit expression**，貼上：
         `(http.host eq "api.chengyi-group.com.tw" and (starts_with(http.request.uri.path, "/api/v2/catalog/assets/") or starts_with(http.request.uri.path, "/api/points-mall/assets/")))`
      3. **Cache eligibility：Eligible for cache**；**Edge TTL：Use cache-control header if present, bypass cache if not**（依後端的 1 小時，`no-store` 的回應不會被快取）；**Browser TTL：Respect origin**。其他設定不動，Deploy。
      4. 驗證：同一張商品圖連續 `curl -sI https://api.chengyi-group.com.tw/api/v2/catalog/assets/<編號> | grep -i cf-cache-status` 兩次，第二次應為 `HIT`；不存在的編號應為 `BYPASS` 或 `DYNAMIC`。
      - **下架商品：** 圖片最多 1 小時後在 Cloudflare 失效。需要立刻移除時：**Caching → Configuration → Purge Cache → Custom Purge**，輸入該圖片網址。
      - **回退：** 停用或刪除這條規則即可，後端不需變更。
- [ ] 點數商城兌換**首發即開放**（2026-11-26 決定）。前提：D 節日曆已審查、管理員已建立、兌換商品與設定已上架、H 節第 6 步兌換流程驗收通過。任一未完成即不對外開放（不得在兌換關閉的狀態下對外上線）。
