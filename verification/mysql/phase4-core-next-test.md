# 核心交易下一步（2026-11-19）

本輪未連線 DB。原 Migration 驗收 schema `cosmetic_e2e_p4d_full_20261114` 禁止作為交易 fixture 目標。

相容性修正：舊 postRedemptionDebit 與 commerce-points.recover 在 account lock 後，用 current locking read
檢查 active Hold；有預留即拒絕（即使另有未預留餘額），不能用舊 FEFO／退款分配吃掉預留。
沒有 035 表的舊安裝只對明確 1146 回退；權限／連線錯誤不回退。
Expiry 在有 Hold 表時一律呼叫既有 expireUnheld，包含無 active Hold 的帳戶，避免混用到期 ledger key 行為。
候選掃描目前仍可能掃到全額預留批次，但單元不扣除預留，也沒有啟動 Worker。
新批次 activation 的債務償還只使用剛生效批次，與帳戶 Hold 共用 account lock；本輪未擴大複雜債務功能。

037 最小待核准方案：使用既有原始模板另產生目標固定的執行產物，由指定 schema operator 執行一次
CREATE VIEW，指定經審核 DEFINER，固定 schema predicate 與原八表白名單，保留 TEMPTABLE。
應用只需該 view SELECT。執行者需有 CREATE VIEW 及必要 metadata 可見性；DEFINER 的 metadata 權限
與應用 SELECT 由管理者另行核准。不得改原檔 SIGNAL，不提供應用 TRIGGER 權限。
先決資料只有精確目標 schema、DEFINER、執行者、應用 principal 及授權確認。
本輪沒有生成可誤執行的已去除 SIGNAL SQL，也沒有執行 037／授權。
Checkout 交易測試本身不需要退款案件 metadata view；缺少 037 時退款案件管理仍維持阻擋。

可重用：backend 的 mysql2/promise、checkout.create 的注入 pool/verifyTarget、既有 Hold/Calendar SQL units。
不可直接重用為 runner：P4D runner 是 Migration 專用且固定原 schema；sku-g1-mysql 的 openPool
綁定 33541、manifest、舊 G1 schema pack。points-mall-mysql-memory 是模擬而非真實 MySQL。
尚未證明有另一個可寫、已具備 038 的交易測試 schema；沒有啟動工具來重新驗收或建庫。

最少合成資料清單（待新目標確認後才產生 DML）：
- 兩名 member、一名 admin，active/authVersion=1，合成姓名/email/電話。
- 一組既有商品 taxonomy/family/media，加兩個 points_only fixed_physical SKU；各庫存 3、各 100 點，版本 1。
- 第一會員兩個各 300 點的有效 lot，對應 earn/activate ledger 與 account 600；第二會員 600 點。
  一個 lot 的到期日介於下單與付款期限之間，驗證保留後到期仍可核帳、取消不重新給點。
- 既有格式的當年度完整核准 calendar、selection/event；無需重造 Calendar parser。
- Service 注入 fixed/free 運費，使用兩條連線。每單兩 SKU 各一件；較大數量用於最後庫存競爭。

順序：付運費 Hold→報帳→核帳→未出貨整單退款；免運即時扣點→退款；取消／24h逾期；
相同 key 重播、不同 key 競爭最後庫存、核帳與取消競爭；第二 SKU 寫入失敗整筆回滾。
沿用 node:test，不增加測試框架。每步比對 account/ledger/allocations、逐項庫存/movement/hold、
sidecar/payment/event/request/audit。跨 COMMIT 測試會留資料，不能以外層 rollback 冒充清除。

開始所缺：使用者指定另一個已建妥可丟棄且具 038 的目標、精確連線身分、既有 DML 權限及 fixture 寫入授權。
如果只有原隔離 schema，必須先由另行授權的管理流程提供新目標；本輪不能建庫或 Migration。
來源回收、替代點數、債務沖正、部分／已出貨退款仍拒絕並回滾；未出貨付運費退款不自動返還現金。
