# Phase 4 換機開發交接

## 2026-11-15 商城啟動保護

舊商城實作下單即正式扣點，與已確認的付款預留政策不符。商城 runtime 拒絕 `writeApproved=true`；`points-mall-start.cjs --start` 及舊本機組裝器會在取得密碼、連線或寫入 fixture 前停止，`--plan` 顯示 `startAllowed=false`。底層舊 application／SQL adapter 僅保留離線回歸，不得另行組裝啟用。新預留、付款申報、持久化及真實 MySQL 驗收尚未完成；下列早期允許啟動的敘述均屬歷史紀錄。

新增 035 點數／庫存預留審閱草案與未掛載的交易單元；尚未套用或接入任何入口。點數預留可轉成原批次扣點，庫存預留可核對同筆扣點後轉換而不重複扣庫存；釋放會記錄專用異動。仍缺點數釋放、完整核帳／終態證據及既有帳務整合，不能單獨提交或用來解除商城 guard；詳見 `verification/points-policy-review-20261114.md` 的最新更新。

新增未掛載的保留感知批次到期單元，只到期未保留點數並核對重播事件；已到期保留的釋放仍須獨立事件及欠點沖正。舊 worker、候選查詢及其他帳務路徑仍未整合（僅剩保留的批次可能反覆佔據候選），不能因此啟用商城或 worker；尚無真實 MySQL 交易、併發及持久性驗收。

預留釋放的離線計畫已加入來源退款回收、欠點／清償及替代回收的計算與上限核對；輸入關聯不是證據，現有退款／清償流程尚未持久保存所需關聯，亦尚無釋放交易或失效來源處理，不得用此計畫單獨釋放預留或解除 guard。

欠點清償依退款建立時間及識別碼由舊到新；每筆退款內先清償已兌換欠點，再清償預留欠點，同類依建立時間及識別碼排序。離線分配器已加入此規則；036 為受停止保護、未執行且尚不完整的歸屬證據審閱草案，不代表實際清償或持久化已接線。

036 草案已補上反向分配對原流水／修正流水 allocation 的參照、每筆釋放／批次專用到期事件與冪等鍵、同退款 redeemed debt 的唯一 guard，以及釋放事件與原訂單庫存釋放異動的複合 FK；僅是未執行的 schema 提議，仍須真實 MySQL 約束驗證、來源後續退款／作廢設計及交易接線。

## 2026-11-15 P4-4D 測試庫進度

隔離測試庫 `cosmetic_e2e_p4d_full_20261114` 已完成 033；執行紀錄保留在 `.tmp/phase4-p4d/P4D-be2441ad81b3f882.apply.json`，不得重跑。後續已經獨立授權並建立四筆基礎合成資料，詳見下方；這不代表退款交易已完成 MySQL 驗收，也不授權啟動網站或建立其他測試資料。

本機啟動檢查及 release 前端已對齊 `commerce-completion-8d-v2` 與 033 的 CHECK；具預約及點數商城結構的完整 profile 為 75 個 enforced CHECK。以下歷史工具仍固定指向舊測試庫及舊帳號，不得直接用於新庫；新庫 APP 權限、目標驗證、稽核與互動測試仍須完成。

`node tools/phase4-web/p4d-readiness.cjs --plan` 不連線；`--check` 以本機互動輸入 schema owner 密碼，只檢查指定新庫的 033、預約、商城及運送結構，並回報必要基礎資料數量，不執行寫入或啟動網站。這不是 APP 權限或交易驗收。

`node tools/phase4-web/p4d-app-readonly.cjs --plan` 列出新庫暫定 APP 帳號的唯讀基準：供既有資料快照保護使用的 64 張表及稽核 metadata view，均為逐物件 SELECT，禁止全域或 schema 級授權。`--check` 僅在該帳號建立後供互動式唯讀核對身分、權限、可見 schema、75 CHECK 和稽核 view；密碼只在終端隱藏輸入。此檢查不建立或授權帳號、不啟動網站，也不代表交易寫入權限已規劃或通過；完整互動測試仍須另行接線及驗證。實際授權前應確認測試庫只含合成資料，因快照保護需要讀取各表。

