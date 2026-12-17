-- cosmetic_v2 071 :: Order numbers. Applied after 070, as the same local DBA account.
-- orders.order_no: the 訂單編號 members and the admin see, e.g. 261217K7Q4M2 = the Taipei order date (yymmdd) and six
-- random characters from 23456789ABCDEFGHJKMNPQRSTUVWXYZ (no 0/O, 1/I/L). It tells nothing about how many orders the
-- shop takes; orders.id stays the internal key (links, API, foreign keys) and is unchanged.
-- Existing orders get a number from the day they were placed; trg_orders_order_no gives every new order its number
-- when it is inserted (every way an order is made: goods, treatments, points mall), retrying on the rare repeat.
-- Grants: the definer SELECT/TRIGGER on orders (like the other tables with triggers) and UPDATE on order_no only (the
-- trigger fills it); site and mall accounts unchanged
-- (they already read orders). No change to prices, stock, payments or points.
ALTER TABLE `cosmetic_v2`.`orders` ADD COLUMN `order_no` char(12) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL AFTER `id`;

UPDATE `cosmetic_v2`.`orders` SET `order_no` = CONCAT(DATE_FORMAT(CONVERT_TZ(`created_at`, @@session.time_zone, '+08:00'), '%y%m%d'),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + FLOOR(RAND() * 31), 1), SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + FLOOR(RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + FLOOR(RAND() * 31), 1), SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + FLOOR(RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + FLOOR(RAND() * 31), 1), SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + FLOOR(RAND() * 31), 1))
WHERE `order_no` IS NULL;

ALTER TABLE `cosmetic_v2`.`orders` ADD UNIQUE KEY `uq_orders_order_no` (`order_no`),
  ADD CONSTRAINT `chk_orders_order_no` CHECK ((`order_no` IS NULL) OR (`order_no` REGEXP '^[0-9]{6}[2-9A-HJKMNP-Z]{6}$'));

GRANT SELECT, TRIGGER ON `cosmetic_v2`.`orders` TO 'cosmetic_v2_definer'@'localhost';
-- The trigger sets NEW.order_no as the definer: UPDATE on that one column only.
GRANT UPDATE (`order_no`) ON `cosmetic_v2`.`orders` TO 'cosmetic_v2_definer'@'localhost';

DELIMITER ;;
CREATE DEFINER=`cosmetic_v2_definer`@`localhost` TRIGGER `cosmetic_v2`.`trg_orders_order_no` BEFORE INSERT ON `cosmetic_v2`.`orders` FOR EACH ROW BEGIN
 DECLARE v_no CHAR(12);
 DECLARE i INT;
 IF NEW.order_no IS NULL OR NEW.order_no = '' THEN
   REPEAT
     SET v_no = DATE_FORMAT(UTC_TIMESTAMP() + INTERVAL 8 HOUR, '%y%m%d');
     SET i = 0;
     WHILE i < 6 DO
       SET v_no = CONCAT(v_no, SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + FLOOR(RAND() * 31), 1));
       SET i = i + 1;
     END WHILE;
   UNTIL NOT EXISTS (SELECT 1 FROM orders WHERE order_no = v_no) END REPEAT;
   SET NEW.order_no = v_no;
 END IF;
END ;;
DELIMITER ;
