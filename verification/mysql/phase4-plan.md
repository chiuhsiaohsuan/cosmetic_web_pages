# Family／SKU Phase 4：全新空庫與正式部署前驗收

決策日期：2026-11-07。狀態：**規劃完成；真實 MySQL／新版固定候選 Linux／正式切換 NOT TESTED；不可直接上線。**

## 1. 本次採用的公司決策

新版使用全新資料庫，會員重新註冊、訂單從零開始；沒有點數、LINE 綁定或舊會員／訂單的遷移作業。商品由管理員從新版後台重新建立、上傳及上架。已批准累點比例為「整筆符合資格消費每滿 NT$1 得 1 整數點」，折抵價值未定，正式點數切換保持關閉。

本文件取代 Phase 3 文件中「必須取得舊庫完整 Schema、migration ledger、歷史 ALTER 才能走上線路徑」的前置條件。那些資料不是**全新空庫**建立與合成驗收的阻擋。仍需掌握將部署的新 MySQL Server 版本／設定、舊環境備份與復原能力，以及舊系統無有效真實交易的公司確認。無須搬資料不等於授權刪舊庫。

舊候選 `family-sku-dd3f973b-3a8a-4bd5-ae8b-d0baf806d245` 維持封存，舊 Linux Run 42296889831 的 19 PASS 僅對該 archive 有效。Phase 3 報告保留歷史事實，不重寫其驗收結果。

## 2. 本輪唯讀檢查結果

|項目|本輪結論|證據／界線|
|---|---|---|
|Phase 3 54 檔|靜態 PASS，54/54 after SHA 相符|[phase3-source-delta.json](phase3-source-delta.json)，40 修改＋14 新增；未改這些檔案|
|新 baseline|48 表、450 欄、48 PK、36 顯式 UNIQUE、54 顯式一般索引、68 FK、48 CHECK、7 trigger|[phase4-schema-static.json](phase4-schema-static.json)；一般索引數不含 MySQL 可能自動補建的 FK 索引|
|FK 靜態相依|未發現父表順序／欄位型別／完整父 UNIQUE 缺漏|文字解析檢查，不等於 MySQL CREATE PASS|
|Runtime SQL|掃描 98 個來源檔、485 SQL 字面值，其中 42 動態 template；856 簡單寫入欄引用及 528 帶 alias 欄引用未發現缺欄|[phase4-runtime-sql-static.json](phase4-runtime-sql-static.json)；非完整 SQL parser，動態 SQL／SELECT 運算／權限／sql_mode 仍需真 DB 路由驗收|
|舊合成 LINE harness|p3_acceptance_identity／p3_acceptance_members 為未封裝的 line-p3-isolation.js 專用表|不應為這兩表污染新站 48 表 baseline；新測試工具不直接沿用舊 harness|
|Phase 3 本機測試|歷史 212 backend＋62 Angular PASS、typecheck/build PASS|本輪沒有重跑，也不轉為 MySQL 或 Ubuntu PASS|

Baseline SHA-256：`4522680e8fe6a0de037d9780346015ec7bb6298b5c2f79ca40d977f3acb8d568`。本輪只新增規劃與靜態證據文件，未執行 app、npm lifecycle、DB 連線或大型回歸。

## 3. Phase 4 執行階段與出關條件

|階段|工作|出關條件|目前|
|---|---|---|---|
|P4-0 範圍固定|確認現金購物、LINE 綁定／通知是否首發；點數／兌換關閉；確認新 DB 方案|具名驗收人、功能旗標表、政策與通知範圍|待決策|
|P4-1 空庫設計審查|依 schema 清單覆核 48 表／7 trigger，處理靜態待核項；準備 bootstrap／測試工具|沒有未處理的首發功能 schema／初始化問題；新候選來源 hash 固定|靜態盤點完成，DB NOT TESTED|
|P4-2 隔離 MySQL 8.4|取得明確授權後建立新 disposable 實例，以合成資料做約束、真交易、併發與失敗注入|全部首發案例 PASS，未做項目明列 NOT TESTED，測試報告綁 source／schema hash|NOT TESTED|
|P4-3 固定候選與 Linux|另授權本機封裝、核對 manifest；另授權私有傳遞／Actions；完整 Ubuntu 新版驗收|固定 archive／來源／測試附件／版本一致，所有必測 PASS|未封裝、NOT TESTED|
|P4-4 完整前後端演練|在隔離 DB 跑實際 Express 與 Angular 全流程；LINE／mail／付款 mock；演練維護與回滾|12 業務流程及切換故障矩陣有證據，不以 SQL double 代替 DB|NOT TESTED|
|P4-5 正式準備|另授權備份、空正式 DB、側邊新版服務、一次性管理員初始化；保持公開寫入關閉|舊備份可還原、新 DB 身份／最小權限／Secrets／磁碟資源／開關核對|未授權|
|P4-6 受控切換與上架|維護窗口切 API／Hosting／Callback；先內部管理員建商品／驗圖，通過後才開放顧客寫入|單一寫入環境、健康／商品／身份／權限驗收及回滾值班到位|未授權|
|P4-7 觀察與點數後續|監控訂單／庫存／outbox／登入；點數另案政策／實作／驗收／授權|首發穩定；點數完整政策通過後另建候選才可啟用|未授權|