商城快照的目前程式契約已包含 033 新增的 `commerce_refund_items`，因此為 64 張表；該表在商城模式仍無新增額度，既有資料亦受快照保護。舊工具仍固定舊目標，且其現行商務結構驗證要求 033；未確認舊庫具備此結構時會停止，不得為通過檢查而遷移舊庫或略過保護。

`node tools/phase4-web/p4d-foundation-plan.cjs --plan` 是不連線的基礎合成資料及逐欄 INSERT 權限草案：兩個測試身分、一個 beauty 事業部、一筆測試用啟用點數規則。點數規則仍須配合測試環境的新版政策開關；草案不執行寫入、不授權、不等於完整網站權限。後續執行器須先確認新庫僅有合成資料且 users、business_divisions、points_rules 均為空，核對精確 APP 權限、取得獨立執行授權，並使用排他執行及持久一次性記錄；交易結果不明時停止、不可重試或清理。

`node tools/phase4-web/p4d-foundation-run.cjs --plan` 僅顯示離線計畫。原獨立 APP 帳號路徑尚未實際執行；既有 APP 路徑已在獨立授權後執行，詳見下方。執行前須確認沒有其他程序操作測試庫，並以 schema owner 的獨立唯讀連線核對 033、表及初始化對象無 trigger；APP 在 SERIALIZABLE 交易中檢查全部 64 表為空。固定的 `.tmp/phase4-p4d/foundation.lock` 以 exclusive create 保存一次性狀態，啟動後無論結果均保留；提交前記錄 `COMMITTING`，成功後記錄 `ACK`。此鎖不能阻擋不遵守約定的其他程序；UNKNOWN、回滾不明或紀錄失敗時停止並人工查核，不重跑、不清理。

`node tools/phase4-web/p4d-account-plan.cjs --plan` 產生上述 APP foundation profile 的逐物件授權預覽，不連線、不建立帳號或執行 GRANT，也不輸出密碼。使用者已同意此限定帳號與權限；一次執行遇到 `ER_ACCESS_DENIED_ERROR`，當時未記錄哪個帳號連線失敗，且未發現 account lock，使用者現要求先建立非 root 管理帳號。此同意不包含執行 fixture 或啟動網站。

`p4d-account-create.cjs` 為本機一次性帳號建立工具，預設僅顯示計畫。執行路徑先用 owner 唯讀核對 033、64 個空的 InnoDB 表及 fixture 對象無 trigger，再核對非 root 管理帳號的伺服器身分、CREATE USER 和各項可授權權限；general log、slow log 或 binlog 開啟時停止，絕不自行修改全域設定。僅建立指定 APP 帳號並逐物件授權，逐句保存 ACK／不明狀態，之後以 APP 實際連線核對權限。固定 `.tmp/phase4-p4d/app-account.lock` 永久保留；失敗或 UNKNOWN 不重跑、不修復、不清理。此工具目前僅通過離線測試，尚未實際建立帳號；執行時須排除其他帳號及測試庫操作，且密碼只在本機隱藏輸入。

使用者另行授權一次使用本機 root 建立並保留 `cosmetic_p4d_provisioner@127.0.0.1`。`p4d-admin-create.cjs` 預設不連線；受控執行只建立該帳號、授予全域 CREATE USER，以及新測試庫逐物件可轉授的 foundation SELECT／逐欄 INSERT，並以新帳號核對精確權限。CREATE USER 為實例全域帳號管理權限，不受測試庫限制；此帳號須妥善保管。固定 `.tmp/phase4-p4d/provisioner-account.lock` 保留；任何錯誤或 UNKNOWN 均停止、不重試、不清理。general log、slow log 或 binlog 開啟時停止，不修改全域設定。此工具僅完成離線測試，尚未實際建立帳號。

