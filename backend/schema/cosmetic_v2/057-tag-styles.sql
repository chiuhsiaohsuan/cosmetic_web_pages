-- cosmetic_v2 057 :: 商品標籤的顏色與樣式 (後台 › 前台展示). Applied after 056, as the same local DBA account.
-- 056 offered three colours (green / gold / neutral) and one look (a vertical 書籤 ribbon). The admin may now pick from
-- ten colours and four styles: ribbon (直式書籤), label (橫式標牌), pill (圓角標籤) and outline (線框標籤).
-- Existing tags keep their colour and get the ribbon style they had. Only the list of allowed values grows: no new
-- table, FK, CHECK or grant (the site account already has SELECT/INSERT/UPDATE on product_tags).
ALTER TABLE `cosmetic_v2`.`product_tags`
  MODIFY COLUMN `tone` enum('green','gold','neutral','ink','sage','rose','blush','terracotta','blue','plum') NOT NULL DEFAULT 'green',
  ADD COLUMN `shape` enum('ribbon','label','pill','outline') NOT NULL DEFAULT 'ribbon' AFTER `tone`;
