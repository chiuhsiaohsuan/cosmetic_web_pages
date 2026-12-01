# 新空庫正式部署、切換與回滾設計

本文件為待審核 runbook，**未執行任何正式操作**。每個執行窗口需另有批准、目標身份、負責人、證據與停止條件；不提供可直接套用的正式 SQL 或部署命令。

## 1. 新正式 DB 選擇

|方案|適用條件與優點|限制／驗收|
|---|---|---|
|既有 MySQL Server 建全新 schema|資源較省；帳號只能新schema；舊schema完整保留|必須確認該Server實際8.4 patch與設定；共享故障／I/O／容量；不能為新站原地升級舊Server或重設全域設定|
|同Ubuntu主機、獨立MySQL8.4實例／資料目錄／loopback埠|新版本及設定獨立，舊DB不變；可保留目前app loopback連線方式|需RAM／磁碟／備份容量與雙實例壓測；主機故障仍共因；不能共享datadir、socket、pid、log或服務名|
|獨立主機或受管MySQL8.4|資源與故障隔離較完整|需新基礎設施授權、私網及TLS／CA驗證；目前backend/db.js沒有ssl設定，不能只改DB_HOST就聲稱安全相容|

建議先審查獨立實例的資源可行性；不足再決定獨立主機。若選同Server新schema，需確認Server符合新版測試目標，舊Server版本未知不應誤用CLI版本代替。這是部署選擇待決，不阻擋獨立MySQL8.4合成測試。

API app、DB provisioner、LINE worker、備份帳號分開。App只取得新schema所需權限；無舊schema權限，且無DROP／ALTER／GRANT。LINE正式worker目前嚴格比對逐表grants與CURRENT_ROLE=NONE，不能給它db.*全部權限或root以便通過。trigger definer用可保留且受限帳號，還原演練時確認能運行，不刪除仍被trigger依賴的definer。

## 2. 新舊架構

```mermaid
flowchart LR
  U[瀏覽器] --> H[Firebase Hosting 單一 live release]
  U --> N[Nginx：維護閘門與單一 API upstream]
  N --> B[新版 PM2 cosmetic-api-next：候選固定目錄／獨立埠]
  B --> D[新版 MySQL schema／實例：唯一寫入權威]
  B --> F[新版 uploads 與同層 .sku-private]
  B --> O[新版 outbox]
  O --> W[另行核准的 LINE worker]
  L[舊 cosmetic-api／舊DB／舊uploads] -.保留且外部寫入封閉.-> R[備份／無新交易時的成套回退]
```

新 PM2 名稱／埠為提案，執行前核對未占用；不覆寫 `<production_backend_workdir>`。新 release 使用獨立不可變目錄；環境檔、quote key、approval、uploads 位於 release 外。`server.js` 支援 `process.env.PORT || 3000`，production 未指定listen host，不能假設僅loopback；必須以網路／防火牆隔離新埠，只由Nginx或批准operator到達。

Firebase live切換與Nginx reload不是跨服務原子交易；必須用維護／寫入閘門涵蓋切換窗口。單純切PM2或發布Angular不能防止舊tab／cache繼續寫入。

## 3. 切換前備份與保留

由公司指定資料所有人確認「沒有真實有效會員／訂單／付款／待出貨」並記錄判定時間及非敏感筆數／結論；本輪不讀資料。若發現任一真實有效交易，停止零遷移切換，另提處理方案。

未來授權的操作者備份：舊DB一致性備份及還原點／binlog能力、舊uploads、API版本／依賴／PM2定義、Nginx設定、Firebase live version、網域與TLS設定、舊Secret版本引用。備份加密、受限權限與可還原演練，密碼不進repo／報告。舊商品圖片僅由授權人保留、之後人工上傳，不在本輪搬取。

保留期限、保管者、RPO／RTO、容量／還原時間由公司確認。舊DB／舊檔案／既有測試資料不DROP、不清空、不改寫；舊worker停止、外部寫入封閉，舊backend可停止保留或只供受控唯讀查核。回滾期內不把舊資料清理當作必要步驟。

## 4. 受控切換順序

