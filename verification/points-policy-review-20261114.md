# 點數政策第一輪盤點

日期：2026-11-14（Asia/Taipei）

## 範圍與驗證界線

依使用者提供的點數、退款、欠點、商城與 UI 規則盤點目前程式。綠界及物流商 API 不在本版本範圍；收款維持人工匯款。使用者選擇先限離線驗證，因此本輪沒有連接 MySQL、讀取或修改實際資料、執行 migration、啟動 Worker、呼叫外部服務或部署。

本文件中的 schema 現況是根據 migration 草案及程式介面核對，不是目前資料庫的實際 metadata。測試替身也不能證明 MySQL 的 FK／CHECK、鎖、併發或 durability。

## 現況盤點

2026-11-16 欠點歸屬補充：使用者決定先依退款建立時間及識別碼由舊到新清償；同一筆退款內先清償已兌換欠點，再清償預留造成的欠點，同類依建立時間及識別碼排序。已加入離線分配計算，資料來源與餘額仍須由呼叫者完整鎖定及驗證，未接入實際抵債流程。新增 `036_points_mall_refund_evidence.proposed.sql` 停止保護審閱草案，涵蓋每筆退款評估、預留影響、替代回收、欠點分項、清償、反向分配及釋放後逐批到期事件。反向分配連到原流水分配及對應修正流水分配；後續靜態審查補上欠點分項識別，避免同一清償流水／批次跨已兌換與預留欠點時無法精確記錄其沖正歸屬，並以退款 ID 與原回收流水 ID 的複合 FK 限制修正紀錄不得誤連其他退款。最新審查再要求三種反向分配分別指向同退款的回收評估、欠點分項／清償分配或替代回收明細，避免僅靠一般分配 FK 接受跨案件引用。預留釋放後到期使用每個訂單／批次獨立的事件鍵，不重用批次原到期鍵。其他靜態審查又補上同一退款已兌換欠點分項的 generated-guard 唯一索引，釋放事件對應該訂單庫存釋放異動的複合 FK，以及允許同一退款回收流水供多筆獨立保留修正引用的非唯一複合索引。使用者另決定：若原清償／替代回收來源已無法安全反向分配，取消仍可繼續，只執行可證明的沖正，未解部分建立管理員人工處理案件；已新增離線計畫輸出及不可變案件表草案，尚未接入釋放交易或管理介面。此草案仍未涵蓋來源再次退款／作廢處理及所有跨列完整性，並未執行；草案 FK 無法證明帳務語意、總額或完整性，現有退款和清償流程也不會寫入這些紀錄，不能視為功能完成或用以啟用商城。

2026-11-16 沖正案件關聯補強：離線計畫與 036 審閱草案現在要求每筆清償問題帶有精確欠點分項 ID、每筆替代回收問題帶有替代回收明細 ID；案件表以退款影響記錄、欠點清償分配或替代回收明細的複合 FK 綁定該證據，避免相同流水／批次的跨分項誤連。靜態測試僅驗證計算輸出與 SQL 字串，不代表 MySQL 8.4 已驗證；草案仍有停止保護且未執行。

2026-11-16 退款影響批次關聯修正：退款影響可記錄同一退款下多筆預留的不同點數批次，因此影響列只以退款 ID 連回評估列，再以訂單／批次複合 FK 證明該批次確實屬於該筆預留；不再錯誤要求保留批次必須等於退款回收的原始發點批次。僅靜態測試，仍待 MySQL 8.4 驗證。

2026-11-16 退款證據寫入器：新增未掛載的 `points-mall-refund-evidence-store.js`，在呼叫者提供同一退款的已核實證據後，依 FK 順序寫入評估、未解歸屬人工案件、各保留批次影響、替代回收、欠點分項及清償分配；對退款欠點總額、保留影響明細及替代回收明細做跨列輸入核對。此單元不讀取或鎖定來源、不證明歸屬、不啟動交易，也未接到現有退款核准流程；DB 失敗須由呼叫者回滾。測試使用 SQL double，不能證明 MySQL FK／CHECK、鎖或原子性，因此不能啟用商城或退款寫入。

2026-11-16 退款欠點歸屬決策：使用者選擇只回收未保留點數，退款來源批次剩餘欠額先歸為已兌換欠點，再按該批次各 active hold 精確記為預留欠點；若多筆預留需分配，依 hold 建立時間 FIFO，同時間依訂單 ID；無法由鎖定的來源分配與保留明細證明的差額不得猜測，需保留為未解項交管理員處理。`points-mall-hold-store.js` 現可在帳戶、批次及 active hold 列鎖下取得並驗證預留及來源批次已兌換使用量；新增離線 recovery planner 只消耗未保留餘額並依上述 FIFO 分配預留欠點，036 草案與寫入器已新增未解歸屬的不可變案件列。Recovery planner 與案件寫入尚未接入 `commerce-points.recover()` 或退款核准交易。測試替身不證明 MySQL 實際鎖定及併發，商城仍不得啟用。

2026-11-16 退款回收交易單元：新增未掛載的 `points-mall-refund-recovery-store.js`，以呼叫端交易串接來源批次到期、鎖定預留狀態、只回收未保留點數、寫入回收流水與分配、更新帳戶及訂單回收累計，並保存退款評估、預留影響、未解案件及通知；亦處理無來源、無需回收、待生效批次與已保存評估重播，並保留既有回收流水冪等鍵及雜湊輸入型別。呼叫端仍須先鎖定並授權退款與訂單，將本單元、退款決策、稽核及通知放在同一交易；本次沒有接入 `commerce-points.recover()`／`commerce-orders.decideRefund()`。035／036 仍是帶停止保護且未核准的草案，沒有執行 migration 或連接 MySQL；定向測試使用 SQL double，不能驗證 schema、鎖順序、併發或 rollback durability，故仍不得啟用退款回收或商城寫入。

