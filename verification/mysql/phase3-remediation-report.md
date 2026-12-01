# Family／SKU H2、H3、H4、P1 本機修正報告

日期：2026-11-07。此文件記錄本機程式修正與合成測試，不是正式 Migration 或部署許可。

## A. 修改摘要與根因

基準為固定候選 `family-sku-dd3f973b-3a8a-4bd5-ae8b-d0baf806d245`，不是 Git HEAD。修正前已對照候選中的 backend／src／shared 原始碼；工作區既有其他未提交內容未清除。下列修改只寫入本機開發檔案，沒有變更封裝內的 470 檔。

|項目|確切根因|已實作|仍未驗證／未開放|
|---|---|---|---|
|H2|runtime 讀寫 orders.shipped_at、shipments.source、shipments.status_updated_at，但空庫 baseline 缺欄|空庫補 nullable/default NULL 欄位；新增唯讀 schema gate；dispatch 同 connection、同事件時間更新訂單及物流，保留首次時間及既有 outbox 去重|真實 MySQL DDL／鎖／故障恢復 NOT TESTED；status_updated_at 業務語義待確認|
|H3|baseline 缺會員限額三欄、CHECK、查詢索引，複合 FK 名稱與 gate 不一致；只驗名稱不足|補空庫契約；CHECK 拒絕部分 NULL／無效組合；gate 驗欄位、CHECK 定義與 enforcement、FK 三欄順序與引用／動作、父 UNIQUE、子非 UNIQUE 完整可見索引與 session FK enforcement|MySQL 實際 CHECK 正規化及 metadata 相容性、約束執行、會員 lifetime 併發 NOT TESTED|
|H4|SKU subtotal／quote 捨去小數、前端只接受整元，其他路徑使用浮點金額加總或比較|前後端 Money 使用 BigInt cents；cart／quote／checkout／訂單快照／付款比較與寫入統一；顯示兩位小數；calculationVersion=2|新版 Ubuntu、真實 MySQL DECIMAL round-trip、瀏覽器視覺 NOT TESTED|
|P1|既有 calculateEarn 由 active points_rules 的 earn_points/per_amount 集中控制；直接改 active 比例會影響尚未發點的舊單|獨立 Earn Policy 整筆合格 cents 加總後 /100n；新單測試路徑保存不可覆寫的規則快照；沿用 ledger/account lock/event key／既有成熟規則；已提交 ledger 先重播|正式切換 POLICY PENDING，僅明確 test 設定可用新版路徑；舊 pending 訂單版本交界仍阻擋正式啟用|

### 金額及點數邊界

- Money 範圍 0 至 2147483647.00（214748364700n cents），數量須為安全整數，乘加結果也檢查上限；拒絕負值、空白、分隔符、超過兩位小數、字串指數及無效型別。
- 對舊 API 的 number 輸入只在邊界相容；計算使用 cents，DB 使用 fixed-2 字串，BigInt 不直接 JSON.stringify。舊數字 DTO 保留數字型別，只在呈現邊界轉換；SKU 金額字串契約保留。
- 付款額外檢查原始 JSON amount 數字 token，拒絕 `1e3`、`-0`、超精度被 JSON number 四捨五入的寫法；僅保存有效與否布林，不保留原始 body。
- 19.99×2=39.98；一般價 29.99×2=59.98，折扣 20.00，加運費 80.00 得 119.98。現行 SKU shipping policy 的整元限制沿用，沒有自行開放新的小數運費政策。
- 新累點：19.99→19、39.98→39、100→100、199.99→199、1250.50→1250、0.60+0.60→1。點數保持整數，不是貨幣，也不表示 1 點可折 1 元。

## B. 修改檔案、函式與影響

機器可讀的逐檔 before／after SHA-256 在 [phase3-source-delta.json](phase3-source-delta.json)：40 個既有檔修改、14 個新增程式／測試／工具檔。這是本輪差異證據，不是新版 release manifest；不包含建置產物及本輪說明文件。逐檔用途見 [phase3-file-impact.md](phase3-file-impact.md)。

本輪另新增本報告、逐檔影響表、隔離測試計畫與差異 JSON。Production build 更新本機 dist 產物，但未複製到任何 release candidate。不能將目前工作區全部未追蹤檔案當作本輪變更或直接打包。

## C. 相容性與資料保護