1. **鎖定版本與窗口。** 記錄新固定archive／schema／Frontend產物hash、配置版本、old Hosting version、old upstream、每個依賴開關、批准人及回退負責人。前置真DB／Linux／完整流程／restore全部通過。
2. **準備新空庫。** 經獨立身份及空庫確認後建schema／48表／7triggers，產生install record並比對SHOW CREATE／gates。無種子舊會員／訂單／LINE／點數。DB_USER等只指新DB。
3. **側邊新服務。** 新PM2程序、獨立PORT、新UPLOAD_ROOT／.sku-private、新JWT及quotekey；DB及檔案最小權限；公共存取與顧客寫入仍封閉；LINE／點數／worker全關。單程序fork為首發基線：註冊驗證碼在process Map，現碼未證明PM2 cluster／跨程序切換能完成驗證，故不宣稱可無縫cluster reload。
4. **內部新系統初始化。** 受限管理入口建立首位admin、驗權限與帳號復原，配置分區／分類，檢查空catalog呈現。先驗選擇性的SKU_PROD scopes與到期監控，非全部一鍵開放。
5. **進維護並停止舊寫入。** 網站顯示維護，Nginx對舊/新所有顧客mutation、register、legacy endpoints、webhook入口及workers採明確停用／gate，留批准的operator入口；等in-flight交易處理完並查unknown，停止舊排程／outbox。採最後備份／切換標記，確認舊DB不再新增有效資料。
6. **API切換。** 核對Nginx配置測試後切到新upstream及正確新圖片路由，仍在維護。不得把.sku-private直接alias成public。保留舊upstream配置供回退，不直接restart覆寫舊cosmetic-api。
7. **Frontend切換。** 發布已驗固定 `dist/cosmetic/browser` 到指定Firebase `web-cosmetic-c11d0` live（另授權才做）。正式production=true、API及image host與Nginx一致；深連結／cache／跨域cookie／CSRF驗收。Firebase版本回退只處理Hosting內容，不回復DB、PM2或API。[Firebase版本與rollback說明](https://firebase.google.com/docs/hosting/manage-hosting-resources#roll_back_to_a_previous_version_of_your_site)。
8. **LINE配置切換。** 若首發包含LINE，依初始化文件先核對Callback／Webhook、session host與channel，再逐項開綁定；真實worker通知須獨立批准，不能因callback成功自動開發送。pending webhook／OAuth challenge的處理不得默默ack後丟棄。
9. **管理員重新上架。** 在新版正式環境且公開購物仍受限時，管理員重新上傳／建立／設定商品，完成圖片與價格／庫存review。可上線空站作「籌備中」，但未具備商品不能宣稱購物功能驗收完成。
10. **只讀健康與內部驗收。** 確認固定候選、DB身份／schema、權限、圖片／catalog、功能旗標、錯誤率／資源。真實正式測試下單或Email／LINE測試不包含在只讀健康檢查，需獨立批准與記錄，不能自動寫合成訂單到正式庫。
11. **開放單一新版寫入。** 先確認舊程式／舊worker／舊DB外部寫入仍關；失效舊session、清理／隔離舊cart快取，處理舊tab；再按順序開註冊／登入／catalog／cart／quote／checkout。點數與兌換仍關閉，對外文案一致。開始記錄第一筆新有效寫入時間T0。
12. **觀察期。** 監控庫存／訂單／支付狀態、request key衝突、commit unknown、schema gate拒絕、outbox積壓／uncertain、磁碟／連線池／延遲及approval到期。觸發門檻與值班owner需在窗口前核定。

舊bundle/cache／localStorage可能持續呼叫相同API且帶舊商品ID。換JWT只解決身份重用，不足以驗證所有匿名舊client路徑。切換前需證明舊client被要求刷新／清空舊cart，或實測與新API安全相容；目前沒有已驗證的全站release-epoch gate，若採此方案須另行實作／測試，不能在runbook假定存在。

## 5. 正式健康檢查與停止條件

現碼沒有已證明的專用 `/health` readiness API，不捏造端點。`/api/v2/catalog/capabilities`、`/api/v2/orders/capabilities` 回200只表示路由與旗標，不證明DB可用。以受保護operator核對新DB身份／schema gate，加實際只讀catalog／admin查詢、`/api/csrf-token` cookie屬性與受控圖片GET、匿名越權401/403；公開回應不暴露DB_UUID／帳號／secret。Frontend source、產物hash與Hosting version一致。

任何錯DB／錯archive、舊token可映射新用戶、外部舊寫入仍存、缺trigger／gate失敗、價格或庫存不一致、圖片私有區外洩、重複通知／款項、不可判定commit、備份不可還原皆停止開放。性能與錯誤率門檻要由容量演練定案，不能臨時以「看起來正常」通過。

## 6. 回滾分界：是否已有新寫入

|情境|安全回退路徑|禁止做法|
|---|---|---|
|尚未開放且沒有新會員／交易；僅新站商品整理|保持維護→停新worker／寫入→保存新DB與新圖片→成套恢復舊API upstream／Hosting／LINE設定；確認舊環境資格後才開舊站|把新整理商品與照片刪除；只rollback Hosting卻仍指新DB|
|已出現新會員／訂單／付款／LINE綁定等有效寫入|先維護／停所有寫入與sender、查in-flight／unknown；保存新DB／binlog／uploads／outbox及時間T0；**新DB維持唯一權威**。優先修正前進或切到已驗證相容新schema的後備build|把API直接改回舊DB、兩邊同時收單、拿上線前空DB備份覆蓋新DB|
|新版程式無相容可用後備|維持維護／唯讀，保全資料，獨立副本修復並驗證後恢復新站；業務另決暫停服務與處理流程|為快速恢復舊站而丟棄新註冊／新訂單；按相同id合併兩庫|
|資料損毀必須restore/PITR|還原到第三個受控目標，驗證至批准恢復點；以ledger／request key／付款／物流／outbox重新對帳及補償後單向切換|直接破壞唯一原始副本；對外已完成付款／通知重發或雙履約|

「已有新寫入」包含新會員、地址、LINE綁定、admin商品／庫存／圖片及有效業務記錄，不只看orders數量。若暫時展示舊Frontend，必須是維護／唯讀且不能讓它寫舊DB；舊build可否操作新DB需另外實測，不預設相容。

恢復前固定唯一writer世代、停舊worker、確認DNS／Nginx只有一個active目標；保留原request key／ledger／reservation與外部結果證據。若誤雙寫，立即停雙方，指定權威DB與逐交易核對／補償，不採自動雙向同步或以自增ID去重。公司不遷舊資料的決策，不能作為刪除切換後新有效資料的依據。