本機管理帳號建立曾在 `root-connect` 回報 `ER_ACCESS_DENIED_ERROR`；按程式順序尚未進入帳號建立，不可將它視為 MySQL 驗證成功。`p4d-root-diagnostic.cjs --check` 是獨立的單次唯讀登入診斷，不選擇預設資料庫、不執行帳號 DDL；登入失敗可能受伺服器的失敗次數／鎖定策略影響，須由使用者決定是否進行。它不是原建立流程的重試。

後續 root 唯讀登入診斷通過，但另次建立流程在任何帳號 DDL 之前因 `P4D_ACCOUNT_LOGGING_ENABLED` 停止；當時沒有細分是哪個設定。`p4d-log-diagnostic.cjs --check` 以 schema owner 唯讀回報 general log、slow log、binary log 及 log_raw 的開關，不查日誌內容，也不修改設定。MySQL 8.4 文件說明 CREATE USER 密碼通常會在上述日誌中重寫，但 log_raw 與稽核插件有額外風險；不得僅憑這些開關就認定所有日誌安全或直接放寬 gate。

使用者回報唯讀診斷：general log OFF、slow log ON、binary log OFF、log_raw OFF，因此 slow log 是該次 gate 的阻擋來源。擴充診斷實測 `log_slow_admin_statements=OFF`，可見的 AUDIT 插件為 ACTIVE 的 `sha2_cache_cleaner` 與 `mysqlx_cache_cleaner`；此檢查不涵蓋 server components 或外部監控，不足以推論所有記錄均安全。

使用者另同意一次本機 root 唯讀檢查 components；`p4d-root-diagnostic.cjs --components` 實測回報 `mysql.component` 無註冊項目（`registered=[]`、`otherCount=0`）。此查詢不涵蓋其他載入方式或外部監控，未執行帳號 DDL；不得據此認定不存在其他記錄途徑。

使用者選擇評估獨立 MySQL 實例。唯讀環境檢查發現本機 MySQL 8.4.13 server/client 可執行檔可用，Docker 不在 PATH；檢查時 33387 無 TCP listener、C 槽可用空間約 287 GiB。尚未建立或啟動新實例；現有 033 報告綁定舊實例 UUID／schema，新實例不可沿用為其驗收證據，結構匯入、definer、權限與重新驗證須另行規劃和授權。

使用者提出先檢查既有 `cosmetic_phase4_app` 並評估沿用。`p4d-existing-app-check.cjs --check` 實際回報 `oldSchemaOnlyExpectedDml=true`、`newSchemaVisible=false`、`exactNewFoundationProfile=false`、`grantRows=2`、`activeRole=NONE`。其權限為全域 USAGE 及舊測試庫 SELECT／INSERT／UPDATE／DELETE，未涵蓋新庫或 GRANT OPTION；可見性本身不證明足夠權限，foundation 權限亦不代表完整網站權限。沿用且保留舊權限會使帳號同時可存取新舊庫，與新庫原本獨立 APP 精確授權要求不同，須讓使用者明確決定，不能自行撤銷舊授權。

使用者選擇沿用既有帳號、保留舊庫權限並新增新庫有限權限。`p4d-existing-app-plan.cjs` 僅離線預覽 64 表與 1 view SELECT、指定 foundation INSERT 欄位，不執行任何 SQL，也不是完整網站權限。

`p4d-existing-app-grant.cjs` 一次性 root 授權流程核對 owner 的新庫結構與空表、既有 APP 僅有舊庫授權、root 的本機身分和新庫逐項轉授權限，將 65 條預覽中的 GRANT 逐句記錄後執行，最後以 APP 身分確認舊庫權限保留且新庫權限精確。流程無 CREATE USER、REVOKE 或密碼 SQL；慢查詢日誌保留開啟，GRANT 語句可能留下權限及物件中繼資料。中途不確定時保留一次性記錄並停止，不自動重試或清理。網站接線仍未完成。

