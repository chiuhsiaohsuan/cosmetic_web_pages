# 點數商城配送、核款與取消交易契約草案

日期：2026-11-13（Asia/Taipei）。狀態：DRAFT／NOT APPLIED。
本文件是離線設計，不是 migration、交易驗收或執行授權。本機不架設 DB；不提供可直接執行的 DDL，不修改舊 migration，不改既有正式旗標或關閉中的兌換 API。

## 1. 已核對基準與相容邊界

- 011 定義 `points_redemption_orders` 的運費／核款狀態，以及 append-only ledger 和 signed allocations；012 加入商品名稱快照，022 加入 order_item 關聯，024 加入會員限購設定與索引。
- 025 的 `commerce_order_terms`、`commerce_refunds` 是既有現金交易條款／退款資料，`commerce_admin_audit` 提供不可修改的管理員稽核。不得直接把點數兌換塞入現金條款：其累點、退款回收與 Worker 路徑需逐一排除。
- `points-redemption.js` 與 `sku-points.js` 目前只建立免運訂單；`orders.js` 明確禁止點數訂單核款及取消，出貨使用 `freeOrderReady`。新流程不能直接移除這些 Guard。
- `points-mall-policy.js` 定義費用與效期；`points-mall-fulfillment.js` 定義離線輸入／轉換。後者的 `pending/shipped/cancelled` 只描述出貨前決策，不取代既有送達、完成或退貨狀態。
- 未帶新 sidecar 的歷史單仍走舊邊界。不能以現在政策補寫歷史配送、地址、入帳或退款事實。新訂單若缺 sidecar、關聯不符或版本未知，停止處理。

以上為原碼觀察，未聲稱任何主機實際 schema 已套用。

## 2. 建議持久化模型（名稱與型別均待 migration 核定）

### A. 新增一對一 `points_mall_fulfillment` sidecar

|欄位／群組|契約|
|---|---|
|order_id|PK，FK 至 points_redemption_orders.order_id；禁止刪除連帶清理|
|policy_version|不可變，當前為 points-mall-shipping-bank-v1；未知版本阻擋|
|delivery_code|不可變、區分大小寫，pelican／post／seven_eleven／family_mart|
|destination_kind|不可變，address 或 store；須與配送代碼對應|
|destination_snapshot|不可變 JSON object，精確使用純函式驗證後的結構；不信任前端傳入的 kind／carrier|
|shipping_fee|不可變，以整數元儲存 125／80／60／60；API 透過集中 adapter 轉成 canonical decimal string，禁止浮點或字串隱式轉型|
|payment_method|不可變，僅 bank_transfer；orders.payment_method 仍為 points|
|fulfillment_status|pending／shipped／cancelled；完成送達沿用 orders／shipments，不將狀態倒退|
|version|正整數，初始 1；核款、取消、出貨均須 CAS +1，受影響行數必須等於 1|
|created_at、updated_at、cancelled_at|UTC DATETIME(3)，讀寫遵循專案時間 adapter；取消時間只在取消時設定|

沿用 `points_redemption_orders.shipping_payment_status` 作核款唯一來源，sidecar 不再複製同名狀態。新單的 shipping_mode 為 fixed，shipping_fee 必須與 sidecar 相同；不可再寫 free/0/not_required。跨表一致性由同交易鎖定、寫入及讀取驗證保障，不能宣稱 CHECK 可跨表強制。

新單 `orders.total_amount` 為應付運費、商品金額零；`order_items.price`／points price_basis 仍為零。orders.payment_status 是運費付款的相容投影，初始未付款，核款後已付款；扣點成功不代表運費已付。所有商品累點入口需辨識 points 訂單並回傳不累點。不得建立 commerce_order_terms 來繞過這個區分。

地址快照包含既有縣市／區／郵遞區號／版本及收件資料；門市快照包含 carrier、門市文字代碼（保留前導零）、名稱、地址及收件人。門市型態不偽造縣市或 addressId；舊 orders 地址欄位是否可 NULL 需在 fresh-install 與實際 metadata 核對後決定，未完成前阻擋門市寫入。人工輸入快照不代表門市營業或配送可達已驗證。