P4-2 可以針對經 hash 固定的工作區快照先測；若其後修正任何 runtime 或 baseline，受影響測試須重做。最終發佈候選也要對應完全相同 bytes，不能拿變動中的工作區結果替代固定 archive 驗收。

## 4. 從零開始的 12 項業務驗收

詳細案例與 PASS／FAIL 在 [phase4-integration-matrix.md](phase4-integration-matrix.md)。驗收以新建資料為前提，不匯入舊會員、訂單、圖片或 LINE 身份。

1. 新會員：Email 驗證→註冊→重複 canonical email 拒絕；密碼只有 hash 入 DB。使用 mock mailer／隔離 mail sink，不能用 MAIL_DISABLED=true 宣稱成功寄驗證碼。
2. 登入及權限：登入／登出、CSRF、會員越權拒絕、停權與 auth_version；管理員角色從 DB 驗證。換庫須換 JWT secret，避免相同自增 ID 接受舊站 token。
3. 分類→Family→SKU：由 admin 建 beauty／food／agriculture 分區、群組、分類；驗父子分區一致、重複 code／slug／spec 拒絕及樂觀版本衝突。
4. 圖片：合成 PNG／JPEG／WebP→staged→attach→公開可見；私人圖片、非法檔與失敗清理另驗。
5. 價格／庫存：一般29.99、會員19.99、庫存5；調整有 movement／版本／原因，不能透過 UI 偽造價格或負庫存。
6. cart→Quote v2→下單：會員／guest 行為、報價到期／重算、同 key 重送及不同 payload 衝突。
7. 金額／庫存：2 件會員小計39.98，測試核准運費80總119.98；獨立 connection 競爭不超賣；DB 與 UI 都對帳。
8. 付款：匯款申報與 admin 確認、非法金額與重複拒絕；此流程不是刷卡金流，不假設存在第三方付款整合。
9. 出貨：付款／取消競爭、首次時間保留、訂單與 outbox 同交易、mock worker 去重；不發 LINE。
10. 點數：只有「1 元1點比例」已批准，其餘用明確 test-only 假設。先整筆加總後取整，快照與 ledger 冪等；正式路徑應保持 disabled。不是正式核發驗收完成。
11. LINE：以 fake identity／signed mock webhook 驗 state／nonce／PKCE、好友確認、綁定唯一、解除、通知選擇與 unfollow 去重；不呼叫 provider。
12. admin 查詢及紀錄：核對訂單／付款／出貨、catalog_admin_audit、sku_inventory_movements、line_binding_audit、member_security_audit、points_admin_audit。現有系統沒有已證明覆蓋每個管理員訂單操作的通用 audit table，若要求全操作 actor／before／after 稽核，須列額外缺口，不能以 outbox 冒充。

## 5. 新固定候選準備條件

沿用尚未建立的建議 ID：`family-sku-178e4eed-869d-466f-aa43-82f43e19f0e0`。目前只是提案，**沒有 archive SHA、新 manifest 或核定檔數**。