使用者已明確同意並執行一次本機 root 授權，實測回報 `P4D_EXISTING_APP_FOUNDATION_GRANTS_VERIFIED`、65 條、舊庫權限保留、未寫入資料列、網站未啟動；一次性記錄 `existing-app-grants.lock` 亦為 `VERIFIED`。勿重跑授權流程。

已為 foundation 執行器增加明確 `--reuse-existing-app` 選項，對既有 APP 驗證舊庫精確 DML、新庫精確 foundation grants、可見資料庫、75 CHECK 和 audit triggers；預設專用 APP 檢查保持不變。最初的 `p4d-app-readonly.cjs --check-existing` 實測在 audit trigger 檢查回報 `COMMERCE_AUDIT_NOT_PROTECTED`，不能認定保護通過或執行 fixture。`p4d-audit-diagnostic.cjs --check` 僅唯讀比較 owner 直接 metadata、owner view 與 APP view，供辨識差異。

實測稽核診斷：owner 直接查詢與 owner view 都有兩個符合預期的 triggers，APP view 為零列；view 為不可更新的 DEFINER view，definer 是 schema owner。新增 `p4d-audit-review.cjs`，僅在既有 APP 的 view 為空且提供精確本機 owner 唯讀連線時，檢查直接 metadata、觸發器完整定義及 definer；不是持續 DDL 監控。既有 APP foundation 交易的 COMMIT 前再次執行 owner 檢查。不授予 APP TRIGGER 權限、不修改 view。

更新後 `p4d-app-readonly.cjs --check-existing` 已實際回報 `P4D_APP_READ_ONLY_VERIFIED`，64 表、1 view、75 CHECK、2 audit triggers、`auditMode=LOCAL_OWNER_REVIEW`、`writePrivilegesVerified=true`，未寫入資料或啟動網站。這只驗證所檢查的權限與 audit metadata，並非真實交易或完整網站驗收；其他 fixture 寫入須另行授權。

使用者另行同意並執行新測試庫一次性 foundation 初始化，回報 `P4D_FOUNDATION_COMMITTED`、run tag `WEB-8908cddd894df5e6`；一次性 `foundation.lock` 為 `ACK`。勿重跑或清理紀錄。`p4d-foundation-verify.cjs --check` 實際回報 `P4D_FOUNDATION_ROWS_VERIFIED`：64 表中有 2 users、1 division、1 active rule，其餘表零列；未寫入資料或啟動網站。尚未驗證測試使用者登入、真實業務交易或完整網站。

互動測試 fixture 的交易開始、提交或回滾結果不明時，會丟棄連線並回報 UNKNOWN，不可重試；已明確確認回滾的資料保護拒絕則保留原錯誤。fixture 執行前可能已建立隔離測試圖片，失敗時保留現場，不自動清除。此工具仍固定使用舊測試庫設定，尚不能用於 P4-4D 新庫。

目前原筆電測試庫已可供後續唯讀開發核對。032 專用工具：`node tools/phase4-web/points-mall-preflight.cjs --check`，互動隱藏輸入 APP 密碼；只查身分、權限、基準及端點／地址欄位 metadata，不掃描會員或訂單資料。`--prepare` 經相同檢查後以 exclusive create 保存 `.tmp/phase4-points-mall/032-local.guarded.sql`，仍含 SIGNAL 停止保護，並不授權／執行 DDL。既有 032 原模板保持不變。完整 Schema 定義、權限與實際 Migration 仍需另外核對與核准。

最新離線補強：點數商城 router factory 已備四種交易接線，但必須明確 writeApproved=true 且具備唯讀報價、原鍵查詢及驗證注入；預設仍關閉、server 未掛載、UI 沒有提交入口。UNKNOWN 會保留且不重試。歷史記錄的兩項點數測試失敗已修復測試替身／新 checkout 目錄處理，沒有修改正式扣點邏輯；本輪未連 MySQL、執行 032 或啟用網站／Worker。不可將此變更視為完整商城交易上線完成。