### B. 新增一對一人工運費核款事實 `points_mall_shipping_receipts`

order_id 作 PK/FK 至 sidecar；保存精確 amount、銀行入帳時間 bank_received_at、人工核對時間 confirmed_at、confirmed_by（users FK）、受限長度的銀行參考碼。兩個時間均保存 UTC，禁止未來入帳時間；不保存完整帳號或憑證。核對時必須為管理員、待出貨、未付款、金額恰等於該單運費。不允許覆寫已核對的入帳事實；更正另設程序，初版關閉。

收款事實、shipping_payment_status=paid、orders 的付款投影、version 與 `commerce_admin_audit` 必須一次提交。稽核記錄 actor、action、訂單、前後版本及核款事實識別，避免重複保存個資。

### C. 取消及退點事實 `points_mall_cancellations` 與明細

每 order_id 最多一筆取消主檔，FK 至 sidecar，記錄原 debit_txn_id、actor、reason、cancelled_at、還原庫存數量及結果摘要。明細以 (order_id, original_lot_id) 唯一，保存原扣點數、恢復可用數、到期不恢復數、原 expires_at 與新 ledger IDs。總和必須等於原扣點，不能超過原 allocation。ledger IDs 型別沿用 BIGINT UNSIGNED，API 一律字串。

原 debit／allocation／lot 不 UPDATE 或 DELETE，不新造一年效期批次。取消紀錄需能證明每筆負 allocation 對應哪個原扣點；不能只憑 order_id 文字備註。

### D. 已付款取消後的運費退款

付款事實永遠保留 paid。取消可以成功並標記 `refund_review_required` 的衍生結果，但不能標為已退款。退款申請金額、是否退運費、核定人、實際匯出參考碼及時間，需要獨立 append-only 事實；不得直接重用未審核的 commerce_refunds，也不在本次模型先猜退款政策。初版退款執行入口保持關閉，UI 顯示待人工處理。

## 3. 約束、索引與權限

- FK 型別／signedness 必須先核對 011、022、fresh-install 和目標 metadata。禁止把未驗證的 INT／BIGINT 假設寫成可執行 SQL。
- CHECK：費用與 carrier／policy 對應；JSON 必為 object；destination_kind 與 carrier 對應；version>0；取消時間與狀態一致；明細數值非負、恢復數+到期數=原扣點數。所有可 NULL 分支明寫 IS NULL／IS NOT NULL，防止 UNKNOWN 通過。
- JSON 完整欄位、跨表付款／ledger 一致性由服務驗證；出貨須同時有 paid 與 receipt。只有 shipped 不足以證明核款。
- 建議查詢索引：(fulfillment_status,order_id)、(confirmed_by,confirmed_at,order_id)。建立前比對現有等價索引，不重複新增。
- app 帳號無 DDL／DELETE；不可變快照只 INSERT，更新限狀態／version／時間。核款／取消／退點明細採 SELECT+INSERT；append-only 防護、FK 和稽核權限須獨立驗收。Migration 帳號與 runtime 分離。

## 4. 交易與冪等邊界

每個寫入動作使用專用短交易、同一連線；初版採 SKU 既有 READ COMMITTED 契約。讀取報價不是提交證據。權限、會員身分、預期版本及確認 token 均在寫入前重驗。

冪等沿用 order_requests，但建立新版 action scope，區分 redeem、confirm-payment、ship、cancel 及 actor。hash 覆蓋 canonicalVersion、actor、order、expectedVersion、動作及所有業務輸入；兌換另含 offerVersion、quantity、配送代碼、完整驗證後目的地／地址版本與確認內容。伺服器金額與餘額不接受客戶端指定。相同鍵相同內容回已保存結果，同鍵異內容拒絕。重播必須先驗證讀取權限；不能因單據目前已成終態而拒絕合法重播。

