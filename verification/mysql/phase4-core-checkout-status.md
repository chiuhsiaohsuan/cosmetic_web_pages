# Phase 4 核心交易接合（2026-11-19）

## 本次接合

`backend/services/points-mall-checkout.js` 是未掛載 HTTP 的隔離目標候選 Service。
組合時必須提供 pool、verifyTarget、運費規則；沒有預設連線或環境開關。
verifyTarget 必須確認隔離目標及 038；此 callback 是待隔離測試時提供的目標審核接點，不能以常數 true 當作真實驗收。

- redeem：同一交易鎖定帳戶、完整商品目錄與 offer；逐 SKU 驗證價格、版本、期間與會員限制。
  新增一張原始 orders、各 order_items 與一筆 038 訂單級 sidecar；總點數 Hold、reserveAll 與完整性檢查一起提交。
- 運費由伺服器組合設定 `fixed`、`free` 或 `threshold_free + pointsThreshold` 決定。
  門檻明確以本單總點數計算。客戶端只能確認 expectedShippingFee，不能指定免運。
  免運先以 038 的 reserving_no_payment 暫態建立，再消耗點數 Hold、綁定 debit、消耗庫存 Hold，最後一起 COMMIT。
  不新增匯款資料、審核事件、日曆快照或付款期限。
- 付運費保留點數與庫存，createdAt + 24 小時是原始且不可延長的期限。
  submit 接既有 Calendar.submit，保存每次 payments 報告與版本選擇快照。
  confirm 重驗 Calendar.verify、金額、時間、債務，再消耗原始點數 Hold 與庫存 Hold，庫存不再次扣減。
  reject 保留報告歷史、清除 active payment、回到原付款期限；核帳收據詳細資料寫入不可變 audit。
- cancel / expire：只處理未報帳的 awaiting_payment；有報帳則須先由管理員核對及退回。
  庫存單次釋放事件、每項返庫、點數 Hold 釋放及到期點數註銷同交易完成。
  expire 是明確管理員命令，沒有啟用背景工作。
- refund：管理員處理已扣點且未出貨的整單退款；還原原始 debit allocations，維持原到期日。
  已過期部分於同一交易 reversal + expire，不能成為新可用點數；每 SKU 一次 approved_return。
  已消耗 Hold 及 paid/no_payment_required 狀態保留為原始付款證據，orders 改為已取消，audit 記錄退款結果。
  付運費案件回傳 shippingRefundRequired，尚未執行現金返還。
- order_requests、訂單鎖、狀態與 active payment 比對、穩定 ledger/movement key 防止重複扣抵或釋放。
  COMMIT／ROLLBACK 結果不明會停止後續寫命令；lookup 仍可唯讀查已提交結果，不能自動重試。

032 fulfillment 固定運費 CHECK 與單 SKU envelope 不適用本流程。
新流程使用 038 sidecar、order item snapshot、payments 和既有不可變 audit，沒有改動 032 或其他 Migration。
既有單 SKU application、read/write adapters、runtime 與 HTTP 路由沒有切到此流程。

## 尚未完成／阻擋條件

- 來源退款已影響 Hold、替代批次或 debt settlement 的釋放／退款，仍需接合既有 debt-correction 計畫及
  036/038 精確來源證據 writer。此類案件目前拒絕且回滾，不自動清除債務或恢復已回收點數。
- 038 refund_debt_sources 的完整寫入與後續 correction 接合仍需完成；退款案件分類不等於已完成財務修正。
- 已出貨／部分商品退貨、運費現金返還、退款審批及匯款退費紀錄不在目前已接合路徑。
- 運費設定目前是 Service 組合參數，尚無管理介面與設定持久化。
- 多 SKU 會員／管理端讀取介面與前端尚未改接新流程；舊 032 reader 不支援這些訂單。
- 舊點數 writers／expiry 的全域 Hold 協定尚未一併啟用；正式系統不可只切換新 checkout。
- 尚未提供真實隔離目標的 verifyTarget、實際權限及測試 fixture，因此尚不具備直接執行 MySQL 整合測試條件。

## 退款案件 Schema 與 037 必要依賴

既有 refund-case-schema 現支援 035/036 及 038 profile：新增 FK、索引及 point-hold 轉移／防刪 trigger
必須完整且符合定義，不能透過忽略多餘 trigger／FK 來通過驗證。

037 未執行，亦未修改它或權限。待另行核准時，必要依賴是：

1. 已驗收的 035/036 目標表及 038 新增 point-hold guards；固定的目標 schema 名稱。
2. 經審核的專用 schema operator／DEFINER；能取得八張白名單表的完整 trigger metadata。
3. 原始 037 模板的兩個 TARGET_SCHEMA 必須於獨立審核產物中固定；原檔 SIGNAL 保持。
4. `ALGORITHM=TEMPTABLE SQL SECURITY DEFINER`、固定 schema predicate、八表白名單及完整 ACTION_STATEMENT。
5. 應用帳號只需要對該 view 的 SELECT；不授予 TRIGGER、CREATE VIEW、SHOW VIEW 或廣泛 metadata 權限。
6. 既有 points-mall-refund-case-trigger-metadata.read 需能讀到 038 新增的 point-hold triggers。
   View 缺失時退款案件應保持阻擋，不使用特權帳號繞過。

## 測試

- checkout / hold-store / payment-policy / refund-case-schema：52 PASS。
- application、cancellation、calendar-snapshot、refund recovery／evidence／case、trigger reader、
  MySQL write adapter、debt-correction、commerce-refunds 回歸：102 PASS。
- 核心覆蓋：多 SKU、免運／門檻免運／付運費、Hold、24 小時邊界、報帳及退回再報帳、人工核帳、
  取消／逾期競爭、重複 key／不同 key 衝突、併發下單、退款、過期批次及各寫入失敗回滾。
- checkout 模擬以交易序列化檢查命令接合；不是 InnoDB 鎖／FK／CHECK／trigger 整合驗收。
  Hold 測試另外直接呼叫實際 SQL 單元，使用原有 memory fixture。
- 全庫測試未通過：有 `backend/tools/p3-clean-schema.sql`、`backend/test/sku-g1-run.cjs`、
  `verification/SKU_G1_R2_STATEMENTS.review.json` 等缺檔失敗。本次未補建那些驗收工具。

## 最小真實 MySQL 隔離測試提案（尚未執行）

只使用另行指定並已建妥、已驗收 034/035/036/038 的可丟棄隔離 schema；不建立或修改 schema、不執行 037。
先確認精確 host/port/database、隔離識別、專用帳戶及既有 DML 權限，提供 verifyTarget。
由使用者指定可修改的測試會員、兩個 SKU、點數批次與已批准日曆，運費規則分別使用 fixed/free。

以同一 Service 執行：兩 SKU 保留→報帳→核帳；免運立即扣點；未報帳取消／逾期；未出貨退款；
注入第二商品寫入失敗；用兩條連線競爭最後庫存、相同 key 及核帳對取消。
每次讀回 ledger、allocations、account、每項 stock hold/movement、sidecar、payment、snapshot、event、audit、request result，
檢查總額及所有狀態一致，包含斷線後以 lookup 查結果。
需要跨 COMMIT 才能驗證併發及 replay，不能宣稱外層 ROLLBACK 可清除所有資料；測試目標必須事先可丟棄，
本提案不包含清除命令或任何 Schema／權限修改。