分支：`fix/phase4-npm-security`。本目錄與相鄰 `../phase4-simple` 是從原 `.tmp` 保存的本機工具原碼；不含密碼、資料庫、圖片副本或日誌。後續使用此版本控管路徑。所有正式開關保持關閉，不自動啟動網站、Worker、Migration 或部署。

## 新筆電

1. Clone 私有 Repository 並切換上述分支。
2. 依專案 Node 版本要求，分別在根目錄與 backend 執行 `npm ci`。不要複製正式 `.env`。
3. 先執行離線測試；不需 MySQL 或憑證：

```powershell
node --test tools/phase4-web/offline.test.cjs tools/phase4-web/interactive.test.cjs tools/phase4-web/release.test.cjs tools/phase4-web/apply-booking.test.cjs
node --test backend/test/commerce-local-worker.test.js backend/test/commerce-worker.test.js backend/test/points-mall-policy.test.js
node tools/phase4-web/server.cjs --plan
```

目前工具固定原筆電的本機測試目標：127.0.0.1:33386、Schema `cosmetic_e2e_phase4_20261108`、UUID `8264d309-dad9-11f1-8f2b-bcfce7f2591c`。新筆電的 MySQL 不會自動具有相同 UUID、帳號或資料；不得遠端連回原筆電、直接放寬 Guard 或重新使用舊 WEB 標記。先建立與核對獨立測試實例，再另行授權調整本機工具的目標與建立合成資料。原筆電的 C: 路徑 SQL 範例也需依新工作區確認，不可直接執行。

## 已取得的證據（原筆電，使用者提供輸出）

- 029–031 六句 DDL 均 ACK；Metadata 59 Tables、59 PK、91 FK、66 ENFORCED CHECK、9 Triggers、1 View。不得在原庫重跑；新機 Fresh Install／Migration 基準需獨立規劃。
- WEB `WEB-07bf922cf8cc45b7`：管理員與會員為該標記小寫加 `-admin@example.invalid`／`-member@example.invalid`；不保存密碼。
- 實體 Family 8/9、SKU 10/11；療程 SKU 12，價格200／會員180。療程規則60分鐘、緩衝0；資源1、時段1。
- 療程訂單5：180元，人工核款後已成立／已付款。申請1核准、正式預約1，版本1，台北2026/11/13 10:00–11:00；占用1、有效暫占0、容量1。
- 通知5及8單次 Mock Worker 與資料庫持久化確認 `mock_sent`；通知6、7、9最後仍為 pending。通知9台北08:00到期，最後核對00:58為 NOT_DUE；到期派送及過期抑制未實測。不得憑本文件宣稱目前資料仍相同或正式 LINE 已送達。
- S4 舊報告與訂單4須保留；原資料庫與完整日誌未上傳。真實測試結果不會隨 clone 移轉。

## 未完事項

- 預約改期／取消、暫占到期、併發容量與提醒過期抑制的真實 MySQL 驗收。
- 點數滿七天生效、一年到期、退款回收與欠點抵扣真實交易驗收。
- LINE LIFF、正式推播與 SMTP、Linux 驗收仍未完成；Worker 不得自動啟動。
- 點數商城納入本次上線：後台逐件設定點數、全點數兌換、運費另匯款；宅配通125、郵局80、7-11及全家60元。商品與運費不累點，取消不延長原批次效期、過期不給寬限。
- 點數商城離線核心、API factory、預設關閉的會員／管理員核對頁與 MySQL adapter 已有程式及離線測試；既有正式路徑仍只支援免運。新 schema、真實交易、正式掛載與交易 UI 尚未驗收，正式兌換不得開啟。

### 2026-11-13 新機離線實作補充