1. API：路徑、既有 DTO 名稱及 legacy 數字金額輸出保留；付款接受舊數字及 canonical 字串，但非法精度／指數原文被拒絕。新增 `ORDER_COMMIT_UNKNOWN` 503、`outcome:unknown`、`retryAllowed:false`，不得自動換 key 重送。出貨 schema 未就緒回 503；不洩漏原始 SQL 錯誤。
2. Quote：維持既有簽章、用途與到期框架，另加 calculationVersion=2，沒有把算法版本充當 API／Schema 版本。未成交舊算法 token 回 `SKU_QUOTE_RECALCULATION_REQUIRED`；同 key 已成交結果先重播，不重新計價扣庫存。Points token codec 不因此改版。
3. Schema：空庫仍 48 表；新增 H2 三欄、H3 三欄及 CHECK／索引，並使用 canonical FK 名稱。P1 新增 orders.points_earn_policy JSON NULL 與 object CHECK。這些 CREATE 定義只適用未建立的空庫，沒有產生正式 ALTER 或執行 SQL。既有 DB 不能靠重跑 baseline 升級。
4. H3 舊 FK 名稱 `fk_points_redemption_item_identity` 僅在三欄 identity、引用表／順序／RESTRICT 或 NO ACTION 完整一致時相容。不能靠同名錯誤 FK 過關。order_item_id 保留 nullable，三限額欄全 NULL 表示未設定，不是 unlimited；runtime 原有拒絕未設定 Offer 規則不變。
5. 歷史資料：未讀取或改寫正式資料；完成訂單、價格快照、付款與已發點 ledger 不重算。不補造歷史 shipped_at/source。不更新 active points_rules，不回填舊單政策。
6. P1：預設沒有 POINTS_EARN_POLICY_VERSION 時，舊建單流程不查詢新欄位，既有比例／核發流程保留。新政策只容許 NODE_ENV=test 與明確合成政策設定；production 即使設定新版 VERSION 仍拒絕切換。內部 points_earn_policy 從訂單 detail DTO 排除。
7. Commit 不明：付款／訂單不宣稱已 rollback；由既有訂單、付款、request key／ledger 狀態查核後恢復。模擬已提交但 ACK 遺失的發點重送只讀回原 ledger。真正斷線與 commit 邊界需隔離 MySQL 故障注入，沒有新增自動盲重試。

## D. 實際測試結果

本機 Windows、Node v24.15.0、已安裝 npm 11.12.1；沒有下載依賴。不是 Ubuntu 26.04、Node 24.18.0／npm 11.16.0 的新版驗收。

|檢查|狀態|範圍／證據|
|---|---|---|
|後端定向 14 檔|PASS|212 tests，0 fail／skip；node --test；tmp/phase3-backend-final.log|
|Angular 定向 7 檔|PASS|62 tests；Money、SKU cart／catalog／preview、legacy cart、points guard／會員頁；tmp/phase3-frontend-final.log|
|JS／CJS 語法|PASS|本輪 26 個檔 node --check|
|Angular TypeScript|PASS|tsc -p tsconfig.app.json --noEmit；exit 0|
|Angular Production Build|PASS|ng build --configuration production；exit 0；tmp/phase3-build-final.log|
|隔離 schema probe 未授權拒絕|PASS|移除測試 DB 相關變數後 exit 2，無 connection；目標 guard 另有單元測試|
|原始候選 archive／manifest|PASS|SHA 及候選 470 檔逐檔一致；不以新工作區替代|
|新版 Ubuntu／Sharp／namespace／uploads／production startup／bundle 驗收|NOT TESTED|舊 Run 42296889831 的 19 PASS 只屬舊 archive|
|真實 MySQL DDL／CHECK／FK／DECIMAL／InnoDB 交易與併發|NOT TESTED|SQL double／純 AST 真值表不能證明 DB 引擎行為|
|真實連線中斷／COMMIT ACK 遺失／Migration 失敗復原|NOT TESTED|只有 mock 故障測試|
|全 UI E2E／R2／RWD 視覺／外部付款與 LINE／SMTP|NOT TESTED|未執行、未呼叫正式服務|
|正式資料升級與新政策啟用|NOT TESTED|缺正式結構與業務決策，未授權|

