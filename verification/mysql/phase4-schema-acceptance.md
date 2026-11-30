# Phase 4 全新空庫 Schema 驗收

本輪對 `backend/schema/fresh-install-001.sql` 唯讀檢查，未建立 DB 或執行任何 SQL。**靜態盤點可確認，不代表 MySQL 8.4 fresh install 已通過。** 機器可讀完整欄位／鍵／FK 定義見 [phase4-schema-static.json](phase4-schema-static.json)。

## 目標與執行前置

48 張 InnoDB 表、450 欄、48 PK、36 顯式 UNIQUE、54 顯式普通索引、68 FK、48 CHECK、7 trigger。FK 父表皆先建立、對應 integer 型別／unsigned 一致，父表引用皆有完整同序 UNIQUE／PK；本輪沒有發現這些靜態落差。MySQL 自動建的子 FK 索引應在建立後另外記錄，不強行要求實體 index 總數恰好等於顯式數量。

MySQL 8.4 預設拒絕非唯一／部分父鍵參照，驗收保持 `restrict_fk_on_non_standard_key=ON`，不為建表放寬。參考 [MySQL 8.4 系統變數](https://dev.mysql.com/doc/refman/8.4/en/server-system-variables.html#sysvar_restrict_fk_on_non_standard_key)。

全新安裝須由受保護 launcher 核對 DB 名、loopback endpoint、server_uuid、版本、目標無既有 table／trigger／routine，才能載入固定 hash baseline。baseline 沒有 CREATE DATABASE、USE、帳號／權限或 seed；不能依賴操作者 terminal 的預設 DB。不是 rerunnable migration，不准遇 error 後跳過或帶 --force 繼續。

本輪只確認文字；SQL parser、語法／CHECK 與 FK 組合、generated column、trigger 權限、enforcement 及 runtime queries 的 MySQL 8.4 相容性均為 **NOT TESTED**。固定 MySQL 8.4 patch 後驗 `sql_mode`、InnoDB、utf8mb4／collation、time_zone、transaction isolation、foreign_key_checks=1、unique_checks=1。禁止關閉約束求 PASS。

## 核心契約驗收表

|ID|對象|靜態結果|真 DB PASS 條件（目前全部 NOT TESTED）|
|---|---|---|---|
|S01|全空 DB 建立|48 CREATE TABLE＋7 CREATE TRIGGER；無 DROP／TRUNCATE／ALTER／seed|逐 statement 成功、warnings 分類，SHOW CREATE／INFORMATION_SCHEMA 對照完整；無半完成／漏 trigger|
|S02|H2 orders.shipped_at|DATETIME(3) NULL DEFAULT NULL|首次 dispatch timestamp 固定、重送不覆寫、讀寫精度一致|
|S03|H2 shipments.source／status_updated_at|VARCHAR(32) ascii_bin NULL DEFAULT NULL；DATETIME(3) NULL DEFAULT NULL|新增／修改 source=manual；dispatch 同源時間；維持既有「編輯即更新」語義直到另行決策|
|S04|H3 三限額欄|unit VARCHAR16／scope VARCHAR24 ascii_bin nullable；limit INT UNSIGNED nullable|全 NULL 可存但 runtime 不當 unlimited；完整 requests／units／unlimited 可存，部分 NULL／0／錯 scope 拒絕|
|S05|chk_sku_offer_member_limit|有明確 IS NOT NULL 防部分設定 UNKNOWN|比對 ENFORCED=YES 與 MySQL 正規化定義；全組合真 INSERT／UPDATE 負向驗證|
|S06|FK identity|canonical fk_sku_redemption_item_identity，triple 對 order_items(id,order_id,product_id)，ON DELETE RESTRICT，UPDATE 預設 NO ACTION|錯單／錯商品同 id 不通過；NULL order_item_id 保留相容；gate 不只看名稱|
|S07|限額索引|idx_sku_redemption_member_limit(user_id,product_id,quantity)，非 UNIQUE|EXPLAIN 與併發查詢符合要求；缺索引／不可見／prefix index gate 拒絕|
|S08|P1 快照|orders.points_earn_policy JSON NULL；CHECK 限 OBJECT|新單 test-only transaction 固定一次；JSON object 不代表內容合法，validateSnapshot 必須另驗；DB 本身未提供 write-once trigger|
|S09|Money|products、orders、order_items、payments 及價格快照 DECIMAL(12,2)|19.99／39.98／119.98 精確字串 round-trip；raw 非法輸入由 app 拒絕，不能依靠 MySQL rounding|
|S10|JSON 欄位|原生 JSON；部分欄另有 OBJECT CHECK，其他 layout／payload 只驗 JSON 型別|SQL NULL 與 JSON null／array／object 區分；app schema 檢查 shape、key、大小；序列化不寫 BigInt|
|S11|NULL／DEFAULT|actor、某些時間／狀態無 default，runtime 必須明確供值|透過每條新增路由建立資料，strict mode 下無隱式補值／截斷；generated 欄不手寫|
|S12|使用者／unique|email_canonical generated LOWER(TRIM(email))＋unique；原 email 另有 collation unique|大小寫／空白／Unicode／重複註冊與並發明確409；role／status 的合法值還須 app 控制|
|S13|商品／schema依賴|分區／分類複合 FK、family_spec unique、code／slug unique|跨分區錯配、重複規格、缺主圖 active、非法價格／庫存被拒絕|
|S14|冪等／索引|order_requests(scope,key)、inventory event/version、ledger idem、lot source、outbox event/retry unique|同 key 真併發只有一次有效寫入，不把所有 duplicate 直接當成功|
|S15|點數七 trigger|lot 版本釘選；ledger／allocation／audit 禁 UPDATE／DELETE|實際負向 DML 拒絕、合法 earn／activate／redeem／expire 路徑不被錯阻；definer／還原權限演練|
|S16|schema gate|H2、SKU、orders、points、LINE gates 與欄位名稱靜態一致|真正 driver metadata 格式不誤判；故意缺欄／錯 FK／關閉 enforcement fail closed|

## 尚需裁定的結構界線與風險

- `points_lots.chk_points_lot_values`：effective_at 有值、expires_at=NULL 時，第二分支比較為 UNKNOWN；CHECK 允許 UNKNOWN，故不能把它當成「已生效一定有到期日」的 DB 保證。runtime activate 路徑會計算期限，但需 DB 負向重現及政策決定後，另行修正或明確接受該契約。這是靜態風險推導，**沒有宣稱已在 MySQL 重現**。正式點數關閉時不是現金購物必須搬資料的阻擋，點數啟用前必須處理。參考 [MySQL CHECK 的 NULL 語義](https://dev.mysql.com/doc/refman/8.4/en/create-table-check-constraints.html)。
- Money business cap 為 2147483647.00，而 DECIMAL(12,2) 的可表示範圍較大，現有 CHECK 多只驗非負；DB 尚未編碼全部 app 上限。驗收分別測「app 拒絕超界」與「DB 可表示值」，不能要求未定義的 CHECK 拒絕。DB 寫入只授權受審核程式。
- `cart_item(user_id,product_id)`、`payments(order_id)`、`shipments(order_id)` 沒有對應 UNIQUE；不能把單筆效果歸功於不存在的約束。須實測 app lock／request key／狀態檢查在併發及重送下維持約定；若需求為 DB 也強制一對一，需另開設計，不能本輪偷偷加 UNIQUE。
- `points_earn_policy` object CHECK 不驗 version／ruleId／shipping，也不阻止直接 SQL 二次更新；runtime 保護與最小權限是目前界線。沒有資料遷移不會自動補齊此保護。
- business tables 主要 utf8mb4_0900_ai_ci，但 category_groups／categories 為 utf8mb4_general_ci；integer FK 不受字串 collation 差異影響，名稱搜尋／unique／JOIN 字串比較需按實際查詢驗收。
- `line_binding_audit` 沒有對 users 的 FK；本輪不推定錯誤或新增。需確認稽核保留／刪除政策；不得因無 FK 而清理歷史紀錄。
- runtime 沒有通用「所有 SQL 已與 DB 確認」證據。485 字面值盤點中的動態表名、批次 VALUES、JOIN／聚合、FOR SHARE／FOR UPDATE、JSON、INTERVAL、ON DUPLICATE KEY、UTC／NOW(3) 均列入實際 route／service 執行矩陣。字串 scanner 不代替 MySQL compiler。

## 安裝紀錄與失敗恢復

每次安裝建立外部受保護的 install record（不另塞第49張 app 表）：release/source/schema hash、Server UUID／版本、目標身份、statement 序號、開始／結束、success／failed／unknown、最後確認 schema fingerprint、操作者／批准 ID；不含密碼或會員資料。

DDL 有隱含提交，不能宣稱 BEGIN/ROLLBACK 能撤銷整份 baseline。失敗即停止、保留半完成新庫和紀錄，確認已提交物件，再經授權於**另一個新的空 schema**重演；不自動 DROP 舊庫或半完成庫，不以 IF NOT EXISTS 掩蓋不一致。[MySQL DDL 隱含提交說明](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html)。

下列順序由 baseline 直接擷取；「父表」為直接 FK 相依，表全部完成後建立七個 trigger。

## 48 表相依順序

|順序|表|直接 FK 父表|
|---|---|---|
|1|`users`|-|
|2|`business_divisions`|`users`|
|3|`product_category_groups`|`business_divisions`|
|4|`product_categories`|`product_category_groups`, `business_divisions`|
|5|`product_media_assets`|`users`|
|6|`product_families`|`business_divisions`, `product_categories`, `product_media_assets`, `users`|
|7|`products`|`product_categories`, `product_families`, `product_media_assets`|
|8|`product_family_media`|`product_families`, `product_media_assets`|
|9|`product_detail_images`|`products`|
|10|`skin_types`|-|
|11|`product_skin_types`|`products`, `skin_types`|
|12|`cart_item`|`users`, `products`|
|13|`orders`|`users`|
|14|`order_items`|`orders`, `products`|
|15|`order_requests`|-|
|16|`payments`|`orders`|
|17|`shipments`|`orders`|
|18|`catalog_admin_audit`|`users`, `product_families`, `products`|
|19|`sku_inventory_movements`|`products`, `order_items`, `users`|
|20|`product_content_templates`|`users`|
|21|`home_banners`|`users`|
|22|`articles`|-|
|23|`news`|-|
|24|`skin_analysis_records`|`users`|
|25|`member_addresses`|`users`|
|26|`member_address_defaults`|`member_addresses`|
|27|`member_address_requests`|`users`|
|28|`member_email_change_requests`|`users`|
|29|`member_security_rates`|-|
|30|`member_security_audit`|`users`|
|31|`member_mail_jobs`|`users`, `member_email_change_requests`|
|32|`member_notifications`|`users`|
|33|`line_bindings`|`users`|
|34|`line_link_requests`|`users`|
|35|`line_binding_audit`|-|
|36|`notification_outbox`|`orders`, `users`|
|37|`notification_attempts`|`notification_outbox`|
|38|`notification_send_reservations`|`notification_outbox`|
|39|`line_webhook_receipts`|-|
|40|`notification_mock_receipts`|-|
|41|`points_rules`|`users`|
|42|`points_lots`|`users`, `points_rules`|
|43|`points_transactions`|`users`, `points_lots`, `orders`|
|44|`points_allocations`|`points_transactions`, `points_lots`|
|45|`points_accounts`|`users`|
|46|`points_redemption_items`|`products`, `users`|
|47|`points_redemption_orders`|`orders`, `users`, `products`, `points_transactions`, `order_items`|
|48|`points_admin_audit`|`users`|
