# Linux 演練（2026-11-26，開發筆電 Docker）

- 原始碼：commit `d054c37`，以 `git archive` 匯出，不含 Windows `node_modules`、`.env`。
- 環境：`ubuntu:26.04`（26.04.1 LTS、x86_64、glibc 2.43）、Node 24.18.0（官方 SHA-256 已核對）、npm 11.16.0；MySQL 8.4.13（`log_bin=ON`、`log_bin_trust_function_creators=OFF`）。見 `environment.txt`。
- 範圍：只在本機容器，未連正式主機、資料庫、LINE、郵件；所有金鑰與帳密均為合成值，未寫入本資料夾。
- 未涵蓋：systemd／PM2、Nginx、正式 TLS／網域、正式主機磁碟與帳號。

| 步驟 | 結果 | 證據 |
|---|---|---|
| 1 原始碼匯出至新目錄 | PASS（1,065 檔；0 個 node_modules／.env） | — |
| 2 `npm ci`（前端；後端 `--omit=dev`） | PASS，exit 0，lockfile 未變動 | `npm-ci-fe.txt`、`npm-ci-be.txt` |
| 3 Sharp 與上傳（服務帳號 `app`、`UPLOAD_ROOT=/var/lib/cosmetic/uploads` 750、`.sku-private` 700） | 17/17 PASS；檔案 640；其他帳號無法讀取 | `upload-check.json`、`upload-check.cjs` |
| 4a 正式建置 `npm run build` | PASS；`main-CLVAOIFP.js` 與 Windows 建置雜湊相同；sitemap 14 個網址 | `build.txt` |
| 4b 後端測試 | 1,381 項：1,329 PASS／43 FAIL／9 SKIP；失敗皆為 Windows 專用工具（PowerShell、Windows 路徑、本機 MySQL 目錄、一次性授權檔）及 UAT 通道代理測試 | `backend-tests-linux.txt` |
| 5 正式模式啟動檢查 | 14/14 PASS；輸出未洩漏金鑰 | `startup-check.json`、`startup-check.cjs` |
| 6 `cosmetic_v2` 建庫（010→040 root；900 root；901 `cosmetic_v2_app@127.0.0.1` TCP） | PASS：tables 87、fk 179、checks 105、triggers 55、views 1、routines 1、auditView 2、rows 0；站台帳號 auditRows 2、89 行 GRANT（USAGE＋88 表）、無 TRIGGER／EXECUTE／DDL／GRANT OPTION；三個鎖定 GRANT 精確；以 `localhost` 登入被拒 | `mysql-900-901.txt` |

## 注意事項

- npm 11.16 預設**不執行套件安裝腳本**（bcrypt、esbuild、lmdb、msgpackr-extract、@parcel/watcher 被列為 pending）。本次 bcrypt 使用套件內附 linux-x64 預編譯檔、Sharp 使用 Linux 版套件，均正常載入，建置也成功，因此不需核准腳本。正式主機若 npm 版本或設定不同，需重新確認。
- 容器內另裝了 `python3 make g++`，但本次 npm 安裝紀錄沒有原生編譯，正式主機不需要這些工具。
- 前端 `main.release.ts` 需要 `/api/commerce/capabilities` 回傳 `enabled: true`，即後端 `COMMERCE_RELEASE_ENABLED=true`；而它要求 10 個 `SKU_PROD_*` 旗標全部開啟、郵件、匯款說明、LINE 預約連結等全部就緒（S14 驗證未就緒時拒絕啟動）。
