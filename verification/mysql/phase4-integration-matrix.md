# Phase 4 真實 MySQL 與完整新站驗收矩陣

**所有案例目前 NOT TESTED。** 本輪只設計，不建立或啟動 MySQL／雲端實例，不連線任何既有 DB。Phase 3 的 SQL double／單元 PASS 不填入下表。

## 隔離設計

- 使用全新 disposable MySQL **8.4 明確 patch 與 digest**，不可用 mysql:latest。與公司主機／網路／正式帳密／備份無連結。優先新本機實例或使用者指定的獨立容器／VM；本輪不推定 Docker 可用、不重用 tmp 中已有 DB 目錄。
- 只綁 loopback 非3306專用埠；DB、backend、browser、mock mail／LINE 在同一受控隔離環境，對外 default deny。記錄版本、server_uuid、sql_mode、lower_case_table_names、time_zone、isolation、charset／collation、引擎、程式與 baseline hash。Linux case-sensitivity 需在 Linux lane 真測。
- 建立 schema 前 target guard 要核對預先批准 endpoint／UUID／空庫名，不接受只靠 cosmetic_e2e_ 前綴。專用 provisioner、app DML、read-only verifier、故障注入管理帳號分開；app 無 CREATE／DROP／ALTER／跨庫權限。
- 新 fixture 使用 `.invalid` Email、合成姓名、測試地址／電話、假 LINE U-id、合成 PNG/JPEG/WebP、隨機測試 JWT／quote key，沒有正式個資。fixture 建立只在批准的新 schema；由 API 建商品／會員為主，必要邊界／負向 constraint fixture 使用明確 test SQL。
- 實際 mysql2 driver、實際 transaction、至少兩個獨立 connection／必要多 Node process；不得用 memory mutex 或同一 connection 排隊冒充 DB 併發。使用 barrier 控制同時競爭，記錄 CONN 數、隔離級別與結果計數，不記身份或密碼。
- LINE 身份、mail、付款外部傳輸可 mock；**DB 不 mock**。註冊需真正走 send-code→verify→register，使用 createAuthRouter 可注入的 fake mailer，或只能本地接收的 SMTP sink。MAIL_DISABLED=true 會讓寄送失敗，不能用它宣稱全流程 PASS。
- 正式 source `enviroment.ts` 指向正式 API；直接開 Production build 做 E2E 有外連風險。功能 lane 使用明確 local build／可注入 launcher；exact Production bundle lane 在 default-deny 網路以本地 DNS／TLS 或受控 browser routing 導到隔離 backend，記錄映射且禁止回退真 DNS／API。這是隔離網路路由，不把 response 換成 mock DB。正式 artifact bytes 不修改；兩 lane 結果分開。
- `NODE_ENV=test` server 只接受 loopback＋cosmetic_e2e_*；Production startup／POSIX approval 測試另在受控 Linux lane，不能以 test flags 開 production。synthetic protected files 與無外網 lifecycle 各有獨立驗收。
- 舊 `backend/workers/line-notifications.cjs` 只接受 cosmetic_copy_*／cosmetic_test_*，與新 runner 的 cosmetic_e2e_* guard 不同。準備專用受 guard 的測試 adapter，不能拿舊 launcher 的命名與預設連線偷偷繞過隔離。

## 真 DB 測試矩陣

全部以「未執行＝NOT TESTED，已執行但不符＝FAIL，全部斷言及持久化查核符合＝PASS」記錄。timeout／connection error 算該案例 FAIL／結果未知，後續未執行維持 NOT TESTED。

