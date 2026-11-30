# 新候選隔離 MySQL 驗證計畫（尚未執行）

狀態：MySQL integration **NOT TESTED**。本文件不授權建立 DB、執行 baseline／Migration 或連線公司主機。需使用者另外明確授權獨立環境建立、載入合成資料及執行案例後，才能開始。

## 環境與隔離

- 獨立 disposable MySQL 實例，與公司正式 DB 無任何路由、replica、mount、備份或憑證共用。只合成會員／商品／付款／物流資料。不得匯入正式 dump 或客戶個資。
- 正式 Server 版本目前未知：先選明確固定的 MySQL 8.4 版本建立測試目標，記錄 VERSION()、server_uuid、sql_mode、timezone、charset／collation、isolation level；不能以 CLI 8.4.11 推定正式 Server 版本。待取得非敏感正式版本資訊後補差異驗證。
- app 與 DB 使用隔離網路，外連禁止，LINE／SMTP／付款 sender 使用 mock。Node 24.18.0／npm 11.16.0；新的 Ubuntu 測試另需授權，不啟動既有 deploy workflow。
- DB provisioner 與測試 app 帳號分開：前者只在該合成空庫建立／還原，後者只有必要 DML；metadata probe 使用獨立唯讀帳號。全部為新測試密碼；不讀正式 .env。
- 本機 probe 僅允許 127.0.0.1、1024–65535 非 3306 的明確埠、cosmetic_e2e_ 前綴且足夠長的合成 schema、預先獨立確認的 server UUID；不可把 production tunnel 暴露在該埠。若在 container 內使用 probe，需同一隔離 namespace／loopback 可達設計，不能為方便放寬到公司 hostname。
- 新增 `inspect-isolated-schema.cjs` 不載入 dotenv、不 provision、不寫資料、不 DDL。完整必要參數：MYSQL_REMEDIATION_READONLY_APPROVED=isolated-read-only、TEST_DB_HOST、TEST_DB_PORT、TEST_DB_NAME、TEST_DB_USER、TEST_DB_PASSWORD、TEST_MYSQL_EXPECTED_SERVER_UUID。這些是未來授權後的 runtime 輸入，不應寫進 repo。未授權只回 NOT TESTED／exit 2。
- probe 驗 DB 名／UUID 後才以 READ ONLY transaction 驗 shipment／SKU points gates，再 rollback。probe PASS 僅代表 metadata gate；不能代替 baseline 建立、P1 寫入契約、DDL、InnoDB、資料保留或業務案例。

## 合成案例與判定

下表全部仍為 NOT TESTED（本機 SQL double PASS 另記，不覆蓋此表）。

|案例|PASS 條件|FAIL 條件|
|---|---|---|
|新空庫 baseline|48 表完整；H2／H3／P1 欄位型別／NULL／DEFAULT／CHECK／FK／索引與目標一致|語法錯、引擎正規化不相容、漏約束或 gate 錯誤拒絕|
|CHECK 三值邏輯|三欄全 NULL、完整有限額／unlimited 通過；部分 NULL、0、錯 scope 均由 DB 拒絕|無效組合因 UNKNOWN 通過或 app／DB 規則不一致|
|FK／歷史 identity|正確 triple 可寫；錯 triple 拒絕；legacy NULL 保留；canonical／已審查舊名同定義可過 gate|錯 identity 可寫、CASCADE 意外刪歷史、NULL 被強改|
|索引／enforcement|查詢索引非 UNIQUE 且正確前綴可見；缺 index、關閉 FK checks、錯 enforcement 立即拒絕|只靠名字放行或需要 index 卻不使用合理計畫|
|Money DB round-trip|19.99×2=39.98；29.99 一般價折扣20.00；加80.00總119.98；DB 字串與 DTO 一致|截斷／浮點漂移／超界、明細與 total 不等|
|付款|非法精度、負值、指數、不等額拒絕；合法相等只建立一次；確認冪等|重複 payments／重複狀態效應／非法 amount 入庫|
|庫存與 request key|stock=5，多個獨立 connection 真正併發不超賣；同 key 一單、不同 body 衝突|負庫存、重單、丟失更新或更換 key 造成重扣|
|取消／付款／出貨競爭|按既有規則鎖定；取消只恢復一次；已付款／已出貨不被錯取消|付款出貨後補庫存、部分提交、死鎖後盲重試|
|出貨／outbox|新增／編輯／dispatch 同 transaction；首次 timestamp 保留且同事件兩表一致；通知一筆|任一失敗留下部分寫入、重送覆寫首次時間或雙通知|
|Quote v2|舊未成交要求重報；新 quote 重核資料；已提交 key 回原結果|舊錯誤總額成交或重播再扣庫存|
|P1 test-only|明確 test 合成設定；既有1/1規則固定快照；整筆取整；0.60+0.60=1|前端額作基數、逐行取整、修改 active rule 後改寫已成單版本|
|點數併發／限額|獨立 connection 同事件 ledger／balance／lot 僅一次；lifetime 限額不超額|多 worker 雙發、ledger／餘額不等或限額穿透|
|政策預設關閉|無新設定沿用舊流程；production 配新版 policy 拒絕；舊完成資料 byte／語義不變|未決政策被啟用、歷史單自動新比率／回填|
|故障注入／未知 COMMIT|commit 前失敗全 rollback；提交成功 ACK 遺失回 unknown；先查既有 key／ledger 後恢復，不雙扣／雙發|宣稱已 rollback、無查核直接重試寫入|
|功能關閉相容|Family／SKU 未啟用時 legacy 建單／付款／點數舊比例不變|讀不存在的新欄、開關誤啟、舊流程受新政策阻斷|