後端 14 檔：product-pricing、money-precision、sku-cart、sku-orders、sku-money-checkout、sku-orders-legacy、sku-points、schema-remediation、points-foundation、points-lifecycle、orders、isolated-schema-guard、sku-production-config、sku-safety（皆 backend/test/*.test.js）。測試中的併發是 SQL double，不是 InnoDB PASS。

Build 有既有警告：Categories 未使用 AdminState import；admin-orders.css 14.10 kB 超過 11 kB warning budget（未超過 15 kB error budget）。未為消除警告改動 UI 或放寬 budget。

## E. POLICY PENDING

已確認的只有「整筆符合資格消費，每滿 NT$1 累積 1 整數點」。以下不能由技術測試代為核准：

- 運費是否累點；折扣後哪些消費符合資格。
- 付款確認或訂單完成才核發；測試從既有合成 active rule 固定 grantEvent、minOrderAmount、maturityDays，不替公司選新時點。
- 退款／部分退貨／取消的撤點與欠點處理；保留既有流程，不擅自建立新政策。
- 舊 pending 訂單的規則版本、生效界線及是否改採新版；不以部署時間隱式判定。
- 點數期限、成熟等待、可折抵方式／價值、每次上限、部分使用及點數商品是否再累點。
- status_updated_at 表示狀態真正變更或任意配送資料編輯；本輪保留既有「編輯即更新」語義。
- SKU 兌換 sku_lifetime 的身份範圍、商品／SKU 合併與歷史數量計算；本輪不改限額商業語義。

測試使用 shipping=excluded、oldOrders=preserve 只是合成設定，並非公司政策。test-only 新政策要求明確 TEST_APPROVED、POINTS_ENABLED、新版 VERSION，且既有 active rule 比例為 1/1；未建立或啟用任何正式規則。正式啟用前要另行審核切換實作，不能只把 NODE_ENV 改成 production。

## F. 新候選準備與部署阻擋

建議新 Release ID：`family-sku-178e4eed-869d-466f-aa43-82f43e19f0e0`，目前僅提案，未建立 archive、manifest 或遠端 Release，不具有新 SHA／檔案數。

封裝前須人工審查本輪差異與既有工作區內容，明確 allowlist 原始碼／建置設定／工具／測試。不沿用 470 檔數或舊 hash。新 baseline 不可冒充舊候選 migration。新增 runtime module 與共享資料的依賴需納入正確封裝範圍；測試若獨立交付，也須固定 hash。

新版需完整重新跑原 Linux 19 項驗證：固定 ubuntu-26.04 x64、Node 24.18.0、npm 11.16.0、archive SHA／manifest、乾淨 npm ci、網路隔離 lifecycle、Sharp、uploads、production 安全拒絕與開關、Angular／Firebase／bundle。現有 validator 有固定候選 hash／檔數及舊程式 guard，必須針對新版 review 後調整，不可修改舊 Run 或降低規則來取得 PASS。本輪沒有修改／啟動 workflow。

MySQL 隔離需求與後續 PASS／FAIL 標準見 [phase3-isolated-test-plan.md](phase3-isolated-test-plan.md)。正式升級仍缺 MySQL Server 版本、去識別純結構（含 collation、engine、CHECK/FK enforcement、索引／trigger）、migration ledger、歷史 SQL、非敏感衝突統計、容量／鎖時間預算、備份及復原驗證。不產生宣稱可用於正式 DB 的 ALTER。

## G. 最終結論

- H2、H3：本機 runtime／空庫契約修正完成；真實 MySQL 仍未驗證，正式升級未完成。
- H4：目標計算與前後端整合完成，定向測試／Production Build 通過；新版 Linux／DB 驗收未完成。
- P1：精確整數計算、合成新單版本快照與去重整合完成；正式切換仍封閉，業務待決項阻擋啟用。
- 必須建立新候選，不能重用舊候選驗證結論。
- 可以進入「取得隔離 MySQL 環境及明確建立／執行授權」階段；本輪沒有建立或修改資料庫。正式 schema 缺件不阻擋純合成空庫實測，但阻擋既有正式 DB 升級驗收。
- **不可正式部署。** 需先完成新版 Linux、隔離 MySQL、政策確認及可審核的正式 Migration／復原方案。

原始 archive SHA-256：`a30064973757cafc4579638a44561f587f50b3108b785c7c513f4b54c9ee4b4a`。原始 manifest SHA-256：`c5fa93821e4f5aa07ebcb253a61fd3b30cfee7b258f628ab68e5032222cb23f0`。