2026-11-15 預留釋放計算補充：`points-mall-debt-correction.js` 新增離線整合計畫，分開列出釋放預留時應回收的退款來源、剩餘已到期部分，以及已清償欠點和替代回收批次的反向分配；後兩者若已到期則依原效期再到期。替代回收反向分配明確引用原始退款扣回流水，而不是退款主檔 ID，避免把業務識別碼誤當成帳務流水。跨退款關聯會檢查逐批預留上限、共同分配可沖正上限及帳戶未清償欠點總額，避免重複沖正；未過期且未回收的釋放額不代表一定可用。輸入的退款歸屬、原始欠點與分配可沖正額、來源效力等仍必須由呼叫者根據持久證據及鎖定資料證明，計算本身不能證明其正確或完整。現有退款和抵債流程尚未保存這些逐筆關聯；此次沒有接線或寫入、也沒有實作取消交易。來源又被退款、作廢或其他變化時須重新核算，不能因無法核對就拒絕合法退款或取消。仍需持久化來源關聯及逐次沖正、處理失效來源與替代回收、同交易釋放點數與庫存／帳務並驗收併發。

2026-11-15 到期處理補充：`points-mall-hold-store.js` 新增未掛載的批次到期交易單元，在帳戶及批次鎖後讀時鐘並核對帳戶、流水、分配及有效預留，只將已到期批次的未保留餘額寫入到期流水、分配及帳戶扣減；有欠點不阻止到期。重播會核對既有事件和分配；若同一批次已有到期事件但仍有未處理的到期餘額，明確停止而不回報成功。沿用既有批次事件鍵及數字會員 ID 的雜湊格式，不同歷史格式會拒絕衝突，尚須在接線前釐清及驗證相容性。已到期預留的後續釋放仍需每筆釋放及批次專屬事件與欠點沖正。舊到期 worker 和所有其他帳務路徑尚未接入此單元；其候選查詢也仍會反覆選取僅剩預留的批次，可能阻塞後續批次，在全面整合與驗收前不得啟用新預留。離線 SQL double 不證明真實 MySQL 鎖定、併發或持久性。

2026-11-15 商城預留後續：新增 `035_points_mall_holds.proposed.sql` 停止保護的點數預留主檔及逐批明細審閱草案，以及未掛載的 `points-mall-hold-store.js` 交易單元。該單元在既有訂單和帳戶鎖下重核帳戶、流水、批次及既有 active 預留，鎖後讀時鐘並依 FEFO 寫入保留，不直接扣點；若明細寫入失敗，呼叫者須回滾整筆交易。它要求 READ COMMITTED、由呼叫者先驗證 schema、身分與訂單，並在同一交易完成庫存保留、稽核及冪等。此單元尚未掛載，不能單獨提交或用於開啟商城；SQL double 不證明真實 MySQL 併發或持久性。

035 草案另包含庫存保留資料及擴充庫存異動種類的提案；未掛載的 `points-mall-stock-hold.js` 交易單元會減少共用可售庫存並記錄 `mall_hold`，釋放前核對原訂單明細及預留異動，再增加庫存並記錄 `mall_hold_release`。它不把保留當銷售，也不會獨立判斷是否允許取消；呼叫者必須在同一交易核對付款與取消狀態、釋放點數及處理欠點、記錄稽核與冪等。商品庫存此時代表扣除預留後的可售量，管理員實體盤點及異動報表必須顯示並考慮預留，不能將實體數直接當成可售數。點數及庫存 SQL double 測試包含兩者同交易與失敗回滾，但不證明真實 MySQL 併發或持久性。

點數預留交易單元新增未掛載的扣點轉換：重新鎖定及核對帳戶、流水、原預留批次及當前欠點，使用原分配寫入正式扣點流水；原批次若在保留後到期仍可扣用，欠點大於零則停止並保留預留。035 草案新增扣點流水參照，但呼叫者仍須同交易驗證人工核帳、政府日曆快照及庫存狀態，並保存訂單投影、稽核與冪等；目前沒有接線。

庫存預留單元新增未掛載的轉換：核對原庫存保留異動、訂單明細、扣點流水及逐批分配，將庫存預留與同一筆扣點連結，不再扣減庫存。SQL double 測試將點數及庫存轉換放在同一交易，核對不一致或寫入失敗時兩者一併回滾；這不代替付款證據、交易入口或真實 DB 併發驗收。

035 尚未執行，仍缺點數釋放、退款／欠點與完整終態不可變證據。現有餘額查詢、兌換、退款回收及到期流程仍不認識預留；必須先整合所有讀寫路徑、核對鎖序、庫存異動報表／schema gate 及其他帳務證據，並完成真實 DB 驗收，才可安全啟用。原有 032／033 在隔離庫的實際結構驗證結果不受此草案影響。

