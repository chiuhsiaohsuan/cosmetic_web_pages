# Phase 4 點數商城離線串接清單

日期：2026-11-13（Asia/Taipei）。狀態：第 1 步純函式契約完成，尚未串接或取得真實 MySQL 驗收。

本機因儲存空間不足，不建立資料庫。2026-11-13 已執行 HANDOFF 指定的七個離線測試檔，63/63 通過；`server.cjs --plan` 結束碼 0。這些結果不代表交易、DDL 或部署驗收通過。2026-11-08 環境預檢屬歷史紀錄，不覆寫為目前主機狀態。

## 已核對的程式落差

|範圍|現況與來源|待完成|
|---|---|---|
|共用規則|`backend/services/points-mall-policy.js` 已提供 quote、shipping、cancellationLot|將規則接入實際報價與交易；目前未完成|
|舊版兌換|`backend/services/points-redemption.js` shipping 只放行 free；redeem 寫入 free/0/not_required|保留舊單相容；新規則不能只替換運費數字|
|SKU 兌換|`backend/services/sku-points.js` preview 使用 Legacy.shipping；redeem 仍寫入零元免運|將配送選項、目的地及版本納入報價、快照與冪等內容|
|HTTP 邊界|`backend/routes/sku-points.js` 的 POST sku-redemptions 固定 closed|離線開發期間維持 closed|
|DB 契約|011 proposed 定義運費與付款狀態；022 proposed 加入 order_item_id 關聯|核對後續 migration 後，規劃配送代碼、政策版本、收件快照與核款稽核的完整儲存契約；不可假定現有 schema 足夠|
|出貨|`backend/services/orders.js` 使用 freeOrderReady；`src/app/admin/orders/admin-orders.ts` 亦檢查零元免運|建立運費已人工核款的放行條件，並保留舊免運單語意|
|前端|`src/app/points-mall/redemption.ts`、`src/app/services/points.ts` 及管理員訂單頁已有既有流程|同步調整 DTO、配送輸入、運費顯示、核款與出貨操作|

## 已核定商業規則

- 商品逐件設定點數、全點數兌換，不以現金補商品點數差額。
- 宅配通 125 元、郵局 80 元、7-11 與全家各 60 元；僅運費另以人工匯款支付。
- 商品及運費均不累點。
- 取消退點維持各原批次效期；已到期點數不恢復為可用點數，不提供寬限。
- LINE、物流及金流 API 不在本次離線串接範圍。

## 實作順序與完成條件

1. **配送與付款的純函式契約。** 沿用 points-mall-policy 的金額及配送代碼，定義地址／門市兩種目的地、運費待核款與已核款狀態的驗證。補齊未知配送代碼、金額不符、未核款不得出貨、取消與出貨互斥的離線案例。此步不新增 API 或 SQL。
2. **DB 與交易契約草案。** 列出 immutable 配送／商品點數快照、人工核款稽核、取消退點及運費退款事實所需欄位。明確區分扣點成功、運費付款與退款；核對現有 migration、權限、CHECK 與舊單相容性。只產生草案，不套用 DDL。
3. **報價與建立訂單。** 由伺服器設定及帳戶餘額計算；配送與目的地變更使舊報價失效。提交時重驗商品版本、地址／門市、庫存、債務與點數；同交易寫入庫存、扣點、訂單、快照及冪等結果。以記憶體 adapter 驗證中途失敗不產生部分結果。
4. **核款、出貨及取消。** 管理員核款只改運費付款事實；未核款不得出貨。取消按原扣點 allocation 逐批恢復／到期處理，同交易還原庫存並保存稽核；重複操作不得重複扣點、退點或恢復庫存。已付運費取消的退款處置仍須明確定義，不能自動標示已退款。
5. **前後端串接。** 會員可選配送、輸入對應收件資料並確認點數及運費；管理員可核款及檢視履歷。前端與後端共同遵守狀態限制，正式兌換入口保持關閉。
6. **獨立測試主機驗收。** 有足夠空間的主機完成隔離預檢及當輪授權後，才建立合成 DB；驗證 migration、外鍵／CHECK、rollback、併發庫存、扣點／核款／取消冪等、到期邊界與權限。通過前不得宣稱可上線。

## 下一個實作單位

第 1 步已新增 `backend/services/points-mall-fulfillment.js` 與 `backend/test/points-mall-fulfillment.test.js`。地址沿用現有台灣地址驗證；門市使用收件人、電話、門市代碼／名稱／地址快照，不宣稱已驗證門市存在或營業。狀態契約嚴格核對政策版本、配送費及人工匯款方式；只有已核款且待出貨可轉出貨；出貨與取消均為終態。取消保留原付款事實，不宣稱已退款。純函式不代替權限、資料鎖、冪等紀錄或真實交易。

第 2 步已產出 [DB 與交易契約草案](phase4-points-mall-db-contract.md)；後續另有 032 審閱模板，未執行 migration。草案列出取消退點與既有到期 key、來源退款／欠點及鎖序需驗收的邊界。

已新增 `backend/services/points-mall-snapshot.js` 與對應離線測試：運費整數元／canonical decimal string 嚴格轉換、驗證後目的地快照、綁定會員／登入版本／SKU／Offer／規格／配送／地址版本的確認內容組裝與比對。BIGINT ID 保留字串。餘額不納入固定確認摘要，提交時必須重新驗證；摘要不是具認證或效期的 token，submissionEnabled 固定 false。新增 6 項測試通過，連同純函式政策與配送測試共 15 項通過。

報價確認 token、application、四動作 SQL adapter、會員／管理員核對頁及 032 審閱模板已產出。最新後端擴大離線回歸 168/168；前端前次四檔 31/31。詳見 [實作與串接契約](phase4-points-mall-implementation.md)。這不代表 MySQL 約束／併發或正式前後端交易串接已完成；來源退款／欠點取消仍阻擋，正式入口保持關閉。
