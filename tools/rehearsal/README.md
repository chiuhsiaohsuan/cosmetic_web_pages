# 正式設定演練站（開發筆電）

用途：在筆電上以**正式模式**（`NODE_ENV=production`、全新 `cosmetic_v2`、PM2）完整演練維護窗口的流程，並驗收點數商城兌換。
不會動到現有 UAT 容器、正式主機、真實 LINE 或真實郵件。

| 項目 | 內容 |
|---|---|
| 網站 | http://localhost:4300（新版前端，與後端同網域） |
| 收信（Mailpit） | http://localhost:8125（所有寄出的信都在這裡） |
| 後端 | Ubuntu 26.04、Node 24.18.0、PM2（`cosmetic-api`、`cosmetic-commerce-worker`） |
| 資料庫 | MySQL 8.4.13，`cosmetic_v2`（baseline 與正式相同，站台／商城帳號分開） |
| 設定 | 由 `backend/deploy/production.env.template` 產生，金鑰皆為演練用隨機值 |

需求：Docker Desktop 執行中；在 repo 根目錄執行指令。演練站使用**已 commit 的程式（git HEAD）**，未 commit 的修改不會進入演練站。

## 一、建立演練站（約 3～5 分鐘）

```
node tools/rehearsal/rehearsal.cjs up
```

完成時會顯示網址。若已有演練站，先執行 `down`。

## 二、維護窗口第 5 步（建立管理員、日曆、開啟兌換）

1. 開啟網站 → 註冊。驗證碼信件在 Mailpit。
2. 提升為管理員（相當於正式環境由 DBA 執行）：
   `node tools/rehearsal/rehearsal.cjs promote-admin <你的 email>`，之後**重新登入**。
3. 匯入、核准、選用 2026、2027 日曆（使用正式的日曆工具）：
   `node tools/rehearsal/rehearsal.cjs calendar <管理員 email>`
4. 開啟點數商城兌換：
   `node tools/rehearsal/rehearsal.cjs mall-on`
   會顯示 `Points mall redemption checkout is OPEN.`

## 三、上架資料（後台，以管理員登入）

- **配送方式**（後台「配送方式」）：清單為空時按「建立預設通路」，會建立 7-11、全家 60、郵局 80、宅配 130；可再調整運費、開放範圍或關閉。
- 事業部、分類、一般商品／SKU（含圖片、庫存）
  - 每個一般商品主檔建立後，到後台「付款、退款與療程預約」輸入主檔 ID 與版本按「核准配送」，否則結帳報價會顯示配送條件未符合。
- 點數商城兌換商品（後台點數商城，所需點數、上限、庫存）
- 療程與排班（如需一併驗收）：先在「商品分類」按「＋ 建立「療程」」並新增療程分類，再到「商品管理」→「療程」分頁新增療程
- 首頁熱門商品、適合膚質：在商品編輯頁的「基本資料」勾選（膚質只有美妝商品會出現，用於肌膚檢測後的推薦）

## 四、兌換驗收

會員點數正式上只能由訂單完成後累積，且要 8 天才生效。演練時可直接給測試會員點數：
`node tools/rehearsal/rehearsal.cjs grant-points <會員 email> 5000`（**僅限演練站**，正式環境沒有這個功能）

用一個**一般會員**帳號（不要用管理員）逐項操作：

- [ ] 會員選兌換商品與配送方式 → 點數被保留、庫存被保留
- [ ] 會員申報運費匯款 → 後台看到待核帳，核帳期限為第 2 個工作日 23:59:59
- [ ] 後台核帳 → 出貨（填物流與單號）→ 會員看到出貨資訊
- [ ] 會員在付款前取消 → 點數退回、庫存回補
- [ ] 後台退回匯款申報、後台退款
- [ ] 逾期：不付運費 → 後台「檢查逾期與核帳提醒」列出 → 批次逾期處理 → 點數退回、庫存回補
- [ ] 會員與管理員權限隔離（會員看不到後台、看不到別人的兌換單）

混合結帳驗收（一般商品＋點數兌換商品同一購物車）：

- [ ] 一般商品與兌換商品都加入購物車 → 結帳只出現兩邊都可用的配送方式，運費只收一次
- [ ] 送出後成立一般訂單與一筆「點數保留中」的兌換單，兩邊都標示「合併寄送」
- [ ] 後台「付款核對」確認一般訂單收款 → 1 分鐘內兌換單自動扣點（變成待出貨）
- [ ] 一般訂單逾期或取消（`node tools/rehearsal/rehearsal.cjs expire-order <一般訂單編號>`）→ 1 分鐘內兌換單自動取消，點數與商城庫存退回
- [ ] 只有兌換商品時，從購物車結帳＝原本的兌換流程（運費另行匯款或免運）

既有資料庫升級到 baseline-6：`docker cp backend/schema/cosmetic_v2/051-mixed-checkout-links.sql cosmetic-rh-db:/tmp/051.sql`，再 `docker exec cosmetic-rh-db sh -c "mysql --default-character-set=utf8mb4 < /tmp/051.sql"`（重新 `up` 會自動套用）。

配送方式驗收：

- [ ] 一般商品結帳可選配送方式，超商取貨需填門市（代碼、名稱、地址），宅配／郵局需填地址；運費依通路計算
- [ ] 點數商城兌換的配送選項與運費與後台設定一致
- [ ] 後台修改運費後：已成立的訂單運費不變；修改前取得的報價，送出時要求重新報價
- [ ] 後台關閉某通路後，結帳不再顯示該通路

一般商品的逾期取消也可測：建立未付款訂單後執行
`node tools/rehearsal/rehearsal.cjs expire-order <訂單編號>`，worker 會在 60 秒內自動取消並回補庫存。

LINE／LIFF 不在演練站範圍。

## 其他指令

| 指令 | 用途 |
|---|---|
| `status` | 容器、PM2 程序與功能開關狀態 |
| `logs` | 後端與 worker 最近的日誌 |
| `web` | 重新建置並啟動前端 |
| `down` | 刪除演練站（資料全部清除） |

## 優惠組合的結帳驗證

- `node tools/rehearsal/seed-goods.cjs`：把幾個草稿商品上架（含庫存與配送核准），方便手動下單測試；`--undo` 還原。
- `node tools/rehearsal/check-zoned-checkout.cjs`：分區搭配從報價、下單、付款到部分退款的自動核對，部署前跑一次。
  它會暫停會影響價格的進行中活動、建立測試活動，結束時無論成功或失敗都會刪除測試活動、恢復暫停的活動並還原商品；
  訂單與退款保留在演練站。帳號只從環境變數讀取：

  ```bash
  RH_ADMIN_EMAIL=… RH_ADMIN_PASSWORD=… RH_MEMBER_EMAIL=… RH_MEMBER_PASSWORD=… node tools/rehearsal/check-zoned-checkout.cjs
  ```

  每一項核對會顯示 ✓ 或 ✗；全部通過時結束代碼為 0。