- 核准明確 source allowlist，包含 Phase 3 的新 runtime helpers；測試／工具用獨立 hash 附件。54 檔是本輪修正範圍，不是完整網站候選內容。
- `scripts/package-sku-release.cjs` 會遞迴收錄目前工作區的允許目錄、隨機生成 ID 並寫入 release metadata；不能把它當 dry-run 執行。本輪僅閱讀。後續封裝前要審核其他未提交內容，拒絕 symlink／secrets／uploads／DB data／測試 fixture。
- 該腳本目前排除 `backend/workers`。若首發需要真 LINE outbox 發送，必須另審核 `backend/workers/line-official.cjs` 及相關依賴的封裝與部署；不能以 services 檔存在就宣稱有可運行 worker。舊 local mock worker 不是正式 worker。
- `verification/UBUNTU_DEPLOYMENT.md` 有歷史候選／舊狀態敘述，正式候選內部署手冊要更新，清楚引用本次「新空庫」計畫。保留舊 archive 不變。
- baseline 含 7 個 triggers，正式 provisioner 權限／definer 保留與 restore 必須演練；不能只數表。
- 不更新 lockfile；乾淨建置，明確記錄 Node／npm、依賴、產物／source hash。舊 dist 不直接沿用。
- Linux 重跑包括 SHA／manifest、ubuntu-26.04、CPU／glibc／Node24.18／npm11.16、前後端 npm ci、隔離 lifecycle、Sharp、uploads、production startup／拒絕條件／功能旗標、Angular build／production=true／Firebase dist／bundle API。隔離失敗即停止；`ignore-scripts`＋offline rebuild 的未涵蓋 lifecycle 清楚標示。
- 原驗證 workflow 固定舊 ID／hash／470 檔，不能沿用舊 PASS 或偷偷修改舊候選。本輪未改 workflow；新版 harness 更新、私有上傳與手動執行需各自明確授權。

## 6. 更新後的阻擋與政策

**首發所有情況必須通過：**新 baseline 真 MySQL 建表與約束、真交易／併發／rollback、完整前後端流程、新固定候選 Linux、admin 初始化、舊備份及有效資料確認、單一寫入切換／回滾、商品與圖片上架驗收。無需舊庫 migration ledger；新空庫的 install ledger／hash／備份仍要建立。

**首發架構待確認：**新 DB 在同 Server 新 schema、同主機獨立實例或獨立主機；實際 MySQL 8.4 patch／資源；PM2 首發單程序；外網保護；LINE 綁定／真通知是否首發；可接受停機、RPO／RTO、觀察期與舊備份保留期限；新管理員身份與正式操作稽核要求。

**點數專屬阻擋：**運費／折扣後合格消費基數、核發時點、成熟時間／最低金額、退款撤點／部分退貨／欠點、期限、折抵價值／上限／併用、點數商品再累點、SKU lifetime 限額範圍。現碼預設期限與 test-only 排除運費不是公司批准政策。

新庫排除了「搬舊系統點數／LINE／舊訂單」問題。但若先以點數關閉營運、日後才啟用，**新庫中啟用前已存在的訂單**仍需明確 eligibility／生效版本方案，不能偷偷追溯核發。正式 P1 目前只有 test-only 路徑，屆時需另行正式開關／版本切換實作與新候選。

點數保持全關、頁面如實標示未開放且其關閉路徑驗收通過時，未決折抵政策只阻擋點數功能，**不再自動阻擋現金購物網站**。若公司首發宣傳保證累點，則必須先完成該政策與功能驗收，不能一面宣傳一面靜默不核發。

## 7. 建議下一步明確授權

建議只先授權 P4-1／P4-2 的**本機獨立 MySQL 8.4 合成測試準備與執行**：指定新測試目錄／非3306 loopback埠／新 cosmetic_e2e_* schema／版本或 binary digest／CPU與磁碟額度；容許一次性初始化 48 表＋7 triggers、合成 fixture DML、併發與故障注入、local fake mail／LINE、產出非敏感報告、停止新測試程序。需明確指明可否在該 disposable DB 內做負向 UPDATE／DELETE／KILL／故障測試；禁止觸及任何既有 DB／資料目錄，測試結束資料保留，刪除另授權。

此授權**不包含**下載安裝工具（若缺再單獨說明）、雲端實例、私有上傳、封裝／commit／push／Actions、正式備份／SQL／Secrets／PM2／Nginx／Firebase／LINE Console 或正式發信。先取得版本／埠／目錄等可審核目標，再開始執行。

部署架構、切換與回滾詳見 [phase4-cutover-runbook.md](phase4-cutover-runbook.md)。商品、管理員與 LINE／點數初始化詳見 [phase4-initialization.md](phase4-initialization.md)。