預定鎖序：request row → users row → 已存在的 orders row → sidecar／redemption row → points_accounts → catalog family/SKU（沿用 Cash.lockCatalog，穩定排序）→ offer → address → lots（穩定 FEFO）→ receipt／shipment／取消明細。建立訂單前沒有既存 order row，不鎖不存在的 row。出貨和核款不需點數帳戶；不得反向取得前序鎖。這是新流程目標，實作前須逐條比對 commerce、到期與既有取消鎖序；未完成前不能宣稱無死鎖。

|動作|同一交易內必須完成|
|---|---|
|兌換|重驗 token、政策、offer、地址／門市、庫存、限購、債務、FEFO 可用點數 → 建單／快照／sidecar → 扣點及 allocations → 扣庫存 → 冪等結果；任一步失敗全部 rollback|
|核款|驗證 receipt 不存在、金額、入帳時間、pending/unpaid、版本 → receipt + paid + orders 投影 + audit + version + 冪等結果；不發商品累點|
|出貨|版本及 shipment 快照驗證，pending/paid 且 receipt 相符 → 既有 shipment／orders 與 sidecar 同步、audit、冪等結果；取消或未付款拒絕|
|取消|pending、未出貨及版本驗證 → 原扣點逐批處理 → 還庫存一次 → cancellation 明細／orders／sidecar／audit／冪等結果；已 paid 保留付款事實|

以鎖後的伺服器時間作取消／到期判斷，整個單位共用同一 now；expires_at<=now 即已到期。COMMIT ACK 遺失或 rollback ACK 不明均回 UNKNOWN，停止，不自動重試／清理；只允許同 actor/scope/key 的唯讀查詢確認已持久化結果。既有 points-repository.runTransaction 在 rollback 失敗時仍可能標 rolled_back，不能直接拿它證明此新契約已符合。

## 5. 退點與到期／欠點的必要修正

`getSummary` 會交叉核對 ledger、lots、allocations；`expireLot` 使用每 lot 一次的 expire key。取消不能只把帳戶快取加回，也不能只寫負 allocation 後等 Worker 補到期。

候選記帳方案（尚待測試後定案）：每原 lot 寫獨立 reversal，負 allocation 解除原扣點，available_delta=原扣點數。未到期部分保持原 expires_at；已到期部分在同一取消交易以獨立 cancellation-expiry 冪等 key 寫 expire debit 及正 allocation，淨可用變化 0，不依賴舊 expireLot key 再跑一次。兩筆 ledger 間的暫態不能被其他交易當可用餘額。

若 lot 已 voided、原來源被退款回收或帳戶有 debt，不能直接採用上述簡單方案：需區分原批次可還原權利、已回收數與欠點抵扣，避免退款回收後再次給點。此分支初版 fail closed，回滾取消與還庫存，不自行提供寬限或新點數；須另補明確算法與案例後才開放。此限制不能在 UI 宣稱為所有訂單均可取消。

## 6. 驗收清單與下一步

離線先完成：canonical snapshot／金額 adapter、冪等同鍵重播／異內容、交易每一步故障注入、rollback/commit UNKNOWN、未付不得出貨、核款與取消互斥、舊單免運回歸。記憶體 adapter 必須明示不證明 MySQL locking 或 crash durability。

真實 MySQL 待獨立主機：fresh install／升級與舊單不改寫、CHECK NULL 邊界、FK 及最小權限、併發扣庫存／限購／核款／取消／expire、已執行過 expire 的 lot 再取消、未執行 expire 的 lot 到期取消、混合批次、來源退款／voided／debt、ledger-cache 一致、ACK 遺失後查詢。確認無商品／運費累點與無外部發送。

後續實作已完成離線核心及四種動作的 MySQL adapter 程式，詳見 [實作狀態](phase4-points-mall-implementation.md)。032 已產出帶 SIGNAL 停止保護與型別占位符的審閱模板，未執行；需在獨立主機核對端點型別、約束、權限及鎖序後另產新執行 artifact。來源退款／欠點等未定分支仍拒絕取消，不開放正式交易。
