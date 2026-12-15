-- cosmetic_v2 068 :: 付款方式 settings (後台 › 付款方式). Applied after 067, as the same local DBA account.
-- One row per way to pay that the admin may switch on or off: bank_transfer (銀行轉帳 + 匯款回報), Credit / ATM / CVS
-- (綠界金流 信用卡 / ATM 虛擬帳號 / 超商代碼) and cash_on_delivery (超商取貨付款: 綠界物流 C2C collects the order total
-- at pickup). No row = the default (every way on except cash_on_delivery). The server environment still decides what
-- can work at all (綠界金流 / 綠界物流 switched on, keys present); a switch here only narrows it.
-- Grants: site SELECT/INSERT/UPDATE; mall none. No change to existing tables, prices, stock, orders or points.
CREATE TABLE `cosmetic_v2`.`payment_method_settings` (
  `method` varchar(24) NOT NULL,
  `enabled` tinyint(1) NOT NULL,
  `updated_by` int unsigned DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL,
  `version` int unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`method`),
  CONSTRAINT `chk_payment_method_settings_values` CHECK (((`method` in ('bank_transfer','Credit','ATM','CVS','cash_on_delivery')) and (`enabled` in (0,1))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.`payment_method_settings` TO 'cosmetic_v2_app'@'127.0.0.1';