使用者確認本機儲存空間不足，不建立 DB。離線核心包含 fulfillment、snapshot、token、cancellation、application，並有未掛載的 read/write SQL adapter。write adapter 契約已升為 `points-mall-mysql-write-v2`，涵蓋建單、核款、出貨及取消；預設 writeApproved=false，須當輪不超過一小時且與目標一致的 review、schema／權限核對。COMMIT／rollback 不明即 destroy，不重試；等鎖後重驗時間與效期。

取消只限會員自己的未出貨單；逐批次追加 reversal／獨立到期 debit，還原一次庫存並記錄 ledger 關聯，不改原批次效期。共享對帳已支援帶 type 的 signed reversal allocations。欠點、來源退款／回收或 voided 仍拒絕；已收運費保留 paid 並標待人工退款，不宣稱已退款。已有 shipment 的出貨需另行覆核，不覆寫舊紀錄。

API factory 未在 server 掛載，所有交易 POST 仍固定 503。POINTS_MALL_SHIPPING_UI 預設 false；會員配送確認與 `/admin/points-mall/orders` 只供核對草稿及原鍵結果查詢，無交易提交，不新增管理員代取消權限。032 migration 是帶 SIGNAL 停止保護及 FK 型別占位符的審閱模板，未執行；需在獨立主機核對後另產新執行 artifact。

最新後端擴大回歸 **168/168** 通過；前端未改，前次四檔 **31/31**、TypeScript noEmit 通過。adapter SQL 全在 fake connection 執行；不證明 MySQL FK／CHECK、鎖定、併發或 durability。完整範圍及重現指令見 `verification/mysql/phase4-points-mall-implementation.md`。

合成工具預設只顯示計畫：`node tools/phase4-web/points-mall-offline.cjs --plan`；顯式 `--synthetic --scenario=ship` 或 cancel-unpaid／cancel-paid／cancel-expired 僅操作記憶體，不開 listener、不連 DB、不發通知，不是 MySQL 驗收。未連真實 DB、未執行 migration、未啟動網站／Worker／部署。

### 2026-11-13 後台 UI/UX 整理

後台新增工作總覽 `/admin/overview` 作預設入口，並將商品架構、療程及新流程集中於 `/admin/readiness`。既有資料維護工具保留為次要折疊入口，商務頁依核款／預約／退款等工作分區。統一側欄、手機抽屜導覽、品牌與共用表格／按鈕樣式；權限、交易開關及 API 未變更。前端後台／商務／示範回歸 211/211 通過；靜態示例版型與驗證方式見 `verification/ui/admin-experience-20261113.md`。沒有啟動網站或資料庫，沒有部署。

## 安全邊界

2026-11-13 推送前最新驗證：前端 247/247、既定後端與離線工具 168/168 通過。額外點數全套 235/237，兩項失敗及原因見 `verification/prepush-20261113.md`，不得宣稱全套通過。使用者已明確要求開啟前端使用測試，因此本機隔離 demo 服務已於 127.0.0.1:4201 開啟；僅瀏覽器記憶體合成資料，沒有 DB、正式後端、Worker 或部署。

最新 UI 補充：依使用者要求，左側 navbar 已還原原設計。文章表單、圖片、讀取失敗重試與文章／消息／會員操作確認已整理；會員檢測紀錄讀取會在切換、關閉或離頁時取消。最新前端回歸 37 檔、234 項通過，development build 通過；十個桌面／手機靜態版型檢查通過，含會員對話框邊界與初始焦點。這些不替代真實 API、DB 或完整瀏覽器互動驗收。未啟動網站／DB／Worker，未部署。

一小時啟動審查只對當次程序有效，不能以歷史 PASS 替代。所有實際 DDL／Fixture／Worker 執行需符合當輪授權；失敗或 UNKNOWN 停止，不重試、不清理。除上述一次性本機管理帳號建立的明確授權外不使用 root；不使用正式 `.env`、正式 API，不執行 Actions、部署、正式 Worker 或外部通知。金流維持人工匯款，綠界與物流 API 尚未串接。