|ID|案例／合成條件|PASS 標準|FAIL 標準|
|---|---|---|---|
|M01|全空 schema＋baseline|48表／7trigger；完整對照 S01–S16；沒有關閉 FK／CHECK／strict mode|半完成、warning 未解釋、constraint缺漏或 gate不符|
|M02|CHECK/FK/UNIQUE負向 DML|H3全NULL／完整合法成功；部分NULL／零限額／錯scope失敗；錯triple／重複identity失敗；trigger阻止帳本改刪|無效資料可寫或合法資料被誤拒絕；points_lots NULL風險單獨重現／決議|
|M03|DECIMAL與driver|字串19.99、39.98、119.98及上限來回精確；invalid／exponent／超界 API拒絕；DTO不洩漏BigInt|截斷／rounding被當成功／SQL告警未處理|
|M04|新會員／session|Email驗證、註冊、登入／登出、重複email409；user無admin權；停權／token版本失效；舊站token拒絕|未驗證可註冊、跨角色成功、密碼明文或舊token可映射新ID|
|M05|空taxonomy→Family→SKU|approved admin建分區、群組、分類、draft Family及SKU，建立audit；跨分區／重code/spec／舊version拒絕|需匯舊庫才可操作、跨分區成功或audit缺失|
|M06|圖片與FS/DB失敗|3格式重編碼、staged隱藏、attach後公開、權限正確；寫檔／DB rollback清理；COMMIT unknown保留待查|私人圖可直接下載、失敗刪掉已提交圖、遺留無法追查檔|
|M07|cart/Quote v2/create|一般59.98／會員39.98／折扣20／運費80總119.98；snapshot與DB同額；舊／到期／被篡改quote拒絕|前端傳價被採用、舊算法quote成交或total不等|
|M08|stock=5，20個會員各買1|多connection同步起跑，成功5、其餘缺貨／衝突；stock=0；5個有效sale movement與order item對帳|超賣、負庫存、成功數與movement不同|
|M09|同request key並發／重播|相同payload多次只一單一次扣庫存；回原result；不同payload409；新quote不改已提交result|兩單／兩扣／重播改價或不同body當成功|
|M10|付款申報／確認|119.98合法申報一次；重複申報拒絕；管理員重確認無第二次效應；非法小數／指數／負值拒絕|payments重複有效、付款與應付不符|
|M11|付款vs取消vs出貨|barrier測每種先後與交錯；狀態符合既有規則，取消只補一次，已付／已出貨不被錯補|部分狀態提交、庫存雙補、非法dispatch|
|M12|shipment/outbox transaction|same connection；首次時間及同源兩表timestamp；一event一outbox；enqueue失敗全部rollback|訂單出貨但無outbox、重送改首次時間、雙通知|
|M13|Test-only P1|明確合成1/1 rule、已批准測試事件／排除運費；19.99→19、39.98→39、0.6+0.6→1；immutable新單快照|逐行取整、前端點數作權威、未付款以付款事件核發|
|M14|點數重送／多worker／unknown|獨立connection同order事件只有一lot／earn ledger；balance總數一致；active rule變動不改快照；已提交ACK遺失再查原ledger|雙發、漏ledger、盲目重試、重新採新rule|
|M15|SKU兌換lifetime限額|合成可用點數；requests／units邊界真併發只允許限額；same key一次debit/stock；全NULL未設定拒絕；unlimited不誤套上限|超額、雙扣、把全NULL當無限或歷史identity錯配|
|M16|交易各階段故障|在鎖後／stock更新後／order或ledger/outbox寫入後丟錯；另一connection查無部分commit|庫存／帳本／訂單孤立部分提交|
|M17|真實COMMIT Unknown|受控TCP proxy轉送COMMIT後丟ACK或隔離連線；app回unknown且不盲重送；獨立新connection查key/ledger決定已提交／未提交；對帳無雙效果|把unknown當rollback、換key重送造成雙單／雙點|
|M18|鎖超時／deadlock|有界等待、正確錯誤分類、rollback或unknown；無無限重試；重新查狀態後才人工／受控恢復|hang、部分提交或假成功；只用throw假裝真斷線不算PASS|
|M19|LINE綁定／webhook/mock sender|state/session/nonce/PKCE/expiry、aud/issuer/friendship、唯一LINE identity；解除／optout取消pending；簽章／destination不符拒絕；unfollow重送一次；mock送達與去重|外連provider、錯身份綁定、重複送、無同意通知|
|M20|完整啟用範圍Backend/Frontend|會員資料／地址、catalog／cart／orders／payment／shipment／通知、admin查詢及首發內容管理路由都走真DB；桌機／手機UI同結果|路由缺欄、JOIN／dynamic SQL錯、browser console錯或操作與DB不一致|
|M21|功能關閉／legacy技術相容|POINTS／SKU或LINE關閉均明確不可用；合成legacy商品現金流程仍可用；測試不需移舊資料|關閉仍產點／兌換、誤開SKU、無新設定查缺欄造成舊路徑失敗|
|M22|停機與重啟持久性|重啟新測試app／DB後同request key、ledger、reservation不重做；驗證碼失效有可理解重取流程|只靠記憶體去重、重啟雙單、過期session誤接受|
|M23|單寫入切換／回滾演練|old/new均合成DB；無新交易可回old；有新交易時保留new為權威並進維護／兼容build恢復；舊worker不再寫|雙寫分歧、new訂單遺失或直接把old DB重新開放寫入|
|M24|備份／restore演練|新DB、7triggers、圖片與版本／設定清單可恢復到另一隔離目標；transaction／ledger對帳；明確RPO/RTO|只有dump檔未還原、缺trigger／圖片、restore覆蓋唯一有效副本|

M15 是 service 的真 DB 交易驗收；目前 `routes/sku-points.js` 明確封閉正式兌換提交。不得為測試開放正式端點；HTTP 關閉503也需測，正式兌換是否首發另需決策／實作。

M17 須分別測「COMMIT 未到 Server」及「Server 已提交但 ACK 遺失」。只有 commit 前 KILL 或 mock throw 不足以判該項 PASS。故障注入僅碰新 disposable 實例；記錄介入時點和獨立觀察結果。

## 完整覆蓋與證據

以 [SQL 字面值清單](phase4-runtime-sql-static.json) 建 source file/line→route/service→case ID 覆蓋表。動態表名逐個允許值、條件分支、bulk insert與通知／點數功能開關分別測；不能以485字串「未查到缺欄」宣稱全部 runtime SQL 已成功執行。非首發功能標明關閉及其測試限制。

報告每案保留 status、實際版本、archive/source/schema/test-harness hash、connection／並發數、固定斷言 ID、非敏感計數／布林、HTTP code、timeout／commit outcome。不輸出 SQL參數、秘密、整份會員／訂單或 raw provider回應。hash不同的工作區修正後須重跑受影響案例。

測試完停止本輪新程序，撤銷測試權限／網路出口；保留證據及隔離資料目錄，不擅自 DROP 或刪舊測試資料。清理只在另一個明確授權的 disposable target 範圍內執行。
