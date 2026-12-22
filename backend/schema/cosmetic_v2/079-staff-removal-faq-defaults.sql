-- cosmetic_v2 079 :: 移除服務人員 and default 常見問題. Applied after 078, as the same local DBA account.
-- No grant changes: the site account already has SELECT, INSERT, UPDATE on service_schedule_resources and
-- SELECT, INSERT, UPDATE, DELETE on chat_faqs. The mall account gets nothing. Existing rows are kept.

-- service_schedule_resources.removed_at: when 後台 removed this 服務人員. The row stays, because past slots and
-- appointments point at it. The API removes someone only when no future slot of theirs holds an appointment or a
-- pending request; it then closes their future open slots and switches off their 可承接療程. Adding the same name
-- again clears removed_at.
ALTER TABLE `cosmetic_v2`.`service_schedule_resources`
  ADD COLUMN `removed_at` datetime(3) DEFAULT NULL AFTER `name`;

-- Default 常見問題, only when 後台 has none yet; 後台 can change or delete each one afterwards.
-- The answers send buyers to pages that show the current figures, so they stay right when fees or settings change.
INSERT INTO `cosmetic_v2`.`chat_faqs` (`question`, `answer`, `sort_order`, `created_at`, `updated_at`)
SELECT d.question, d.answer, d.sort_order, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3)
FROM (
  SELECT '運費怎麼算？' AS question,
         '運費依結帳時選擇的配送方式計算，結帳頁會顯示實際金額；符合滿額活動時可享免運。' AS answer, 1 AS sort_order
  UNION ALL SELECT '有哪些付款方式？',
         '可以選擇信用卡、ATM 轉帳、超商代碼繳費或銀行匯款；選擇超商取貨時，也可以取貨付款。實際可用的方式以結帳頁顯示為準。', 2
  UNION ALL SELECT '多久會出貨？',
         '確認付款後會盡快安排出貨。出貨後，會員可以到「我的訂單」查看物流進度；訪客可以用訂單確認信裡的查詢連結查看。', 3
  UNION ALL SELECT '想退貨或換貨怎麼辦？',
         '請到「我的訂單」打開該筆訂單，按「申請退款」或「申請換貨」並填寫原因，客服確認後會再與你聯繫。', 4
  UNION ALL SELECT '療程怎麼預約？',
         '購買療程並完成付款後，到會員中心的「我的療程」選擇想要的時段；需要協助安排的話，也可以直接在這裡留言。', 5
  UNION ALL SELECT '忘記密碼怎麼辦？',
         '在登入頁按「忘記密碼」，輸入註冊時的 Email，再依照信中的連結重新設定密碼。', 6
) AS d
WHERE NOT EXISTS (SELECT 1 FROM `cosmetic_v2`.`chat_faqs`);