2026-11-15 更新：商務 capabilities 的點數生效天數原誤報為 7，已改為取用完成訂單政策的 8 天；到期月數也共用該政策。商城核帳期限改採[政府行政機關辦公日曆](https://data.gov.tw/dataset/14718)，由管理員每年匯入並確認；政府公告的週末補班日計為工作日。已新增離線 CSV 完整性驗證與期限計算，資料缺漏即拒絕計算；這不驗證資料來源或代替管理員確認。首版點數規則後台僅允許啟用已核准規則，不允許啟用自訂比例、時機或天數；唯一啟用規則只能在同一交易啟用另一已核准草稿時退役。

規則後台已新增建立核准草稿及替換功能，使用原請求鍵查詢不明交易結果、雙重稽核與目前版本比對；目前啟用規則若不符合核准政策則停止並要求人工覆核，不直接切換。`POINTS_RULE_ACTIVATION_ENABLED` 預設關閉。使用既有 commerce 交易的 schema／稽核驗證，且需要額外 APP 寫入權限；新測試庫現有 foundation 權限不足，尚未實際啟用或進行 MySQL／併發驗收。這不代表新版發點正式政策已切換。日曆匯入管理、持久化、商城交易接線及逾期提醒也尚未完成。

商城付款政策補充：匯款時間須不早於下單、不晚於申報，且早於下單後 24 小時截止；例外交人工處理。申報時保存期限與日曆摘要，之後更新日曆不追溯變更已申報訂單。下單時有效並已保留的點數即使在核帳期間到期，仍可完成原兌換；取消時維持原批次效期。新增的 `points-mall-payment-policy.js` 僅提供離線狀態／時間規則，尚未實際保留點數或庫存、保存匯款資料、通知、處理批次到期或接線。舊商城實作仍在兌換時直接扣點，不符合此政策，**不得啟用其交易入口**。與點數到期、退款回收及欠點共用的額度與鎖順序仍須一併實作及驗收。

若待核帳期間來源訂單退款造成會員欠點，暫停核帳、繼續保留點數與庫存，交管理員人工處理。離線核帳政策要求明確提供非負整數欠點，欠點大於零時拒絕核帳，無效或缺少欠點資料也拒絕；欠點清償後仍需重新核對再核帳。未來交易接線須在同一交易鎖定並核對可信的帳戶欠點、保留及流水，不得信任前端提供的欠點；人工案件、實際保留和併發控制尚未完成。

新增 `points-mall-reservation-plan.js` 離線逐批次計畫：依 FEFO 排除已分配及其他保留、到期只計算未保留部分，釋放時保留原效期並對已到期部分計算即時到期額。部分不足不得套用；釋放計畫的未到期額並不保證來源回收及欠點核對後可使用。將來寫入時必須在同一交易核對保留歸屬、帳戶、批次與流水，釋放過期保留須使用每次釋放及批次專屬的到期事件鍵，不能重用現有每批次一次性的 expiry 鍵。這些僅是計算，未接入真實持久化或任何現有扣點、退款與到期流程。

政府日曆補上離線版本完整性檢查：保存原始 UTF-8 文字與解析後工作日資料各自的 SHA-256，還原時重新解析並比對兩者，也要求確認人及確認時間。此檢查不證明資料為官方來源，也不認證確認人身分；須由實際匯入及權限流程執行。`034_points_mall_calendar.proposed.sql` 僅為帶停止保護的日曆版本、確認與選用歷程審閱模板，未執行；申報訂單保存年曆版本的資料表、來源審核、匯入 API／管理介面、權限及實際 MySQL 驗證均未完成。

新增未掛載的日曆管理交易單元：匯入時檢查年度、完整 CSV、來源網址及摘要；確認時重新檢查內容、摘要及明確的人工來源確認；選用時鎖定年度、驗證已確認版本、比對預期修訂號並同交易追加選用事件。每項操作重新鎖定並檢查有效管理員身分及登入版本；舊版本和確認紀錄不覆寫。034 草案加入年度鎖定列，避免第一筆選用缺少可鎖定資料列。此單元必須由未來接線提供完整 schema 驗證、交易／冪等封裝及未知結果查詢，目前沒有 API、實際持久化或真實 MySQL 併發驗收；SQL double 的回滾測試不是資料庫驗收。

新增未掛載的匯款申報年曆快照交易單元：依年度鎖定已確認選用版本，取得鎖後重讀時鐘並計算期限，回傳逐年度的版本與選用修訂號；驗證時從歷史確認及選用事件重新解析，核對內容摘要與原期限，不使用現行選用版本。鎖等待跨過台北日界時拒絕本次操作，跨過付款期限則拒絕申報。未來必須將匯款內容、期限與完整選用事件參照在同一交易以不可變方式保存，並在授權、schema 驗證、冪等及資料庫併發驗收完成後才可接線；目前尚未保存實際訂單快照。

舊版商城 runtime 現在即使提供 `writeApproved=true` 也明確拒絕組裝寫入；舊的商城本機啟動器及組裝器亦在取得密碼、連線或寫入合成資料前停止。唯讀組裝仍可使用。底層舊 application／SQL adapter 保留供離線回歸，直接組裝它們不受 runtime guard 保護，不能將其掛載或視為預留流程；須先完成新流程與全帳務整合。

使用者確認：未實際兌換的預留因商城取消或付款逾時釋放時，依原退款、保留及清償明細自動沖正相關欠點及已清償部分，不影響其他欠點、也不延長任何原批次效期。新增離線欠點沖正計畫，可計算未清償欠點、已清償批次的反向分配及到期沖銷；它不會自行辨識退款歸屬、寫入帳本或釋放預留。實際接線仍須持久保存並鎖定退款／預留／欠點／清償的逐筆關聯，核對未沖正餘額；其他批次曾被退款回收的替代分配、來源再次退款或已作廢等情況也須一併處理。不能只依帳戶欠點總額自動沖正，也不能因核對困難直接拒絕合法退款或取消。

| 領域 | 已有程式 | 差異／風險 |
|---|---|---|
| 點數入帳 | 以商品實付金額扣除累計商品退款計算點數，排除運費；有點數批次、流水、分配與帳戶彙總。 | 已新增折扣比例分攤與商品列實付快照，部分退款依商品列及數量計算精確金額；商品、退款總額欄位需套用 026 草案後才能使用，尚無 MySQL 驗證。 |
| 生效、到期、欠點 | 已有 Taipei 日期計算、FEFO、退款回收、欠點及後續生效點數清償欠點的流程與測試。 | 原到期點為週年日開始，少了週年日整日；一般規則與完成訂單政策有不同計算路徑。 |
| 退款 | 退款請求可暫停待生效點數；完成部分退款會依實退商品金額重算保留點數；已使用回饋可回收並記欠點。會員可按商品列／數量申請實體商品退款，管理員審核頁可核對各列金額。 | 尚待套用新 schema 並以 MySQL 驗證；欠點案件管理及實際退款紀錄的端到端驗收仍未完成。 |
| 點數商城 | 有報價、兌換、原批次返點、庫存處理、人工運費核帳、出貨及冪等／UNKNOWN 核對程式。 | 目前兌換交易直接扣點及扣庫存；缺少 24 小時付款保留、待核帳保留與逾時釋放。公司責任補償點數、退款／作廢來源與欠點交錯核算也尚未完成。 |
| API 與頁面 | 會員錢包、待生效／即將到期資料、商城及管理員核對頁已有部分頁面和路由；新版退款 API 已接上會員申請及管理員審核畫面。 | 新商城交易 API factory 尚未正式掛載，交易功能維持關閉；補償與欠點案件工作台仍未完成。 |
| 資料庫／整合驗收 | 有 011 等點數草案及 032 商城審閱模板；隔離測試庫已完成 032／033 結構驗證。 | 模板本身仍具停止保護；真正的商城保留 migration 尚不存在，真實 MySQL 交易及併發尚未驗收。 |

## 風險分析

1. **重複入帳／重複回收：**退款與商城取消可能同時改變原批次、欠點、庫存與取消返點。必須以原事件唯一鍵、交易及不可變反向流水處理，不可用更新餘額代替帳務事件。
2. **錯誤恢復可用點數：**已到期、已追回、已抵債或來源已退款的批次，不能因商城取消而重新變成可用；公司補償必須另開批次、30 天期限、即時生效，且不可自動抵債。
3. **付款與預留狀態混淆：**「匯款資料已提交」「待核帳」「核帳成功」是不同事實。核帳逾時不得被當成未付款而自動取消；人工匯款也不能以內部核准冒充實際退款完成。
4. **時間邊界：**生效和到期均須採 Asia/Taipei 的日曆邊界；人工核帳期限要以台灣政府公告工作日計算，不能用固定 48 小時取代。
5. **資料庫不確定性：**草案不能代表現有部署 schema。任何增量 migration 必須先在使用者提供的獨立環境核對欄位、型別、FK、CHECK、索引與舊資料，不能猜測歷史來源或改寫既有流水。

## 目標資料模型（沿用現有結構，待實際 schema 核對）

- **點數帳務：**沿用 `points_accounts`、`points_lots`、`points_transactions`、`points_allocations`；補上可追溯至 `refund_id`／`source_order_id` 的欠點主檔及清償分配。公司補償使用獨立來源與唯一取消案件鍵，保留原因、審核人及 30 天效期。
- **商城保留與匯款：**在既有兌換訂單旁新增保留／匯款審核紀錄，至少能表達待付款 24 小時、待核帳、核帳逾期提醒、已核帳及人工異常處理；保留原始點數批次分配、庫存保留、到期時間、提交內容與審核事件。核帳成功才將保留轉成正式扣點；未提交有效資料的付款逾時須冪等地取消並釋放庫存、依原批次效期返點。
- **退款與運費：**沿用既有退款資料，增量保存商品級退款／回饋核算依據、實際金流退款狀態及運費原額、建議額、實退額、方式、狀態、日期與參考編號；「核准」與「已退款」分開記錄。
- **稽核：**所有人工補償、欠點清償、匯款核帳、退款及預留釋放均需角色、原因、關聯訂單、請求冪等鍵及不可變稽核事件。

## 差異與後續 migration 候選

1. 點數政策版本：新版本固定商品實付每 NT$1 一點、優惠券分攤後計算、運費排除、完成日為第 0 天、第 8 個台北日 00:00 生效；舊版本 snapshot 仍按原規則解讀。
2. 更新共用到期計算：週年日當天仍可用，週年日結束後的台北 00:00 才失效，保留閏年／月底 clamp。
3. 新增欠點案件／清償分配與公司補償來源欄位或 sidecar，避免以現有帳戶快取推測來源。
4. 新增商城點數／庫存保留與人工匯款提交／核帳歷程；新增逾時釋放及核帳逾期提醒的冪等鍵、時間欄位與稽核欄位。
5. 以實際 MySQL 新 schema 驗收商品級退款快照、退款明細、運費退款與管理員審核流程，並補上欠點案件管理。

以上是 schema 差異候選，不是可直接執行的 SQL。依目前離線驗收決定，尚未建立或套用 migration。

## 本輪已完成的離線程式變更

- 完成訂單點數改為第 8 個 Asia/Taipei 日曆日 00:00 生效。
- 共用批次到期時間改為週年日結束後失效，包含月底與閏年情況；完成訂單政策重用共用到期 helper。
- 新版入帳 snapshot 固定為商品實付 1:1、零門檻、`order_completed`、第 8 個台北日曆日生效，並保留舊版 snapshot 的讀取相容性。
- 已完成部分退款不再僅因 `partial` 狀態阻止淨額點數生效；未解決或未知退款狀態仍 fail closed。
- 新增連續兩次核准部分退款與分幣退款回歸測試，確認只回收累積目標的新增差額，並依整筆訂單未滿 NT$1 的餘額捨去點數。
- 已按商品原價比例及最大小數餘數法產生折後商品列金額；新訂單保存商品列快照。實體商品退款改為指定商品列及數量，保存每列退款金額；點數回收依退款後精確金額先換算整單可保留點數。
- 會員新版訂單明細可按商品列與數量申請退款，運費退款獨立輸入；服務退款保留金額申請路徑。管理員退款審核佇列會顯示商品名稱、退回數量及快照退款金額；API 同時回傳已核准退回數量以限制再次申請。
- 新增 `backend/migrations/033_commerce_item_refunds.proposed.sql` 審閱草案，包含精確金額欄位及退款商品明細的 FK／CHECK；尚未套用。

本輪商品訂單、退款、點數與 D+8 定向後端離線回歸：**39/39 通過**；新版退款前台／管理頁 Angular 定向測試：**14/14 通過**；商城前端先前測試 **42/42 通過**；正式 Angular build 先前成功，仍有 `admin-orders.css` budget 警告（14.10 kB，高於 11.00 kB）。上述測試使用離線 fixture／SQL double，不連 MySQL。

P4-4C 本機 runner 的離線 guard 測試：**8/8 通過**。本輪未連接或寫入 MySQL。

## 尚待決策／待驗收

- 「有效匯款資料」確認為金額、匯款日期時間、付款帳戶末五碼；不收完整帳號、不要求交易截圖。
- 人工核帳兩工作日依台灣政府辦公日曆計算，公告補班週末計為工作日；超時只提醒管理員、不自動取消。每年由管理員匯入及確認官方日曆，實際匯入管理和更新流程仍須實作與驗收。
- 期限算法已確認：從提交有效匯款資料當日之後起算，截止為第二個台灣政府工作日 23:59:59（Asia/Taipei）；例如週一提交、週三為工作日，截止為週三 23:59:59。逾期不變更訂單狀態、不釋放點數或庫存。
- 核帳失敗須依原因人工處理，不能自動取消；提交匯款資料後若請求取消，須先核對實際收款事實。已退款／作廢來源批次與欠點同時存在時，不可一律拒絕或直接返成可用點數，須以原批次回收及欠點明細核對。
- 商品折扣分攤已確認為依原商品金額比例採最大小數餘數法；退款須指定商品列及數量。新版網站使用新資料庫，舊版測試資料不回填。
- 使用者已授權測試資料庫 migration，但目前 P4-4C runner 限定另一個固定 commit、乾淨工作目錄，且此 runner 的 SQL 邊界本身禁止 DDL；目前工作目錄 dirty 且 HEAD 不符，未執行 migration。已依使用者選擇新增 `verification/mysql/phase4-p4d-migration-runner-design.md` 作為獨立 DDL runner 設計，尚待審閱、指定隔離目標與另行核准執行。
- 真實 MySQL schema、migration、交易併發、Worker、會員瀏覽器流程及部署驗收仍未完成。

## 商品級退款快照決策（2026-11-14）

- 訂單折扣依商品原金額比例分攤至各商品列，以最大小數餘數法分配至新台幣最小貨幣單位，並確保各列加總精確等於整單折後商品金額。
- 部分退款必須指定訂單商品列及退回數量；退款金額與點數調整依下單時保存的商品折後金額快照計算。
- 新版網站將使用新資料庫，舊版資料不需回填或相容；新 schema 必須從初次下單即保存精確金額快照。
- 使用者已明確授權測試資料庫 migration，但目前 P4-4C runner 固定要求 HEAD `13fd164ab3da20927a2fbdedd82aaeeda8041368` 且工作目錄乾淨；目前 HEAD 為 `1eceef43a094743e9c8e6d51c5d68ed01bc4b580` 且有未提交檔案，故不能在此工作目錄執行該 runner 或繞過檢查。已建立 P4-4D runner 設計草案；尚未連線或執行任何 SQL。

## P4-4D 驗收更新

- Migration 033 仍是 review-only，已核對 signed `INT` 訂單／商品鍵、`BIGINT UNSIGNED` 退款鍵、金額從 `INT UNSIGNED` 轉為 `DECIMAL(12,2) UNSIGNED`；新增退款明細 `(refund_id, order_id)` 子索引以支援複合 FK。尚未以真實 MySQL 核驗。
- 已實作獨立 P4-4D runner；`--list` 離線顯示 hash，preflight 僅唯讀檢查，apply 必須有另一份精確授權、Loopback MySQL 8.4 identity、專用 schema/account、未過期授權與同 Run Tag preflight 報告。Runner 不讀 `.env`、不使用 P4-4C 帳號、不重試或補償 DDL。離線拒絕測試 9/9 通過；未建立授權檔、未提示密碼、未連線或執行 DDL。
- 審核退款時會在訂單鎖內重新鎖定商品列與退款明細，依快照、已核准數量重新計算本次金額，拒絕超退或明細／總額不符。待審核退款鎖住新申請；已核准數量計入上限；已拒絕數量不計入，會員畫面可重新申請。商品全退但運費尚未退時，會員仍可單獨申請退款運費。
- 付款期限改為建立時間起精確 24 小時，恰好到期時間視為逾期；前台顯示精確台北截止時間。跨日與閏日邊界已有測試。
- 本輪定向後端（退款、付款政策、服務訂單）24/24 通過；Angular 商品退款／付款期限定向測試 15/15 通過。
- 完整離線回歸第一次執行：後端 1,065/1,188 通過、121 失敗、2 略過；Angular 574/575 通過、1 失敗。後續修復與重跑結果見下方「完整回歸追蹤」。
- 沒有任何資料庫連線、正式 `.env` 讀取或修改、DDL、migration、交易資料清理或外部服務呼叫。

## Migration 033 執行前檢查清單

1. 先獨立審查 runner、033 SQL 及最新 bundle／migration hash；P4-4C 不可用於 DDL。
2. 由使用者提供／核准一個新的空白、可丟棄 MySQL 8.4 loopback 測試 schema，確認 server UUID、port、schema 前綴及專用 DDL-only 帳號。不可使用正式資料庫或 P4-4C schema/account。
3. 確認目標 schema 與三張來源表為 InnoDB、預期欄位／索引／FK／CHECK 型別相符且零交易列，已有可還原 snapshot；任何既有資料或部分套用立即停止。
4. 完成實際 MySQL 帳號授權與 `SHOW GRANTS` 範圍檢查，並驗證伺服器 identity、strict mode、FK／CHECK 啟用狀態。
5. 逐字核對 preflight 報告 hash、Run Tag、migration／bundle hash、snapshot 與 schema fingerprint；apply 必須另外取得明確核准。
6. 執行後逐步比對四個 DDL 結果、DECIMAL 精度／unsigned、InnoDB、複合 FK 子索引、FK／CHECK 與最終 fingerprint。任何未知結果停止並人工查核，不重跑、不補償。
7. Migration 完成只代表 schema 驗收；應另開一次授權，以 MySQL disposable fixture 驗證下單快照、退款數量併發、拒絕後重申請、累計金額、回滾及付款截止邊界。

## P4-5 開發準備

- 先定義點數欠點案件／清償分配、公司責任補償及商城取消返點的狀態轉移、角色、稽核欄位、唯一鍵與不可變流水；不得由帳戶彙總餘額推測來源。
- 確認點數與庫存保留、人工匯款提交／待核帳／核帳逾期提醒／核帳成功／人工異常各狀態的期限、釋放條件及重試規則；核帳逾期只提醒、不自動取消。
- 先完成資料模型與 migration 審查，再實作交易／鎖順序與失敗回滾；補足 SQL double 競爭測試及獨立 MySQL 併發驗收。
- 前後台介面需區分核准、實際退款、欠點待處理及補償已核發，保留原因與審核人；綠界／物流 API 仍留下一版。
- 在 P4-4D MySQL 033 整合驗收完成前，P4-5 不依賴未驗證的真實 schema，不回填或清除舊會員／交易資料。

## 完整回歸追蹤（2026-11-14）

- 修正商品價格顯示：整數金額不再顯示無意義的 `.00`，仍保留實際小數；價格元件測試 12/12 通過。
- 對齊測試替身／合約：commerce worker fixture 使用目前政策版本、fresh-install CHECK 數量更新至實際 48、SKU 點數訂單 fixture 正確填入空商品退款快照欄位、SKU 現金訂單 fixture 使用目前核准政策；相關定向測試分別通過（worker 14/14、schema／SKU 點數與現金 checkout 37/37）。
- HTTPS proxy 測試依賴 `https-test` 前端 build；先執行 build 後，該測試 3/3 通過。
- 完整 Angular 回歸現為 **576/576 通過**。
- 完整後端回歸現為 **1,079/1,188 通過、107 失敗、2 略過**，仍未全綠。失敗集中於測試資源缺漏：P3 測試找不到 `backend/tools/p3-clean-schema.sql`，P3 wrapper 部分測試缺少暫存 transcript，line-push deployment 找不到 `backend/test/line-push-p3-mysql.cjs`，SKU-G1 測試缺少 `tmp/sku-g1-authorized-once.cjs`、`backend/test/sku-g1-run.cjs`、`verification/SKU_G1_R2_STATEMENTS.review.json` 與 `verification/SKU_DB_P0_ACCEPTANCE_MATRIX.json`。未以 stub、skip 或新造 SQL 掩蓋這些失敗。
- 後端 P4-4 退款／付款期限／服務訂單定向測試 24/24 通過；P4-4D 離線拒絕測試 9/9 通過。Migration 033 仍未執行。

2026-11-17 未解退款欠點案件結案：使用者決定結案只補記已核實的歸屬，不得改動會員欠點；帳務金額若需更正，必須走另一筆獨立稽核交易。新增未掛載的案件分類計畫與交易單元，允許分次分類 redeemed／reserved 點數，按已兌換流水與原預留額檢查歸屬上限，僅在未解額完全分類後回報結案；只追加不可變分類事件，不寫點數流水或更新帳戶。036 審閱草案增加分類事件表及不可變 triggers，仍保留停止保護。交易呼叫端仍須使用管理員授權、請求冪等、同交易稽核及 READ COMMITTED；尚無管理 API／介面或 MySQL 驗證，不能視為可供人工使用。

2026-11-17 案件管理 API factory：新增未掛載的 `backend/routes/points-mall-refund-cases.js`，提供預設關閉的管理員案件查詢、分類及原請求結果查詢路由；查詢筆數限 1–100，分類要求登入、管理員權限、CSRF 與有效 `Idempotency-Key`，結果查詢按管理員請求範圍回報 `not_found`／`unresolved`／`committed` 且不建議重送；API 使用 no-store 回應及隱去儲存錯誤細節。API factory 本身不建立交易、執行稽核或提供持久化；其 application composition 已另行新增，但尚無通過審查的 035／036 schema verifier，整體仍未掛載至 `server.js`。啟用前仍須完成 schema gate、MySQL 驗收及管理介面。

2026-11-17 案件 application composition：新增未掛載的 `backend/services/points-mall-refund-case-application.js`，在既有 READ COMMITTED 商務交易中要求呼叫端提供並通過 035／036 case schema verifier，之後將分類事件、原請求鍵結果及管理稽核置於同一交易；稽核失敗或 schema verifier 拒絕時整筆回滾，重播不重複寫分類或稽核。測試使用 SQL double，不能證明 MySQL 實際 schema／triggers／rollback durability；尚無已驗證的正式 035／036 schema verifier，故 factory 未接到路由或 server，不能啟用。

2026-11-17 退款欠點案件管理 UI：新增受 `POINTS_MALL_REFUND_CASES_UI` feature gate 控制的後台頁、導覽及 API client；僅允許一次分類一個部分，reserved 必須提供原預留訂單，提交後以原請求鍵查詢 UNKNOWN 結果，絕不自動重送。UI 僅在 release bootstrap 取得有效伺服器能力時顯示；目前後端未掛載且能力預設關閉，故頁面尚不能對真實案件操作。定向 Angular 測試 21/21 通過，release-local build 通過；未執行 MySQL、migration 或部署。

UI 瀏覽器冒煙檢查：未登入直接進入新管理路徑會由管理員 guard 導向登入頁；未啟動後端，因此本機公開 API 代理請求回 502，沒有以此宣稱端到端驗收。新頁面互動由 HTTP mock 測試覆蓋；本機 Angular 服務已停止。

2026-11-17 035/036 案件 schema contract 離線盤點：目前應用程式讀寫 `points_mall_point_holds`、`points_mall_point_hold_lots`、`points_mall_refund_evaluations`、`points_mall_refund_reconciliation_cases`、`points_mall_refund_case_resolutions`、`points_mall_refund_hold_impacts`、`points_mall_refund_substitutes` 及 `points_mall_refund_debt_parts`。未來 verifier 至少須核對這些資料表的欄位與型別、InnoDB／字元集、主鍵及查詢索引、每個複合外鍵的欄位順序／目標／刪除規則、命名 CHECK 的實際條件與 ENFORCED 狀態，以及分類／來源證據表的 append-only triggers；動態 ID 欄位須逐一與目標資料庫被參照欄位的實際型別比對，不得把 migration placeholder 當成已決定型別。

這份盤點僅整理應用程式直接依賴的案件子集，不等同於完整 035／036 schema 驗收。035／036 仍是帶停止保護、含未解析型別占位符的審閱草案；036 本身明載釋放沖正等完整交易實作與跨列核對尚未完成。trigger 定義的 production 驗證也須使用明確授權的唯讀 metadata 介面，不可假設 DML 帳號可查 `information_schema.TRIGGERS`。因此本次不建立會回報 `verified: true` 的 verifier、不掛載 API、不連線資料庫；正式 contract 與其 metadata 測試必須待 target schema review 後再定稿，案件功能持續關閉。另新增離線測試，保護草案的第一個可執行 statement 必須仍是停止用 `SIGNAL`，比對案件 store SQL 欄位與提案，並檢查關鍵預留 FK、案件索引、CHECK 與不可變 triggers 的靜態定義。下一次需要另行確認的是隔離 MySQL metadata／DDL 驗收的授權範圍；本次選擇維持離線。

2026-11-17 案件路由回歸：補上實際讀取 `app.routes.ts` 中 feature route 與 disabled fallback 的 Router 測試；能力關閉時導向 readiness，開啟時保留工作台路徑。管理導覽定向測試 11/11 通過；此測試只驗證前端路由，不代表後端能力已掛載或可操作真實案件。

2026-11-17 離線案件 schema verifier 候選：新增 `points-mall-refund-case-schema.js`，檢查應用程式使用的 035／036 子集之 InnoDB／collation、固定欄位與相對於實際 parent columns 的 ID 型別、索引、外鍵順序／目標／動作、精確 CHECK 條件及 append-only trigger 定義；trigger metadata 必須由呼叫端提供唯讀 reader，不直接查詢 `information_schema.TRIGGERS`。schema verifier、migration contract 與案件後端定向測試 26/26 通過，但測試使用合成 metadata，並非真實 MySQL 驗收；目前 verifier 未接入 application/server，亦未確認 production metadata reader 或目標 schema，因此不得據此掛載或啟用案件 API、也不代表 035／036 migration 核准。

2026-11-17 trigger metadata view 權限審查：037 仍是帶首句 `SIGNAL` 停止保護的審閱草案，沒有執行。原草案使用 `TRIGGER_SCHEMA=DATABASE()`，但該條件取決於呼叫 session 的目前預設 schema，未固定綁定目標；現已改成明確 `{{TARGET_SCHEMA}}` 模板，要求未來以經驗證的 `DB_NAME` 固定 view schema 與 `TRIGGER_SCHEMA` 條件，並確認 DEFINER 僅能讀取所需目標資料表的 trigger metadata。應用帳號只可有該 view 的 `SELECT`，不得取得 `TRIGGER` 或廣泛 metadata 權限。使用者其後僅批准在隔離 `cosmetic_e2e_phase4_20261108` 建立單一 037 view；未批准其他 migration 或 app grant。因本機連線設定與專用 operator 設定未通過檢查，沒有連線或執行 DDL；metadata reader、verifier 及案件 API 維持未接線／未掛載／關閉。

2026-11-17 點數商城首版交易接線前置盤點（BLOCKED）：`server.js` 掛載的 `/api/points-mall` 是 `routes/points.js` 中受 feature flag 控制的商品讀取路由；會員 `POST /redemptions` 固定回 503。內部 `points-redemption.redeem()` 仍是立即扣點及扣庫存的舊流程；獨立 `points-mall-runtime` 未掛載，且 `writeApproved=true` 會因尚未完成預留流程而拒絕啟動。`points-mall-hold-store`、`points-mall-stock-hold`、`points-mall-payment-policy`、`points-mall-calendar-snapshot`、退款回收及欠點沖正單元目前沒有整合到這些入口。

目前不能安全接成「建立訂單→預留→匯款申報→核帳」的持久交易：011 草案的 `points_redemption_orders.debit_txn_id` 為 `NOT NULL`；032 fulfillment 依賴該 sidecar，取消證據也要求已存在的 debit/reversal。035 雖提出點數／庫存 hold，但仍有未解析型別且未核准；034 沒有訂單匯款日曆快照 schema；現有 032 只保存管理員核帳後的 shipping receipt，沒有顧客匯款申報、兩工作日 review deadline、日曆版本參照及冪等狀態表。故本輪不改寫舊 debit 流程、不以 JSON envelope 或 SQL double 假裝持久化；所有交易寫入保持關閉。完成接線前需先設計並審查可表達未扣點訂單、hold 轉 consume/release、匯款申報／核帳事件、日曆快照、無 debit 取消，以及冪等 overdue-only admin notification 的 schema，並補足退款來源／沖正的跨列證據。

點數商城 Schema 審閱候選 038：新增獨立的 `backend/migrations/038_points_mall_reservation_payment.proposed.sql`，保留首個可執行 statement 的 `SIGNAL` 停止保護；沒有改寫 011／032／034／035／036 原始草案，沒有執行 DDL 或連線資料庫。候選將 011 sidecar 的 `debit_txn_id` 放寬為 nullable，既有訂單以 `payment_state='legacy'` 保留非 NULL debit；新訂單需先保持 debit 為 NULL，匯款核帳成功才可設為 `paid` 並連結唯一消費 txn。付款期限 CHECK 固定為建立時間後 24 小時；逾期核帳由事件及既有 `commerce_notifications` outbox 記錄提醒，不設自動取消或釋放 hold 的 DDL 路徑。

候選增量擴充既有 `payments` 保存商城申報的毫秒級申報／匯款／核帳期限快照，並以付款種類複合 FK 防止 sidecar 指向一般付款；trigger 固定商城申報事實且保留付款狀態更新。每個日曆年度的付款快照複合 FK 指向 034 不可變選用事件，該事件再連到核准版本與日曆摘要；付款期限本身固定在不可變申報欄位。035 hold 與 011 sidecar 以 owner／debit 複合 FK 對齊，stock hold 以 order-item/product 複合 FK 對齊，釋放 movement 另連到 036 release event。consume 僅轉換同一 stock hold 狀態，不另建立庫存扣減；point／stock hold trigger 只允許 active 一次轉為 consumed 或 released。未扣點取消／逾時的 hold release 沿用 035／036，不要求不存在的 debit/reversal。

新增 `points_mall_payment_events` 保存申報、核帳成功／拒絕、逾期提醒、未付款取消／逾時事件；唯一 event key 供冪等，payment/event type 唯一約束目前使每一份申報最多記錄一次 overdue alert。新增 `points_mall_refund_debt_sources` 逐筆連結 redeemed 欠點、原消費 txn、來源 lot 與實際 allocation，並以 owner/type 複合 FK 鎖定關聯；退款回收服務現況只輸出 aggregate redeemed debt，尚需擴充 source allocation 輸入與 evidence insert。另新增兩個嚴格 CHECK 補上 011 lot expiry 與 036 release reversal 的 NULL/UNKNOWN 分支；原 CHECK 保留，不做資料回填。

Service 契約仍未接線：訂單 application 必須在同一 READ COMMITTED 交易及既有鎖順序下寫 order、idempotency、audit、point/stock holds；使用 `points-mall-hold-store.reserve` 與 `points-mall-stock-hold.reserve`，確認付款後呼叫 `consume` 及 stock hold `consume`（不可再扣庫存）；以 `points-mall-payment-policy`／`points-mall-calendar-snapshot` 驗證申報時間、24 小時期限、政府工作日、版本摘要和核帳期限，並原子保存 payments、calendar snapshots、events 及訂單狀態。逾期工作只可寫一次提醒事件與既有通知 outbox，不能更新狀態、取消或釋放；拒絕申報後的再申報需新 payment row；取消只在政策允許的 unpaid 狀態走 hold release。退款來源保存、settlement/release reverse 必須使用逐筆證據；無法證明的來源維持 reconciliation case，不修改會員餘額。所有呼叫仍未掛載／啟用。

新增結構到服務用途對照：`points_redemption_orders.payment_due_at/payment_state/active_payment_id/active_payment_kind` 由待實作的 mall application/store adapter 管理並由 payment policy 驗證；`payments.payment_kind/mall_submitted_at/mall_transfer_at/mall_review_due_at` 由同一 adapter 以 `points-mall-payment-policy` 的計算結果寫入，申報列的既有 payer/account/amount/status 仍由既有 payments persistence 使用。`points_mall_payment_calendar_snapshots` 由 `points-mall-calendar-snapshot.submit/verify` 寫入及重驗；`points_mall_payment_events` 由 application/store adapter 配合 `order_requests` 與 `commerce_notifications` 寫入。hold 相關複合 FK/trigger 保護 `points-mall-hold-store`、`points-mall-stock-hold`；`points_mall_refund_debt_sources` 需由 `points-mall-refund-recovery-plan` 擴增逐筆 allocation 輸出，再由 `points-mall-refund-evidence-store` 保存，並供 `points-mall-debt-correction` 精確驗證沖正。這些 service 使用契約是待辦，不代表目前欄位已有 caller。

離線驗證：`node --test backend/test/points-mall-proposed-migrations-guard.test.js` 6/6 PASS，覆蓋 035–038 停止保護、候選結構、複合關聯、嚴格 NULL CHECK 與 append-only trigger；這是靜態契約測試，不能視為 MySQL 語法、FK 建立、CHECK enforcement、trigger 執行或交易回滾 PASS。仍未做 Migration、真實寫入、外部通知、commit 或部署。

待決策／MySQL 驗收阻擋：現有 `payments.payer_name` 是 NOT NULL，商城是否維持必填及空白驗證仍需政策決定；逾期提醒的管理員收件者、管道、是否只提醒一次（候選目前以每申報一次表示）須確認。035／036 仍有未解析型別占位符且全為 review-only；038 對其引用型別僅按既有 SQL／fresh-install 定義提出，並未替代 target metadata 核對。必須先核對目標 schema 的各端點 signedness／長度、所有複合索引和外鍵順序、既有 trigger 同時序衝突、CHECK 是否 enforced、MySQL 版本對 CHECK/trigger 的支援、既有 points_lots 是否存在會違反新嚴格 CHECK 的資料，以及 migration DDL 中途失敗的逐步復原程序。正式合成 Schema 尚未依批准範圍完成這些檢查，故不能執行 038、不能做 MySQL 驗收，也不能接線或啟用商城交易。

## 035/036/038 多 SKU 定向修正
- 原 035 以 PRIMARY KEY(order_id) 限制每單一筆 stock hold，不支援多 SKU；uq_mall_stock_hold_debit 與 036 release event 的單一 stock_movement_id 亦會阻擋。
- 修正：stock hold PK 改為 order_item_id；移除 debit 唯一鍵；新增 release_order_id 並以 (release_order_id,user_id) 參照訂單層級 release event；036 release event 移除 stock_movement_id。
- DB 可保證：item/order/product 一致、consumed 必有 debit 且與 point hold 同 owner/debit、released 必有 release movement 與 event。
- 須由 Service 於同交易驗證：debit 為本單 redeem 且分配總額相符、訂單所有 item 同步 consume/release、quantity 等於 order_items、先建立 release event 後更新各 hold、結束後無 active hold。
- Service 契約：points-mall-stock-hold 的 order_id 鎖與 event_key 須改為逐 item（points-mall-hold:{orderId}:{itemId}）；目前未修改。
- 測試為約束模型加靜態檢查，非 MySQL 結果。