DB 測試需以預先核准的合成帳號與 mock sender 設定執行；既有 test doubles 無法直接證明上表。所有結果記錄實際版本、案例 ID、PASS／FAIL／NOT TESTED、必要非敏感布林／計數；不保存合成密碼、原始連線錯誤、整份訂單或 bundle。不得自動沿用本機 212 PASS 當此表結果。

## 空庫安裝與既有升級分開

空庫：未來授權後，只對全新隔離 schema 執行新版 CREATE baseline；驗約束與合成資料，失敗可丟棄該隔離實例並重建。baseline 不是可重複升級腳本，不能在既有表上重跑。

既有正式 DB 升級：先取得去敏純結構、Server 版本、migration ledger、歷史 SQL 與非敏感衝突統計。比對欄位型別／NULL／DEFAULT、collation／engine、完整 CHECK／FK／index／trigger／routine，不能只比較約束名稱。新 P1 JSON 欄及其 CHECK 也須列入正式差異。正式 Schema 未到前，不生成宣稱適用的 ALTER 或假造 migration 順序。

在獨立「合成舊結構 fixture」演練升級，可驗設計，但不是正式既有結構驗收。先做缺欄、部分限額、無效 scope、重複 identity、孤兒 FK、超界金額等唯讀統計；有衝突即停止，不自動 DELETE／修值。歷史 NULL 不作 fake backfill。

## DDL 失敗恢復與回滾

1. MySQL DDL 隱含提交，不把多步 ALTER 包在 transaction 就宣稱能整批 rollback。先測 metadata lock、table copy／重建、online algorithm、容量與時間上限；超預算停止。
2. 核准後每個不可分步驟記錄 migration ID、SQL checksum、前／後 schema fingerprint、開始／結束、狀態、實際 Server 版本；完成後才記成功。失敗／timeout／失聯先標 unknown，重新取得 metadata 後判斷哪步已提交，不盲目重跑。
3. 優先 additive expand／fail-closed gate，避免上線就刪欄、改歷史 identity 或把 NULL 強制變 NOT NULL。應用回退不代表 DDL 已回退；已使用新資料的 JSON／欄位不得直接 DROP。
4. 狀態未知時先關閉對應功能／停止該路徑寫入，再查 ledger、request key、payment／shipment／points ledger 等既有狀態；禁止使用新 key 補做可能已成功交易。
5. 真正復原依預先驗證的 backup restore／PITR，或者已審核的 forward repair；保留事故後新交易時需具體 reconcile 設計。未取得備份能力、RPO／RTO、維護窗口及還原演練證據之前，正式部署保持阻擋。

本輪沒有建立測試 DB、執行 Migration、連線正式服務、發出外部通知或啟動 Actions。
