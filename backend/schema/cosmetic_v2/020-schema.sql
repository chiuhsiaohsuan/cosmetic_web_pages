-- cosmetic_v2-baseline-4 :: 87 tables, 179 FK, 105 CHECK, indexes, 55 triggers (accepted structure, verbatim)
-- Creating triggers with another DEFINER requires SET_ANY_DEFINER (or SET_USER_ID) for the executing DBA.
-- Seven ledger triggers keep their original big5 client charset (ASCII-only bodies) for byte parity.
USE `cosmetic_v2`;
-- MySQL dump 10.13  Distrib 8.4.13, for Win64 (x86_64)
--
-- Host: (source structure accepted in isolated Phase 4; see MANIFEST.json)
-- ------------------------------------------------------
-- Server version	8.4.13

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!50503 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Table structure for table `articles`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `articles` (
  `id` int NOT NULL AUTO_INCREMENT,
  `date` date NOT NULL,
  `title` varchar(200) NOT NULL,
  `description` text,
  `context` longtext,
  `category` varchar(100) DEFAULT NULL,
  `image` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_articles_date` (`date`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `business_divisions`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `business_divisions` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `code` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `name` varchar(100) NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '0',
  `show_in_nav` tinyint(1) NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `updated_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sku_division_code` (`code`),
  KEY `idx_sku_division_display` (`is_active`,`sort_order`,`id`),
  KEY `fk_sku_division_actor` (`updated_by`),
  CONSTRAINT `fk_sku_division_actor` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_sku_division_flags` CHECK (((`is_active` in (0,1)) and (`show_in_nav` in (0,1)))),
  CONSTRAINT `chk_sku_division_values` CHECK (((`sort_order` >= 0) and (`version` > 0)))
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `cart_item`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `cart_item` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `product_id` int NOT NULL,
  `quantity` int NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_cart_user` (`user_id`),
  KEY `idx_cart_product` (`product_id`),
  CONSTRAINT `fk_cart_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_cart_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_cart_quantity` CHECK ((`quantity` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `catalog_admin_audit`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `catalog_admin_audit` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `actor_user_id` int NOT NULL,
  `action` varchar(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `family_id` bigint unsigned DEFAULT NULL,
  `product_id` int DEFAULT NULL,
  `request_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `before_version` bigint unsigned DEFAULT NULL,
  `after_version` bigint unsigned DEFAULT NULL,
  `before_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `after_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `reason` varchar(200) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sku_catalog_audit_family` (`family_id`,`id`),
  KEY `idx_sku_catalog_audit_product` (`product_id`,`id`),
  KEY `fk_sku_catalog_audit_actor` (`actor_user_id`),
  CONSTRAINT `fk_sku_catalog_audit_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_catalog_audit_family` FOREIGN KEY (`family_id`) REFERENCES `product_families` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_catalog_audit_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `commerce_admin_audit`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `commerce_admin_audit` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `actor_id` int NOT NULL,
  `order_id` int DEFAULT NULL,
  `action` varchar(40) NOT NULL,
  `details` json NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_commerce_audit_order` (`order_id`,`id`),
  KEY `fk_commerce_audit_actor` (`actor_id`),
  CONSTRAINT `fk_commerce_audit_actor` FOREIGN KEY (`actor_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_commerce_audit_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_commerce_audit_details` CHECK ((json_type(`details`) = _utf8mb4'OBJECT'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `commerce_audit_no_update` BEFORE UPDATE ON `commerce_admin_audit` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `commerce_audit_no_delete` BEFORE DELETE ON `commerce_admin_audit` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `commerce_notifications`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `commerce_notifications` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `event_key` varchar(150) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `kind` varchar(40) NOT NULL,
  `payload` json NOT NULL,
  `not_before` datetime(3) NOT NULL,
  `appointment_id` bigint unsigned DEFAULT NULL,
  `appointment_version` bigint unsigned DEFAULT NULL,
  `status` enum('pending','processing','sent','mock_sent','suppressed','unknown','failed') NOT NULL DEFAULT 'pending',
  `provider_key` char(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_commerce_notification_event` (`event_key`),
  UNIQUE KEY `uq_commerce_provider_key` (`provider_key`),
  KEY `idx_commerce_notification_pick` (`status`,`not_before`,`id`),
  KEY `fk_commerce_notice_member` (`user_id`),
  KEY `fk_commerce_notice_appointment` (`appointment_id`),
  CONSTRAINT `fk_commerce_notice_appointment` FOREIGN KEY (`appointment_id`) REFERENCES `service_appointments` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_commerce_notice_member` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_commerce_notice_payload` CHECK ((json_type(`payload`) = _utf8mb4'OBJECT')),
  CONSTRAINT `chk_commerce_notice_version` CHECK ((((`appointment_id` is null) and (`appointment_version` is null)) or ((`appointment_id` is not null) and (`appointment_version` is not null) and (`appointment_version` > 0))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `commerce_order_terms`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `commerce_order_terms` (
  `order_id` int NOT NULL,
  `policy_version` varchar(40) NOT NULL,
  `kind` enum('physical','service') NOT NULL,
  `pricing` json NOT NULL,
  `goods_paid` decimal(12,2) unsigned NOT NULL,
  `shipping_paid` int unsigned NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `payment_due_at` datetime(3) NOT NULL,
  `reported_at` datetime(3) DEFAULT NULL,
  `bank_received_at` datetime(3) DEFAULT NULL,
  `completed_at` datetime(3) DEFAULT NULL,
  `refund_state` enum('none','requested','processing','partial','full') NOT NULL DEFAULT 'none',
  `refunded_goods` decimal(12,2) unsigned NOT NULL DEFAULT '0.00',
  `refunded_shipping` int unsigned NOT NULL DEFAULT '0',
  `points_recovered` int unsigned NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`order_id`),
  KEY `idx_commerce_due` (`payment_due_at`,`order_id`),
  CONSTRAINT `fk_commerce_terms_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_commerce_pricing` CHECK ((json_type(`pricing`) = _utf8mb4'OBJECT')),
  CONSTRAINT `chk_commerce_refunded` CHECK (((`refunded_goods` <= `goods_paid`) and (`refunded_shipping` <= `shipping_paid`) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `commerce_refund_items`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `commerce_refund_items` (
  `refund_id` bigint unsigned NOT NULL,
  `order_id` int NOT NULL,
  `order_item_id` int NOT NULL,
  `quantity` int unsigned NOT NULL,
  `goods_amount` decimal(12,2) unsigned NOT NULL,
  PRIMARY KEY (`refund_id`,`order_item_id`),
  KEY `idx_commerce_refund_items_refund_order` (`refund_id`,`order_id`),
  KEY `idx_commerce_refund_items_order_item` (`order_id`,`order_item_id`),
  CONSTRAINT `fk_commerce_refund_items_order_item` FOREIGN KEY (`order_id`, `order_item_id`) REFERENCES `order_items` (`order_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_commerce_refund_items_refund` FOREIGN KEY (`refund_id`, `order_id`) REFERENCES `commerce_refunds` (`id`, `order_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_commerce_refund_items_values` CHECK (((`quantity` > 0) and (`goods_amount` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `commerce_refunds`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `commerce_refunds` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `request_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `goods_amount` decimal(12,2) unsigned NOT NULL,
  `shipping_amount` int unsigned NOT NULL,
  `reason` varchar(255) NOT NULL,
  `status` enum('requested','approved','rejected') NOT NULL DEFAULT 'requested',
  `refund_reference` varchar(100) DEFAULT NULL,
  `decided_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_commerce_refund_key` (`order_id`,`request_key`),
  UNIQUE KEY `uq_commerce_refund_order` (`id`,`order_id`),
  KEY `idx_commerce_refund_state` (`order_id`,`status`,`id`),
  KEY `fk_commerce_refund_member` (`user_id`),
  KEY `fk_commerce_refund_actor` (`decided_by`),
  CONSTRAINT `fk_commerce_refund_actor` FOREIGN KEY (`decided_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_commerce_refund_member` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_commerce_refund_order` FOREIGN KEY (`order_id`) REFERENCES `commerce_order_terms` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_commerce_refund_decided` CHECK (((`status` = _utf8mb4'requested') or ((`decided_by` is not null) and (`decided_at` is not null)))),
  CONSTRAINT `chk_commerce_refund_positive` CHECK (((`goods_amount` + `shipping_amount`) > 0)),
  CONSTRAINT `chk_commerce_refund_reference` CHECK (((`status` <> _utf8mb4'approved') or ((`refund_reference` is not null) and (char_length(trim(`refund_reference`)) > 0))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `home_banners`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `home_banners` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `image_path` varchar(255) NOT NULL,
  `alt_text` varchar(150) NOT NULL,
  `sort_order` int unsigned NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '0',
  `version` int unsigned NOT NULL DEFAULT '1',
  `updated_by` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_home_banners_public` (`is_active`,`sort_order`,`id`),
  KEY `fk_home_banners_actor` (`updated_by`),
  CONSTRAINT `fk_home_banners_actor` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_home_banner_active` CHECK ((`is_active` in (0,1)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `line_binding_audit`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `line_binding_audit` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `binding_version` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `action` varchar(30) NOT NULL,
  `consent_version` varchar(40) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_binding_audit` (`user_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `line_bindings`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `line_bindings` (
  `user_id` int NOT NULL,
  `line_user_id` varchar(33) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `binding_version` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `notifications_enabled` tinyint(1) NOT NULL DEFAULT '0',
  `consent_at` datetime(3) DEFAULT NULL,
  `consent_version` varchar(40) DEFAULT NULL,
  `bound_at` datetime(3) DEFAULT NULL,
  `blocked` tinyint(1) NOT NULL DEFAULT '0',
  `friendship_confirmed_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uq_line_user_id` (`line_user_id`),
  CONSTRAINT `fk_line_binding_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `line_link_requests`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `line_link_requests` (
  `state_hash` char(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `user_id` int NOT NULL,
  `session_hash` char(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `nonce` varchar(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `code_verifier` varchar(128) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `expected_version` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `consumed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`state_hash`),
  KEY `idx_line_link_expiry` (`expires_at`),
  KEY `idx_line_link_user` (`user_id`),
  CONSTRAINT `fk_line_link_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `line_webhook_receipts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `line_webhook_receipts` (
  `event_id` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `received_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`event_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_address_defaults`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_address_defaults` (
  `user_id` int NOT NULL,
  `address_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`user_id`),
  KEY `fk_member_address_default_owner` (`user_id`,`address_id`),
  CONSTRAINT `fk_member_address_default_owner` FOREIGN KEY (`user_id`, `address_id`) REFERENCES `member_addresses` (`user_id`, `id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_address_requests`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_address_requests` (
  `user_id` int NOT NULL,
  `request_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `payload_hash` char(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `result_json` json NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`user_id`,`request_key`),
  CONSTRAINT `fk_member_address_request_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_addresses`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_addresses` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `recipient_name` varchar(50) NOT NULL,
  `phone` varchar(24) NOT NULL,
  `county` varchar(12) NOT NULL,
  `district` varchar(12) NOT NULL,
  `address_detail` varchar(150) NOT NULL,
  `postal_code` char(3) NOT NULL,
  `address_data_version` varchar(64) NOT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_member_address_owner` (`user_id`,`id`),
  CONSTRAINT `fk_member_address_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_member_address_version` CHECK ((`version` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_email_change_requests`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_email_change_requests` (
  `id` char(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `user_id` int NOT NULL,
  `purpose` enum('email_change') NOT NULL,
  `previous_email` varchar(254) NOT NULL,
  `new_email_canonical` varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `code_hmac` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `auth_version` int unsigned NOT NULL,
  `failed_attempts` smallint unsigned NOT NULL DEFAULT '0',
  `expires_at` datetime(3) NOT NULL,
  `resend_after` datetime(3) NOT NULL,
  `reauthenticated_at` datetime(3) NOT NULL,
  `consumed_at` datetime(3) DEFAULT NULL,
  `invalidated_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_email_change_user` (`user_id`,`created_at`,`id`),
  KEY `idx_email_change_expiry` (`expires_at`),
  CONSTRAINT `fk_email_change_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_mail_jobs`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_mail_jobs` (
  `id` char(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `user_id` int NOT NULL,
  `event_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `kind` enum('email_change_code','email_changed_notice') NOT NULL,
  `challenge_id` char(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `payload_cipher` text,
  `status` enum('queued','processing','sent','suppressed','uncertain') NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_member_mail_event` (`event_key`),
  KEY `idx_member_mail` (`status`,`created_at`),
  KEY `fk_member_mail_user` (`user_id`),
  KEY `fk_member_mail_challenge` (`challenge_id`),
  CONSTRAINT `fk_member_mail_challenge` FOREIGN KEY (`challenge_id`) REFERENCES `member_email_change_requests` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_member_mail_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_notifications`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_notifications` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `event_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `kind` varchar(40) NOT NULL,
  `category` varchar(20) NOT NULL,
  `reference_id` varchar(64) NOT NULL,
  `title` varchar(100) NOT NULL,
  `summary` varchar(300) NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `read_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_member_notification_event` (`user_id`,`event_key`),
  KEY `idx_member_notification_unread` (`user_id`,`read_at`,`id`),
  KEY `idx_member_notification_list` (`user_id`,`id`),
  KEY `idx_member_notification_category` (`user_id`,`category`,`id`),
  CONSTRAINT `fk_member_notification_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_member_notification_category` CHECK ((`category` in (_utf8mb4'order',_utf8mb4'payment',_utf8mb4'shipment',_utf8mb4'security',_utf8mb4'points')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_security_audit`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_security_audit` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `action` varchar(60) NOT NULL,
  `reference_id` char(36) NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_member_audit` (`user_id`,`created_at`),
  CONSTRAINT `fk_member_audit_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `member_security_rates`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `member_security_rates` (
  `scope_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `window_start` datetime(3) NOT NULL,
  `attempts` int unsigned NOT NULL,
  PRIMARY KEY (`scope_hash`,`window_start`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `news`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `news` (
  `id` int NOT NULL AUTO_INCREMENT,
  `date` date NOT NULL,
  `title` varchar(200) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_news_date` (`date`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `notification_attempts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `notification_attempts` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `outbox_id` bigint unsigned NOT NULL,
  `lease_token` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `sender_mode` enum('mock','line') NOT NULL,
  `outcome` varchar(40) NOT NULL DEFAULT 'started',
  `http_status` int DEFAULT NULL,
  `request_id` varchar(100) DEFAULT NULL,
  `started_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `finished_at` datetime(3) DEFAULT NULL,
  `phase` varchar(24) NOT NULL DEFAULT 'claimed',
  `retry_key` char(36) CHARACTER SET ascii COLLATE ascii_general_ci DEFAULT NULL,
  `error_class` varchar(40) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_notification_attempt_lease` (`lease_token`),
  KEY `idx_attempt_event` (`outbox_id`,`id`),
  CONSTRAINT `fk_notification_attempt_outbox` FOREIGN KEY (`outbox_id`) REFERENCES `notification_outbox` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `notification_mock_receipts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `notification_mock_receipts` (
  `retry_key` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `request_hash` char(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `request_id` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`retry_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `notification_outbox`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `notification_outbox` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `event_key` varchar(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `order_id` int NOT NULL,
  `user_id` int DEFAULT NULL,
  `recipient_id` varchar(33) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `binding_version` char(36) CHARACTER SET ascii COLLATE ascii_general_ci DEFAULT NULL,
  `payload` json NOT NULL,
  `sender_mode` enum('mock','line') NOT NULL DEFAULT 'mock',
  `status` enum('pending','processing','retry','simulated','accepted','cancelled','dead','uncertain') NOT NULL,
  `retry_key` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `attempts` int unsigned NOT NULL DEFAULT '0',
  `available_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lease_token` char(36) CHARACTER SET ascii COLLATE ascii_general_ci DEFAULT NULL,
  `lease_until` datetime(3) DEFAULT NULL,
  `first_attempt_at` datetime(3) DEFAULT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  `last_result` varchar(80) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_notification_event_key` (`event_key`),
  UNIQUE KEY `uq_notification_retry_key` (`retry_key`),
  KEY `idx_outbox_ready` (`status`,`available_at`,`id`),
  KEY `idx_outbox_lease` (`status`,`lease_until`),
  KEY `idx_outbox_user` (`user_id`,`status`),
  KEY `fk_outbox_order` (`order_id`),
  CONSTRAINT `fk_outbox_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_outbox_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `notification_send_reservations`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `notification_send_reservations` (
  `retry_key` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `outbox_id` bigint unsigned NOT NULL,
  `lease_token` char(36) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`retry_key`),
  UNIQUE KEY `uq_notification_reservation_outbox` (`outbox_id`),
  UNIQUE KEY `uq_notification_reservation_lease` (`lease_token`),
  CONSTRAINT `fk_notification_reservation_outbox` FOREIGN KEY (`outbox_id`) REFERENCES `notification_outbox` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `order_items`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `order_items` (
  `id` int NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `product_id` int NOT NULL,
  `quantity` int NOT NULL,
  `price` decimal(12,2) NOT NULL,
  `goods_paid_snapshot` decimal(12,2) DEFAULT NULL,
  `snapshot_version` smallint unsigned DEFAULT NULL,
  `family_id_snapshot` bigint unsigned DEFAULT NULL,
  `product_name_snapshot` varchar(100) DEFAULT NULL,
  `sku_code_snapshot` varchar(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `sku_label_snapshot` varchar(80) DEFAULT NULL,
  `family_version_snapshot` bigint unsigned DEFAULT NULL,
  `sku_version_snapshot` bigint unsigned DEFAULT NULL,
  `regular_price_snapshot` decimal(12,2) DEFAULT NULL,
  `member_price_snapshot` decimal(12,2) DEFAULT NULL,
  `price_basis` varchar(20) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `product_snapshot` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sku_order_item_identity` (`id`,`order_id`,`product_id`),
  UNIQUE KEY `uq_order_items_order_item` (`order_id`,`id`),
  KEY `idx_order_items_order` (`order_id`),
  KEY `idx_order_items_product` (`product_id`),
  CONSTRAINT `fk_order_items_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_order_items_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_order_items_goods_paid_snapshot` CHECK (((`goods_paid_snapshot` is null) or (`goods_paid_snapshot` >= 0))),
  CONSTRAINT `chk_order_items_values` CHECK (((`quantity` > 0) and (`price` >= 0))),
  CONSTRAINT `chk_sku_order_snapshot` CHECK (((`snapshot_version` is null) or ((`snapshot_version` = 1) and (`family_id_snapshot` is not null) and (`product_name_snapshot` is not null) and (char_length(trim(`product_name_snapshot`)) > 0) and (`sku_code_snapshot` is not null) and (char_length(`sku_code_snapshot`) > 0) and (`sku_label_snapshot` is not null) and (char_length(trim(`sku_label_snapshot`)) > 0) and (`family_version_snapshot` is not null) and (`family_version_snapshot` > 0) and (`sku_version_snapshot` is not null) and (`sku_version_snapshot` > 0) and (`product_snapshot` is not null) and (json_type(`product_snapshot`) = _utf8mb4'OBJECT') and (`price_basis` is not null) and (`price_basis` in (_ascii'regular',_ascii'member',_ascii'points')) and (((`price_basis` = _ascii'points') and (`price` = 0)) or ((`price_basis` in (_ascii'regular',_ascii'member')) and (`regular_price_snapshot` is not null) and (`member_price_snapshot` is not null) and (`member_price_snapshot` >= 0) and (`regular_price_snapshot` >= `member_price_snapshot`) and (((`price_basis` = _ascii'regular') and (`price` = `regular_price_snapshot`)) or ((`price_basis` = _ascii'member') and (`price` = `member_price_snapshot`))))))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `order_requests`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `order_requests` (
  `scope` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `request_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `payload_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `result_json` json DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`scope`,`request_key`),
  KEY `idx_order_requests_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `orders`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `orders` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int DEFAULT NULL,
  `receiver_name` varchar(50) NOT NULL,
  `receiver_phone` varchar(20) NOT NULL,
  `receiver_email` varchar(254) NOT NULL DEFAULT '',
  `receiver_address` varchar(255) NOT NULL,
  `receiver_county` varchar(12) DEFAULT NULL,
  `receiver_district` varchar(12) DEFAULT NULL,
  `receiver_postal_code` char(3) DEFAULT NULL,
  `receiver_address_detail` varchar(150) DEFAULT NULL,
  `receiver_address_data_version` varchar(64) DEFAULT NULL,
  `total_amount` decimal(12,2) NOT NULL,
  `points_earn_policy` json DEFAULT NULL,
  `payment_method` enum('bank_transfer','cash_on_delivery','points') NOT NULL DEFAULT 'bank_transfer',
  `order_status` varchar(30) NOT NULL,
  `payment_status` varchar(30) NOT NULL,
  `cancel_reason` varchar(255) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `paid_at` datetime DEFAULT NULL,
  `cancelled_at` datetime DEFAULT NULL,
  `completed_at` datetime DEFAULT NULL,
  `customer_received_at` datetime DEFAULT NULL,
  `shipped_at` datetime(3) DEFAULT NULL,
  `shipped_at_basis` enum('UTC') DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_orders_user_created` (`user_id`,`created_at`,`id`),
  KEY `idx_orders_created` (`created_at`,`id`),
  KEY `idx_orders_payment_created` (`payment_method`,`created_at`,`id`,`order_status`),
  KEY `idx_orders_created_filter` (`created_at`,`id`,`payment_method`,`order_status`),
  KEY `idx_orders_status_created` (`order_status`,`created_at`,`id`,`payment_method`),
  CONSTRAINT `fk_orders_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_order_earn_policy` CHECK (((`points_earn_policy` is null) or (json_type(`points_earn_policy`) = _utf8mb4'OBJECT'))),
  CONSTRAINT `chk_order_shipped_basis` CHECK (((`shipped_at_basis` is null) or ((`shipped_at_basis` = _big5'UTC') and (`shipped_at` is not null)))),
  CONSTRAINT `chk_orders_total` CHECK ((`total_amount` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `payments`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `payments` (
  `id` int NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `payer_name` varchar(200) DEFAULT NULL,
  `account_last5` char(5) NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `status` varchar(30) NOT NULL,
  `submitted_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `confirmed_at` datetime DEFAULT NULL,
  `payment_kind` enum('order_payment','points_mall_shipping') NOT NULL DEFAULT 'order_payment',
  `mall_submitted_at` datetime(3) DEFAULT NULL,
  `mall_transfer_at` datetime(3) DEFAULT NULL,
  `mall_review_due_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payments_id_order_kind` (`id`,`order_id`,`payment_kind`),
  KEY `idx_payments_order` (`order_id`,`id`),
  KEY `idx_payments_mall_review` (`payment_kind`,`status`,`mall_review_due_at`,`id`),
  CONSTRAINT `fk_payments_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_payments_amount` CHECK ((`amount` >= 0)),
  CONSTRAINT `chk_payments_mall_report` CHECK ((((`payment_kind` = _utf8mb4'order_payment') and (`payer_name` is not null) and (`mall_submitted_at` is null) and (`mall_transfer_at` is null) and (`mall_review_due_at` is null)) or ((`payment_kind` = _utf8mb4'points_mall_shipping') and ((`payer_name` is null) or (char_length(trim(`payer_name`)) > 0)) and (`mall_submitted_at` is not null) and (`mall_transfer_at` is not null) and (`mall_review_due_at` is not null) and (`amount` > 0) and (`account_last5` is not null) and regexp_like(`account_last5`,_utf8mb4'^[0-9]{5}$') and (`mall_review_due_at` > `mall_submitted_at`))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_mall_payment_report_insert_guard` BEFORE INSERT ON `payments` FOR EACH ROW BEGIN
 DECLARE v_state VARCHAR(30);
 DECLARE v_due DATETIME(3);
 DECLARE v_fee INT UNSIGNED;
 IF NEW.payment_kind='points_mall_shipping' THEN
   SET v_state=(SELECT payment_state FROM points_redemption_orders WHERE order_id=NEW.order_id);
   SET v_due=(SELECT payment_due_at FROM points_redemption_orders WHERE order_id=NEW.order_id);
   SET v_fee=(SELECT shipping_fee FROM points_redemption_orders WHERE order_id=NEW.order_id);
   -- Free-shipping (no_payment_required), awaiting_review, paid, cancelled and expired orders
   -- cannot accept a report. A resubmission after rejection is accepted only before the original
   -- 24-hour deadline, which is never reset because payment_due_at is pinned by the sidecar CHECK.
   IF v_state IS NULL OR v_state<>'awaiting_payment' OR v_due IS NULL OR v_fee IS NULL OR
      NEW.mall_submitted_at>=v_due OR NEW.amount<>v_fee THEN
     SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment report not accepted for this order';
   END IF;
 END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_mall_payment_report_pin` BEFORE UPDATE ON `payments` FOR EACH ROW BEGIN
 IF (OLD.payment_kind='points_mall_shipping' OR NEW.payment_kind='points_mall_shipping') AND
    (NOT (NEW.payment_kind <=> OLD.payment_kind) OR
     NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.payer_name <=> OLD.payer_name) OR
     NOT (NEW.account_last5 <=> OLD.account_last5) OR NOT (NEW.amount <=> OLD.amount) OR
     NOT (NEW.submitted_at <=> OLD.submitted_at) OR
     NOT (NEW.mall_submitted_at <=> OLD.mall_submitted_at) OR
     NOT (NEW.mall_transfer_at <=> OLD.mall_transfer_at) OR
     NOT (NEW.mall_review_due_at <=> OLD.mall_review_due_at)) THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment report facts are immutable';
 END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_mall_payment_report_no_delete` BEFORE DELETE ON `payments` FOR EACH ROW BEGIN
 IF OLD.payment_kind='points_mall_shipping' THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment reports cannot be deleted';
 END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_accounts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_accounts` (
  `user_id` int NOT NULL,
  `pending_points` int unsigned NOT NULL DEFAULT '0',
  `available_points` int unsigned NOT NULL DEFAULT '0',
  `debt_points` int unsigned NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '0',
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_points_account_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_admin_audit`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_admin_audit` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `actor_user_id` int NOT NULL,
  `action` varchar(40) NOT NULL,
  `target_type` varchar(30) NOT NULL,
  `target_ref` varchar(64) NOT NULL,
  `before_hash` char(64) DEFAULT NULL,
  `after_hash` char(64) DEFAULT NULL,
  `reason` varchar(200) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_points_audit_target` (`target_type`,`target_ref`,`id`),
  KEY `fk_points_audit_actor` (`actor_user_id`),
  CONSTRAINT `fk_points_audit_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = big5 */ ;
/*!50003 SET character_set_results = big5 */ ;
/*!50003 SET collation_connection  = big5_chinese_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_audit_no_update` BEFORE UPDATE ON `points_admin_audit` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points audit is append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = big5 */ ;
/*!50003 SET character_set_results = big5 */ ;
/*!50003 SET collation_connection  = big5_chinese_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_audit_no_delete` BEFORE DELETE ON `points_admin_audit` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points audit is append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_allocations`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_allocations` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `txn_id` bigint unsigned NOT NULL,
  `lot_id` bigint unsigned NOT NULL,
  `points` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_points_alloc` (`txn_id`,`lot_id`),
  KEY `idx_points_alloc_lot` (`lot_id`),
  CONSTRAINT `fk_points_alloc_lot` FOREIGN KEY (`lot_id`) REFERENCES `points_lots` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_alloc_txn` FOREIGN KEY (`txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_alloc_nonzero` CHECK ((`points` <> 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = big5 */ ;
/*!50003 SET character_set_results = big5 */ ;
/*!50003 SET collation_connection  = big5_chinese_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_alloc_no_update` BEFORE UPDATE ON `points_allocations` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points allocations are append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = big5 */ ;
/*!50003 SET character_set_results = big5 */ ;
/*!50003 SET collation_connection  = big5_chinese_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_alloc_no_delete` BEFORE DELETE ON `points_allocations` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points allocations are append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_lots`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_lots` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `source_type` enum('order_earn','admin_grant') NOT NULL,
  `source_ref` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rule_id` bigint unsigned DEFAULT NULL,
  `points` int unsigned NOT NULL,
  `matures_at` datetime(3) NOT NULL,
  `effective_at` datetime(3) DEFAULT NULL,
  `expires_at` datetime(3) DEFAULT NULL,
  `voided_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_points_lot_source` (`source_type`,`source_ref`),
  KEY `idx_points_lot_fefo` (`user_id`,`expires_at`,`id`),
  KEY `idx_points_lot_due` (`effective_at`,`matures_at`),
  KEY `idx_points_lot_expiry` (`expires_at`,`id`),
  KEY `fk_points_lot_rule` (`rule_id`),
  CONSTRAINT `fk_points_lot_rule` FOREIGN KEY (`rule_id`) REFERENCES `points_rules` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_lot_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_lot_expiry_strict` CHECK ((((`effective_at` is null) and (`expires_at` is null)) or ((`effective_at` is not null) and (`expires_at` is not null) and (`expires_at` > `effective_at`)))),
  CONSTRAINT `chk_points_lot_values` CHECK (((`points` > 0) and (((`effective_at` is null) and (`expires_at` is null)) or ((`effective_at` is not null) and (`expires_at` is not null) and (`expires_at` > `effective_at`)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = big5 */ ;
/*!50003 SET character_set_results = big5 */ ;
/*!50003 SET collation_connection  = big5_chinese_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_lot_pin` BEFORE UPDATE ON `points_lots` FOR EACH ROW SET
  NEW.user_id=OLD.user_id, NEW.source_type=OLD.source_type, NEW.source_ref=OLD.source_ref,
  NEW.rule_id=OLD.rule_id, NEW.points=OLD.points, NEW.matures_at=OLD.matures_at,
  NEW.created_at=OLD.created_at, NEW.effective_at=COALESCE(OLD.effective_at,NEW.effective_at),
  NEW.expires_at=COALESCE(OLD.expires_at,NEW.expires_at), NEW.voided_at=COALESCE(OLD.voided_at,NEW.voided_at) */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_calendar_approvals`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_calendar_approvals` (
  `version_id` bigint unsigned NOT NULL,
  `calendar_year` smallint unsigned NOT NULL,
  `approved_by` int NOT NULL,
  `approved_at` datetime(3) NOT NULL,
  PRIMARY KEY (`version_id`),
  UNIQUE KEY `uq_mall_calendar_approval_year` (`calendar_year`,`version_id`),
  KEY `fk_mall_calendar_approval_actor` (`approved_by`),
  CONSTRAINT `fk_mall_calendar_approval_actor` FOREIGN KEY (`approved_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_calendar_approval_version` FOREIGN KEY (`calendar_year`, `version_id`) REFERENCES `points_mall_calendar_versions` (`calendar_year`, `id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_calendar_approval_no_update` BEFORE UPDATE ON `points_mall_calendar_approvals` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar approval is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_calendar_approval_no_delete` BEFORE DELETE ON `points_mall_calendar_approvals` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar approval is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_calendar_selection_events`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_calendar_selection_events` (
  `calendar_year` smallint unsigned NOT NULL,
  `revision` bigint unsigned NOT NULL,
  `version_id` bigint unsigned NOT NULL,
  `actor_id` int NOT NULL,
  `request_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `changed_at` datetime(3) NOT NULL,
  PRIMARY KEY (`calendar_year`,`revision`),
  UNIQUE KEY `uq_mall_calendar_event_version` (`calendar_year`,`revision`,`version_id`),
  UNIQUE KEY `uq_mall_calendar_selection_request` (`request_key`),
  KEY `idx_mall_calendar_selection_event_approval` (`calendar_year`,`version_id`),
  KEY `fk_mall_calendar_event_actor` (`actor_id`),
  CONSTRAINT `fk_mall_calendar_event_actor` FOREIGN KEY (`actor_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_calendar_event_approval` FOREIGN KEY (`calendar_year`, `version_id`) REFERENCES `points_mall_calendar_approvals` (`calendar_year`, `version_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_calendar_event_revision` CHECK ((`revision` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_calendar_event_no_update` BEFORE UPDATE ON `points_mall_calendar_selection_events` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar selection event is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_calendar_event_no_delete` BEFORE DELETE ON `points_mall_calendar_selection_events` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar selection event is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_calendar_selections`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_calendar_selections` (
  `calendar_year` smallint unsigned NOT NULL,
  `version_id` bigint unsigned NOT NULL,
  `revision` bigint unsigned NOT NULL,
  `updated_by` int NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`calendar_year`),
  KEY `idx_mall_calendar_selection_approval` (`calendar_year`,`version_id`),
  KEY `fk_mall_calendar_selection_actor` (`updated_by`),
  CONSTRAINT `fk_mall_calendar_selection_actor` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_calendar_selection_approval` FOREIGN KEY (`calendar_year`, `version_id`) REFERENCES `points_mall_calendar_approvals` (`calendar_year`, `version_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_calendar_selection_revision` CHECK ((`revision` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_mall_calendar_versions`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_calendar_versions` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `calendar_year` smallint unsigned NOT NULL,
  `raw_csv` mediumtext NOT NULL,
  `source_url` varchar(2048) NOT NULL,
  `source_sha256` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `calendar_sha256` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `imported_by` int NOT NULL,
  `imported_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mall_calendar_version_year` (`calendar_year`,`id`),
  KEY `fk_mall_calendar_import_actor` (`imported_by`),
  CONSTRAINT `fk_mall_calendar_import_actor` FOREIGN KEY (`imported_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_calendar_version_year` FOREIGN KEY (`calendar_year`) REFERENCES `points_mall_calendar_years` (`calendar_year`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_calendar_source` CHECK ((char_length(trim(`source_url`)) > 0)),
  CONSTRAINT `chk_mall_calendar_year` CHECK ((`calendar_year` between 2000 and 9998))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_calendar_version_no_update` BEFORE UPDATE ON `points_mall_calendar_versions` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar version is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_calendar_version_no_delete` BEFORE DELETE ON `points_mall_calendar_versions` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar version is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_calendar_years`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_calendar_years` (
  `calendar_year` smallint unsigned NOT NULL,
  PRIMARY KEY (`calendar_year`),
  CONSTRAINT `chk_mall_calendar_anchor_year` CHECK ((`calendar_year` between 2000 and 9998))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_mall_cancellation_lots`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_cancellation_lots` (
  `order_id` int NOT NULL,
  `lot_id` bigint unsigned NOT NULL,
  `original_debit_txn_id` bigint unsigned NOT NULL,
  `original_points` int unsigned NOT NULL,
  `restored_points` int unsigned NOT NULL,
  `expired_points` int unsigned NOT NULL,
  `original_expires_at` datetime(3) NOT NULL,
  `reversal_txn_id` bigint unsigned NOT NULL,
  `expiry_txn_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`order_id`,`lot_id`),
  UNIQUE KEY `uq_points_mall_cancel_reversal` (`reversal_txn_id`),
  UNIQUE KEY `uq_points_mall_cancel_expiry` (`expiry_txn_id`),
  KEY `fk_points_mall_cancel_lot_parent` (`order_id`,`original_debit_txn_id`),
  KEY `fk_points_mall_cancel_lot` (`lot_id`),
  CONSTRAINT `fk_points_mall_cancel_expiry` FOREIGN KEY (`expiry_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_cancel_lot` FOREIGN KEY (`lot_id`) REFERENCES `points_lots` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_cancel_lot_parent` FOREIGN KEY (`order_id`, `original_debit_txn_id`) REFERENCES `points_mall_cancellations` (`order_id`, `debit_txn_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_cancel_reversal` FOREIGN KEY (`reversal_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_mall_cancel_lot` CHECK (((`original_points` > 0) and (((`restored_points` = `original_points`) and (`expired_points` = 0) and (`expiry_txn_id` is null)) or ((`restored_points` = 0) and (`expired_points` = `original_points`) and (`expiry_txn_id` is not null)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_mall_cancellations`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_cancellations` (
  `order_id` int NOT NULL,
  `debit_txn_id` bigint unsigned NOT NULL,
  `actor_id` int NOT NULL,
  `reason` varchar(200) NOT NULL,
  `restored_points` int unsigned NOT NULL,
  `expired_points` int unsigned NOT NULL,
  `cancelled_at` datetime(3) NOT NULL,
  PRIMARY KEY (`order_id`),
  UNIQUE KEY `uq_points_mall_cancel_identity` (`order_id`,`debit_txn_id`),
  KEY `fk_points_mall_cancel_debit` (`debit_txn_id`),
  KEY `fk_points_mall_cancel_actor` (`actor_id`),
  CONSTRAINT `fk_points_mall_cancel_actor` FOREIGN KEY (`actor_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_cancel_debit` FOREIGN KEY (`debit_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_cancel_order` FOREIGN KEY (`order_id`) REFERENCES `points_mall_fulfillment` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_mall_cancel` CHECK (((char_length(trim(`reason`)) > 0) and ((`restored_points` + `expired_points`) > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_mall_debt_settlements`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_debt_settlements` (
  `part_id` bigint unsigned NOT NULL,
  `settlement_txn_id` bigint unsigned NOT NULL,
  `settlement_lot_id` bigint unsigned NOT NULL,
  `points` int unsigned NOT NULL,
  PRIMARY KEY (`part_id`,`settlement_txn_id`,`settlement_lot_id`),
  KEY `idx_mall_settlement_allocation` (`settlement_txn_id`,`settlement_lot_id`),
  CONSTRAINT `fk_mall_settlement_allocation` FOREIGN KEY (`settlement_txn_id`, `settlement_lot_id`) REFERENCES `points_allocations` (`txn_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_settlement_part` FOREIGN KEY (`part_id`) REFERENCES `points_mall_refund_debt_parts` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_settlement_points` CHECK ((`points` between 1 and 2147483647))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_debt_settlement_no_update` BEFORE UPDATE ON `points_mall_debt_settlements` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='debt settlement is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_debt_settlement_no_delete` BEFORE DELETE ON `points_mall_debt_settlements` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='debt settlement is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_fulfillment`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_fulfillment` (
  `order_id` int NOT NULL,
  `policy_version` varchar(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `delivery_code` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `envelope` json NOT NULL,
  `shipping_fee` int unsigned NOT NULL,
  `fulfillment_status` enum('pending','shipped','cancelled') NOT NULL DEFAULT 'pending',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  `cancelled_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`order_id`),
  KEY `idx_points_mall_fulfillment_state` (`fulfillment_status`,`order_id`),
  CONSTRAINT `fk_points_mall_fulfillment_order` FOREIGN KEY (`order_id`) REFERENCES `points_redemption_orders` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_mall_delivery_fee` CHECK ((((`delivery_code` = _utf8mb4'pelican') and (`shipping_fee` = 125)) or ((`delivery_code` = _utf8mb4'post') and (`shipping_fee` = 80)) or ((`delivery_code` in (_utf8mb4'seven_eleven',_utf8mb4'family_mart')) and (`shipping_fee` = 60)))),
  CONSTRAINT `chk_points_mall_envelope` CHECK (((json_type(`envelope`) = _utf8mb4'OBJECT') and (json_contains_path(`envelope`,_utf8mb4'all',_utf8mb4'$.canonicalVersion',_utf8mb4'$.mode',_utf8mb4'$.policyVersion',_utf8mb4'$.deliveryCode',_utf8mb4'$.shippingFee',_utf8mb4'$.destination.kind') = 1) and (json_type(json_extract(`envelope`,_utf8mb4'$.canonicalVersion')) = _utf8mb4'INTEGER') and (json_type(json_extract(`envelope`,_utf8mb4'$.mode')) = _utf8mb4'STRING') and (json_type(json_extract(`envelope`,_utf8mb4'$.policyVersion')) = _utf8mb4'STRING') and (json_type(json_extract(`envelope`,_utf8mb4'$.deliveryCode')) = _utf8mb4'STRING') and (json_type(json_extract(`envelope`,_utf8mb4'$.shippingFee')) = _utf8mb4'STRING') and (json_type(json_extract(`envelope`,_utf8mb4'$.destination.kind')) = _utf8mb4'STRING') and (json_extract(`envelope`,_utf8mb4'$.canonicalVersion') = 1) and (json_unquote(json_extract(`envelope`,_utf8mb4'$.mode')) = _utf8mb4'points-mall-shipping-confirmation') and (json_unquote(json_extract(`envelope`,_utf8mb4'$.policyVersion')) = `policy_version`) and (json_unquote(json_extract(`envelope`,_utf8mb4'$.deliveryCode')) = `delivery_code`) and (json_unquote(json_extract(`envelope`,_utf8mb4'$.shippingFee')) = concat(`shipping_fee`,_utf8mb4'.00')) and (((`delivery_code` in (_utf8mb4'pelican',_utf8mb4'post')) and (json_unquote(json_extract(`envelope`,_utf8mb4'$.destination.kind')) = _utf8mb4'address')) or ((`delivery_code` in (_utf8mb4'seven_eleven',_utf8mb4'family_mart')) and (json_unquote(json_extract(`envelope`,_utf8mb4'$.destination.kind')) = _utf8mb4'store'))))),
  CONSTRAINT `chk_points_mall_policy` CHECK ((`policy_version` = _utf8mb4'points-mall-shipping-bank-v1')),
  CONSTRAINT `chk_points_mall_state` CHECK (((`version` > 0) and (`updated_at` >= `created_at`) and (((`fulfillment_status` = _utf8mb4'cancelled') and (`cancelled_at` is not null) and (`cancelled_at` >= `created_at`)) or ((`fulfillment_status` in (_utf8mb4'pending',_utf8mb4'shipped')) and (`cancelled_at` is null)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_mall_hold_release_events`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_hold_release_events` (
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `request_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `released_at` datetime(3) NOT NULL,
  PRIMARY KEY (`order_id`),
  UNIQUE KEY `uq_mall_release_order_owner` (`order_id`,`user_id`),
  UNIQUE KEY `uq_mall_release_request` (`request_key`),
  CONSTRAINT `fk_mall_release_hold` FOREIGN KEY (`order_id`, `user_id`) REFERENCES `points_mall_point_holds` (`order_id`, `user_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_event_no_update` BEFORE UPDATE ON `points_mall_hold_release_events` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold release event is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_event_no_delete` BEFORE DELETE ON `points_mall_hold_release_events` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold release event is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_payment_calendar_snapshots`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_payment_calendar_snapshots` (
  `payment_id` int NOT NULL,
  `order_id` int NOT NULL,
  `payment_kind` enum('order_payment','points_mall_shipping') NOT NULL DEFAULT 'points_mall_shipping',
  `calendar_year` smallint unsigned NOT NULL,
  `revision` bigint unsigned NOT NULL,
  `version_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`payment_id`,`calendar_year`),
  KEY `idx_points_mall_payment_calendar_payment` (`payment_id`,`order_id`,`payment_kind`),
  KEY `idx_points_mall_payment_calendar_event` (`calendar_year`,`revision`,`version_id`),
  CONSTRAINT `fk_points_mall_payment_calendar_event` FOREIGN KEY (`calendar_year`, `revision`, `version_id`) REFERENCES `points_mall_calendar_selection_events` (`calendar_year`, `revision`, `version_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_payment_calendar_payment` FOREIGN KEY (`payment_id`, `order_id`, `payment_kind`) REFERENCES `payments` (`id`, `order_id`, `payment_kind`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_mall_payment_calendar_year` CHECK (((`payment_kind` = _utf8mb4'points_mall_shipping') and (`calendar_year` between 2000 and 9998) and (`revision` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_mall_calendar_snapshot_no_update` BEFORE UPDATE ON `points_mall_payment_calendar_snapshots` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment calendar snapshots are immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_mall_calendar_snapshot_no_delete` BEFORE DELETE ON `points_mall_payment_calendar_snapshots` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment calendar snapshots are immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_payment_events`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_payment_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `payment_id` int DEFAULT NULL,
  `payment_kind` enum('order_payment','points_mall_shipping') NOT NULL DEFAULT 'points_mall_shipping',
  `event_type` enum('report_submitted','payment_confirmed','report_rejected','review_overdue_alerted','reservation_cancelled','payment_expired') NOT NULL,
  `actor_user_id` int DEFAULT NULL,
  `event_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `reason` varchar(200) DEFAULT NULL,
  `occurred_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_points_mall_payment_event_key` (`event_key`),
  UNIQUE KEY `uq_points_mall_payment_event_payment_type` (`payment_id`,`event_type`),
  KEY `idx_points_mall_payment_event_order` (`order_id`,`occurred_at`,`id`),
  KEY `idx_points_mall_payment_event_payment` (`payment_id`,`order_id`,`payment_kind`),
  KEY `idx_points_mall_payment_event_actor` (`actor_user_id`,`occurred_at`,`id`),
  CONSTRAINT `fk_points_mall_payment_event_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_payment_event_order` FOREIGN KEY (`order_id`) REFERENCES `points_redemption_orders` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_payment_event_payment` FOREIGN KEY (`payment_id`, `order_id`, `payment_kind`) REFERENCES `payments` (`id`, `order_id`, `payment_kind`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_mall_payment_event_identity` CHECK (((`payment_kind` = _utf8mb4'points_mall_shipping') and (((`event_type` in (_utf8mb4'report_submitted',_utf8mb4'payment_confirmed',_utf8mb4'report_rejected')) and (`payment_id` is not null) and (`actor_user_id` is not null)) or ((`event_type` = _utf8mb4'review_overdue_alerted') and (`payment_id` is not null) and (`actor_user_id` is null)) or ((`event_type` = _utf8mb4'reservation_cancelled') and (`payment_id` is null) and (`actor_user_id` is not null)) or ((`event_type` = _utf8mb4'payment_expired') and (`payment_id` is null) and (`actor_user_id` is null))))),
  CONSTRAINT `chk_points_mall_payment_event_key` CHECK (regexp_like(`event_key`,_utf8mb4'^[a-f0-9]{64}$')),
  CONSTRAINT `chk_points_mall_payment_event_reason` CHECK ((((`event_type` in (_utf8mb4'report_rejected',_utf8mb4'reservation_cancelled')) and (`reason` is not null) and (char_length(trim(`reason`)) > 0)) or ((`event_type` not in (_utf8mb4'report_rejected',_utf8mb4'reservation_cancelled')) and (`reason` is null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_mall_payment_event_no_update` BEFORE UPDATE ON `points_mall_payment_events` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment events are append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_mall_payment_event_no_delete` BEFORE DELETE ON `points_mall_payment_events` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall payment events are append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_point_hold_lots`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_point_hold_lots` (
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `lot_id` bigint unsigned NOT NULL,
  `points` int unsigned NOT NULL,
  PRIMARY KEY (`order_id`,`lot_id`),
  KEY `idx_mall_point_hold_lot` (`lot_id`,`order_id`),
  KEY `fk_mall_point_hold_lot_parent` (`order_id`,`user_id`),
  CONSTRAINT `fk_mall_point_hold_lot` FOREIGN KEY (`lot_id`) REFERENCES `points_lots` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_point_hold_lot_parent` FOREIGN KEY (`order_id`, `user_id`) REFERENCES `points_mall_point_holds` (`order_id`, `user_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_point_hold_lot_points` CHECK ((`points` between 1 and 2147483647))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_point_hold_lot_no_update` BEFORE UPDATE ON `points_mall_point_hold_lots` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold allocation is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_point_hold_lot_no_delete` BEFORE DELETE ON `points_mall_point_hold_lots` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='hold allocation is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_point_holds`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_point_holds` (
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `points` int unsigned NOT NULL,
  `state` enum('active','consumed','released') NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `finalized_at` datetime(3) DEFAULT NULL,
  `debit_txn_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`order_id`),
  UNIQUE KEY `uq_mall_point_hold_owner` (`order_id`,`user_id`),
  UNIQUE KEY `uq_mall_point_hold_debit` (`debit_txn_id`),
  UNIQUE KEY `uq_mall_point_hold_owner_debit` (`order_id`,`user_id`,`debit_txn_id`),
  KEY `idx_mall_point_hold_user` (`user_id`,`state`,`order_id`),
  KEY `fk_mall_point_hold_redemption_points` (`order_id`,`user_id`,`points`),
  CONSTRAINT `fk_mall_point_hold_debit` FOREIGN KEY (`debit_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_point_hold_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_point_hold_redemption_owner` FOREIGN KEY (`order_id`, `user_id`) REFERENCES `points_redemption_orders` (`order_id`, `user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_point_hold_redemption_points` FOREIGN KEY (`order_id`, `user_id`, `points`) REFERENCES `points_redemption_orders` (`order_id`, `user_id`, `points_spent`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_point_hold_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_point_hold_points` CHECK ((`points` between 1 and 2147483647)),
  CONSTRAINT `chk_mall_point_hold_state` CHECK ((((`state` = _utf8mb4'active') and (`finalized_at` is null) and (`debit_txn_id` is null)) or ((`state` = _utf8mb4'consumed') and (`finalized_at` is not null) and (`finalized_at` >= `created_at`) and (`debit_txn_id` is not null)) or ((`state` = _utf8mb4'released') and (`finalized_at` is not null) and (`finalized_at` >= `created_at`) and (`debit_txn_id` is null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_point_hold_transition` BEFORE UPDATE ON `points_mall_point_holds` FOR EACH ROW BEGIN
 IF OLD.state<>'active' OR NEW.state NOT IN ('consumed','released') OR
    NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.user_id <=> OLD.user_id) OR
    NOT (NEW.points <=> OLD.points) OR NOT (NEW.created_at <=> OLD.created_at) OR
    OLD.finalized_at IS NOT NULL OR OLD.debit_txn_id IS NOT NULL OR
    NEW.finalized_at IS NULL OR NEW.finalized_at<OLD.created_at OR
    (NEW.state='consumed' AND NEW.debit_txn_id IS NULL) OR
    (NEW.state='released' AND NEW.debit_txn_id IS NOT NULL) THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid mall point hold transition';
 END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_point_hold_no_delete` BEFORE DELETE ON `points_mall_point_holds` FOR EACH ROW BEGIN
 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall point holds cannot be deleted';
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_case_resolutions`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_case_resolutions` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `refund_id` bigint unsigned NOT NULL,
  `source_lot_id` bigint unsigned NOT NULL,
  `classification` enum('redeemed','reserved') NOT NULL,
  `hold_order_id` int DEFAULT NULL,
  `points` int unsigned NOT NULL,
  `actor_user_id` int NOT NULL,
  `reason` varchar(500) NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_mall_refund_case_resolution_refund` (`refund_id`,`id`),
  KEY `idx_mall_refund_case_resolution_source` (`source_lot_id`,`classification`,`created_at`),
  KEY `idx_mall_refund_case_resolution_hold` (`hold_order_id`,`source_lot_id`,`classification`),
  KEY `fk_mall_case_resolution_case` (`refund_id`,`source_lot_id`),
  KEY `fk_mall_case_resolution_actor` (`actor_user_id`),
  CONSTRAINT `fk_mall_case_resolution_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_case_resolution_case` FOREIGN KEY (`refund_id`, `source_lot_id`) REFERENCES `points_mall_refund_reconciliation_cases` (`refund_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_case_resolution_hold` FOREIGN KEY (`hold_order_id`, `source_lot_id`) REFERENCES `points_mall_point_hold_lots` (`order_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_case_resolution_points` CHECK (((`points` between 1 and 2147483647) and (((`classification` = _utf8mb4'redeemed') and (`hold_order_id` is null)) or ((`classification` = _utf8mb4'reserved') and (`hold_order_id` is not null))) and (char_length(trim(`reason`)) > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_case_resolution_no_update` BEFORE UPDATE ON `points_mall_refund_case_resolutions` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund case resolution is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_case_resolution_no_delete` BEFORE DELETE ON `points_mall_refund_case_resolutions` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund case resolution is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_debt_parts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_debt_parts` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `refund_id` bigint unsigned NOT NULL,
  `kind` enum('redeemed','reserved') NOT NULL,
  `hold_order_id` int DEFAULT NULL,
  `source_lot_id` bigint unsigned DEFAULT NULL,
  `redeemed_guard` tinyint GENERATED ALWAYS AS ((case when (`kind` = _utf8mb4'redeemed') then 1 else NULL end)) STORED,
  `original_points` int unsigned NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mall_debt_part_refund_id` (`refund_id`,`id`),
  UNIQUE KEY `uq_mall_debt_part_refund_kind_id` (`refund_id`,`kind`,`id`),
  UNIQUE KEY `uq_mall_debt_part_impact` (`refund_id`,`kind`,`hold_order_id`,`source_lot_id`),
  UNIQUE KEY `uq_mall_debt_part_redeemed_guard` (`refund_id`,`redeemed_guard`),
  KEY `idx_mall_debt_part_order` (`refund_id`,`kind`,`created_at`,`id`),
  KEY `fk_mall_debt_impact` (`refund_id`,`hold_order_id`,`source_lot_id`),
  CONSTRAINT `fk_mall_debt_impact` FOREIGN KEY (`refund_id`, `hold_order_id`, `source_lot_id`) REFERENCES `points_mall_refund_hold_impacts` (`refund_id`, `hold_order_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_debt_refund` FOREIGN KEY (`refund_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_debt_part` CHECK (((`original_points` between 1 and 2147483647) and (((`kind` = _utf8mb4'redeemed') and (`hold_order_id` is null) and (`source_lot_id` is null)) or ((`kind` = _utf8mb4'reserved') and (`hold_order_id` is not null) and (`source_lot_id` is not null)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_debt_part_no_update` BEFORE UPDATE ON `points_mall_refund_debt_parts` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt part is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_debt_part_no_delete` BEFORE DELETE ON `points_mall_refund_debt_parts` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt part is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_debt_sources`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_debt_sources` (
  `refund_id` bigint unsigned NOT NULL,
  `user_id` int NOT NULL,
  `source_lot_id` bigint unsigned NOT NULL,
  `debt_part_id` bigint unsigned NOT NULL,
  `debt_kind` enum('redeemed','reserved') NOT NULL DEFAULT 'redeemed',
  `source_txn_id` bigint unsigned NOT NULL,
  `source_type` enum('earn','activate','redeem','expire','revoke','adjust','reversal') NOT NULL DEFAULT 'redeem',
  `points` int unsigned NOT NULL,
  PRIMARY KEY (`refund_id`,`debt_part_id`,`source_txn_id`,`source_lot_id`),
  KEY `idx_mall_refund_debt_source_part` (`refund_id`,`debt_kind`,`debt_part_id`),
  KEY `idx_mall_refund_debt_source_evaluation` (`refund_id`,`user_id`,`source_lot_id`),
  KEY `idx_mall_refund_debt_source_txn` (`source_txn_id`,`user_id`,`source_type`),
  KEY `idx_mall_refund_debt_source_allocation` (`source_txn_id`,`source_lot_id`),
  CONSTRAINT `fk_mall_refund_debt_source_allocation` FOREIGN KEY (`source_txn_id`, `source_lot_id`) REFERENCES `points_allocations` (`txn_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_refund_debt_source_evaluation` FOREIGN KEY (`refund_id`, `user_id`, `source_lot_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`, `user_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_refund_debt_source_part` FOREIGN KEY (`refund_id`, `debt_kind`, `debt_part_id`) REFERENCES `points_mall_refund_debt_parts` (`refund_id`, `kind`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_refund_debt_source_txn` FOREIGN KEY (`source_txn_id`, `user_id`, `source_type`) REFERENCES `points_transactions` (`id`, `user_id`, `type`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_refund_debt_source_points` CHECK (((`debt_kind` = _utf8mb4'redeemed') and (`source_type` = _utf8mb4'redeem') and (`points` between 1 and 2147483647)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_debt_source_no_update` BEFORE UPDATE ON `points_mall_refund_debt_sources` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt source evidence is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_debt_source_no_delete` BEFORE DELETE ON `points_mall_refund_debt_sources` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund debt source evidence is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_evaluations`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_evaluations` (
  `refund_id` bigint unsigned NOT NULL,
  `source_order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `source_lot_id` bigint unsigned DEFAULT NULL,
  `revoke_txn_id` bigint unsigned DEFAULT NULL,
  `outcome` enum('no_earned_lot','no_recovery','posted') NOT NULL,
  `recovered_points` int unsigned NOT NULL,
  `debt_points` int unsigned NOT NULL,
  `evaluated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`refund_id`),
  UNIQUE KEY `uq_mall_refund_source` (`refund_id`,`source_lot_id`),
  UNIQUE KEY `uq_mall_refund_revoke` (`refund_id`,`revoke_txn_id`),
  UNIQUE KEY `uq_mall_refund_revoke_txn` (`revoke_txn_id`),
  UNIQUE KEY `uq_mall_refund_evaluation_owner_source` (`refund_id`,`user_id`,`source_lot_id`),
  KEY `idx_mall_refund_user` (`user_id`,`refund_id`),
  KEY `fk_mall_refund_order` (`refund_id`,`source_order_id`),
  KEY `fk_mall_refund_lot` (`source_lot_id`),
  CONSTRAINT `fk_mall_refund_lot` FOREIGN KEY (`source_lot_id`) REFERENCES `points_lots` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_refund_order` FOREIGN KEY (`refund_id`, `source_order_id`) REFERENCES `commerce_refunds` (`id`, `order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_refund_txn` FOREIGN KEY (`revoke_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_refund_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_refund_evaluation` CHECK ((((`outcome` = _utf8mb4'no_earned_lot') and (`source_lot_id` is null) and (`revoke_txn_id` is null) and (`recovered_points` = 0) and (`debt_points` = 0)) or ((`outcome` = _utf8mb4'no_recovery') and (`source_lot_id` is not null) and (`revoke_txn_id` is null) and (`recovered_points` = 0) and (`debt_points` = 0)) or ((`outcome` = _utf8mb4'posted') and (`source_lot_id` is not null) and (`revoke_txn_id` is not null) and (`recovered_points` between 1 and 2147483647) and (`debt_points` <= `recovered_points`))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_evaluation_no_update` BEFORE UPDATE ON `points_mall_refund_evaluations` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund evaluation is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_evaluation_no_delete` BEFORE DELETE ON `points_mall_refund_evaluations` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund evaluation is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_hold_corrections`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_hold_corrections` (
  `refund_id` bigint unsigned NOT NULL,
  `hold_order_id` int NOT NULL,
  `source_lot_id` bigint unsigned NOT NULL,
  `source_recovery_txn_id` bigint unsigned NOT NULL,
  `debt_correction_txn_id` bigint unsigned DEFAULT NULL,
  `corrected_debt_points` int unsigned NOT NULL,
  `outstanding_debt_points` int unsigned NOT NULL,
  `corrected_substitute_points` int unsigned NOT NULL,
  PRIMARY KEY (`refund_id`,`hold_order_id`,`source_lot_id`),
  UNIQUE KEY `uq_mall_correction_debt` (`debt_correction_txn_id`),
  KEY `idx_mall_correction_recovery` (`source_recovery_txn_id`,`hold_order_id`,`source_lot_id`),
  KEY `idx_mall_correction_release` (`hold_order_id`),
  KEY `fk_mall_correction_recovery` (`refund_id`,`source_recovery_txn_id`),
  CONSTRAINT `fk_mall_correction_debt` FOREIGN KEY (`debt_correction_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_correction_impact` FOREIGN KEY (`refund_id`, `hold_order_id`, `source_lot_id`) REFERENCES `points_mall_refund_hold_impacts` (`refund_id`, `hold_order_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_correction_recovery` FOREIGN KEY (`refund_id`, `source_recovery_txn_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`, `revoke_txn_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_correction_release` FOREIGN KEY (`hold_order_id`) REFERENCES `points_mall_hold_release_events` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_correction_points` CHECK (((`corrected_debt_points` <= 2147483647) and (`corrected_substitute_points` <= 2147483647) and ((`corrected_debt_points` + `corrected_substitute_points`) between 1 and 2147483647) and (`outstanding_debt_points` <= `corrected_debt_points`) and (((`corrected_debt_points` = 0) and (`debt_correction_txn_id` is null)) or ((`corrected_debt_points` > 0) and (`debt_correction_txn_id` is not null)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_correction_no_update` BEFORE UPDATE ON `points_mall_refund_hold_corrections` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold correction is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_correction_no_delete` BEFORE DELETE ON `points_mall_refund_hold_corrections` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold correction is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_hold_impacts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_hold_impacts` (
  `refund_id` bigint unsigned NOT NULL,
  `hold_order_id` int NOT NULL,
  `source_lot_id` bigint unsigned NOT NULL,
  `debt_points` int unsigned NOT NULL,
  `substitute_points` int unsigned NOT NULL,
  PRIMARY KEY (`refund_id`,`hold_order_id`,`source_lot_id`),
  KEY `idx_mall_refund_impact_hold` (`hold_order_id`,`source_lot_id`,`refund_id`),
  CONSTRAINT `fk_mall_impact_hold` FOREIGN KEY (`hold_order_id`, `source_lot_id`) REFERENCES `points_mall_point_hold_lots` (`order_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_impact_refund` FOREIGN KEY (`refund_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_impact_points` CHECK (((`debt_points` <= 2147483647) and (`substitute_points` <= 2147483647) and ((`debt_points` + `substitute_points`) between 1 and 2147483647)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_impact_no_update` BEFORE UPDATE ON `points_mall_refund_hold_impacts` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold impact is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_impact_no_delete` BEFORE DELETE ON `points_mall_refund_hold_impacts` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund hold impact is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_reconciliation_cases`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_reconciliation_cases` (
  `refund_id` bigint unsigned NOT NULL,
  `source_lot_id` bigint unsigned NOT NULL,
  `revoke_txn_id` bigint unsigned NOT NULL,
  `unresolved_points` int unsigned NOT NULL,
  `reason` enum('source_allocation_unclassified') NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`refund_id`),
  UNIQUE KEY `uq_mall_refund_case_source` (`refund_id`,`source_lot_id`),
  KEY `idx_mall_refund_case_pending` (`created_at`,`refund_id`),
  KEY `idx_mall_refund_case_source` (`source_lot_id`,`created_at`),
  KEY `fk_mall_refund_case_recovery` (`refund_id`,`revoke_txn_id`),
  CONSTRAINT `fk_mall_refund_case_recovery` FOREIGN KEY (`refund_id`, `revoke_txn_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`, `revoke_txn_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_refund_case_source` FOREIGN KEY (`refund_id`, `source_lot_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_refund_case_points` CHECK ((`unresolved_points` between 1 and 2147483647))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_case_no_update` BEFORE UPDATE ON `points_mall_refund_reconciliation_cases` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund reconciliation case is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_case_no_delete` BEFORE DELETE ON `points_mall_refund_reconciliation_cases` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund reconciliation case is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_refund_substitutes`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_refund_substitutes` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `refund_id` bigint unsigned NOT NULL,
  `hold_order_id` int NOT NULL,
  `source_lot_id` bigint unsigned NOT NULL,
  `revoke_txn_id` bigint unsigned NOT NULL,
  `substitute_lot_id` bigint unsigned NOT NULL,
  `points` int unsigned NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mall_substitute_impact` (`refund_id`,`hold_order_id`,`source_lot_id`,`substitute_lot_id`),
  UNIQUE KEY `uq_mall_substitute_release_source` (`id`,`refund_id`,`hold_order_id`,`source_lot_id`,`revoke_txn_id`,`substitute_lot_id`),
  KEY `idx_mall_substitute_original` (`revoke_txn_id`,`substitute_lot_id`),
  KEY `fk_mall_substitute_refund_txn` (`refund_id`,`revoke_txn_id`),
  CONSTRAINT `fk_mall_substitute_allocation` FOREIGN KEY (`revoke_txn_id`, `substitute_lot_id`) REFERENCES `points_allocations` (`txn_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_substitute_impact` FOREIGN KEY (`refund_id`, `hold_order_id`, `source_lot_id`) REFERENCES `points_mall_refund_hold_impacts` (`refund_id`, `hold_order_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_substitute_refund_txn` FOREIGN KEY (`refund_id`, `revoke_txn_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`, `revoke_txn_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_substitute_points` CHECK ((`points` between 1 and 2147483647))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_substitute_no_update` BEFORE UPDATE ON `points_mall_refund_substitutes` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund substitute is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_refund_substitute_no_delete` BEFORE DELETE ON `points_mall_refund_substitutes` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='refund substitute is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_release_allocation_reversals`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_release_allocation_reversals` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `release_order_id` int NOT NULL,
  `refund_id` bigint unsigned NOT NULL,
  `held_source_lot_id` bigint unsigned NOT NULL,
  `reversal_kind` enum('refund_recovery','debt_settlement','substitute_recovery') NOT NULL,
  `source_txn_id` bigint unsigned NOT NULL,
  `correction_txn_id` bigint unsigned NOT NULL,
  `allocation_lot_id` bigint unsigned NOT NULL,
  `debt_part_id` bigint unsigned DEFAULT NULL,
  `refund_recovery_txn_id` bigint unsigned DEFAULT NULL,
  `substitute_id` bigint unsigned DEFAULT NULL,
  `debt_part_guard` bigint unsigned GENERATED ALWAYS AS (coalesce(`debt_part_id`,0)) STORED NOT NULL,
  `points` int unsigned NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mall_release_reversal_link` (`release_order_id`,`refund_id`,`held_source_lot_id`,`reversal_kind`,`source_txn_id`,`allocation_lot_id`,`debt_part_guard`),
  KEY `idx_mall_release_reversal_source` (`source_txn_id`,`allocation_lot_id`),
  KEY `idx_mall_release_reversal_correction` (`correction_txn_id`,`allocation_lot_id`),
  KEY `idx_mall_release_reversal_debt_part` (`debt_part_id`),
  KEY `fk_mall_release_reversal_correction_link` (`refund_id`,`release_order_id`,`held_source_lot_id`),
  KEY `fk_mall_release_reversal_debt_settlement` (`debt_part_id`,`source_txn_id`,`allocation_lot_id`),
  KEY `fk_mall_release_reversal_debt_part` (`refund_id`,`debt_part_id`),
  KEY `fk_mall_release_reversal_refund_recovery` (`refund_id`,`refund_recovery_txn_id`),
  KEY `fk_mall_release_reversal_substitute` (`substitute_id`,`refund_id`,`release_order_id`,`held_source_lot_id`,`source_txn_id`,`allocation_lot_id`),
  CONSTRAINT `fk_mall_release_reversal_correction` FOREIGN KEY (`correction_txn_id`, `allocation_lot_id`) REFERENCES `points_allocations` (`txn_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_correction_link` FOREIGN KEY (`refund_id`, `release_order_id`, `held_source_lot_id`) REFERENCES `points_mall_refund_hold_corrections` (`refund_id`, `hold_order_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_debt_part` FOREIGN KEY (`refund_id`, `debt_part_id`) REFERENCES `points_mall_refund_debt_parts` (`refund_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_debt_settlement` FOREIGN KEY (`debt_part_id`, `source_txn_id`, `allocation_lot_id`) REFERENCES `points_mall_debt_settlements` (`part_id`, `settlement_txn_id`, `settlement_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_event` FOREIGN KEY (`release_order_id`) REFERENCES `points_mall_hold_release_events` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_impact` FOREIGN KEY (`refund_id`, `release_order_id`, `held_source_lot_id`) REFERENCES `points_mall_refund_hold_impacts` (`refund_id`, `hold_order_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_refund_recovery` FOREIGN KEY (`refund_id`, `refund_recovery_txn_id`) REFERENCES `points_mall_refund_evaluations` (`refund_id`, `revoke_txn_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_source` FOREIGN KEY (`source_txn_id`, `allocation_lot_id`) REFERENCES `points_allocations` (`txn_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_reversal_substitute` FOREIGN KEY (`substitute_id`, `refund_id`, `release_order_id`, `held_source_lot_id`, `source_txn_id`, `allocation_lot_id`) REFERENCES `points_mall_refund_substitutes` (`id`, `refund_id`, `hold_order_id`, `source_lot_id`, `revoke_txn_id`, `substitute_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_release_reversal_kind_strict` CHECK (((`points` between 1 and 2147483647) and (((`reversal_kind` = _utf8mb4'refund_recovery') and (`debt_part_id` is null) and (`refund_recovery_txn_id` is not null) and (`refund_recovery_txn_id` = `source_txn_id`) and (`substitute_id` is null)) or ((`reversal_kind` = _utf8mb4'debt_settlement') and (`debt_part_id` is not null) and (`refund_recovery_txn_id` is null) and (`substitute_id` is null)) or ((`reversal_kind` = _utf8mb4'substitute_recovery') and (`debt_part_id` is null) and (`refund_recovery_txn_id` is null) and (`substitute_id` is not null))))),
  CONSTRAINT `chk_mall_release_reversal_points` CHECK (((`points` between 1 and 2147483647) and (((`reversal_kind` = _utf8mb4'refund_recovery') and (`debt_part_id` is null) and (`refund_recovery_txn_id` = `source_txn_id`) and (`substitute_id` is null)) or ((`reversal_kind` = _utf8mb4'debt_settlement') and (`debt_part_id` is not null) and (`refund_recovery_txn_id` is null) and (`substitute_id` is null)) or ((`reversal_kind` = _utf8mb4'substitute_recovery') and (`debt_part_id` is null) and (`refund_recovery_txn_id` is null) and (`substitute_id` is not null)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_reversal_no_update` BEFORE UPDATE ON `points_mall_release_allocation_reversals` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reversal evidence is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_reversal_no_delete` BEFORE DELETE ON `points_mall_release_allocation_reversals` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reversal evidence is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_release_expiries`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_release_expiries` (
  `release_order_id` int NOT NULL,
  `lot_id` bigint unsigned NOT NULL,
  `expiry_txn_id` bigint unsigned NOT NULL,
  `points` int unsigned NOT NULL,
  `request_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `expired_at` datetime(3) NOT NULL,
  PRIMARY KEY (`release_order_id`,`lot_id`),
  UNIQUE KEY `uq_mall_release_expiry_txn` (`expiry_txn_id`),
  UNIQUE KEY `uq_mall_release_expiry_request` (`request_key`),
  KEY `idx_mall_release_expiry_lot` (`lot_id`,`expired_at`),
  KEY `fk_mall_release_expiry_allocation` (`expiry_txn_id`,`lot_id`),
  CONSTRAINT `fk_mall_release_expiry_allocation` FOREIGN KEY (`expiry_txn_id`, `lot_id`) REFERENCES `points_allocations` (`txn_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_expiry_event` FOREIGN KEY (`release_order_id`) REFERENCES `points_mall_hold_release_events` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_expiry_hold_lot` FOREIGN KEY (`release_order_id`, `lot_id`) REFERENCES `points_mall_point_hold_lots` (`order_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_expiry_txn` FOREIGN KEY (`expiry_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_release_expiry_points` CHECK ((`points` between 1 and 2147483647))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_expiry_no_update` BEFORE UPDATE ON `points_mall_release_expiries` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release expiry evidence is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_expiry_no_delete` BEFORE DELETE ON `points_mall_release_expiries` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release expiry evidence is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_release_reconciliation_cases`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_release_reconciliation_cases` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `release_order_id` int NOT NULL,
  `refund_id` bigint unsigned NOT NULL,
  `held_source_lot_id` bigint unsigned NOT NULL,
  `issue_kind` enum('debt_settlement','substitute_recovery') NOT NULL,
  `source_txn_id` bigint unsigned NOT NULL,
  `allocation_lot_id` bigint unsigned NOT NULL,
  `debt_part_id` bigint unsigned DEFAULT NULL,
  `substitute_id` bigint unsigned DEFAULT NULL,
  `debt_part_guard` bigint unsigned GENERATED ALWAYS AS (coalesce(`debt_part_id`,0)) STORED NOT NULL,
  `substitute_guard` bigint unsigned GENERATED ALWAYS AS (coalesce(`substitute_id`,0)) STORED NOT NULL,
  `unresolved_points` int unsigned NOT NULL,
  `reason` enum('source_invalid') NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mall_release_case_source` (`release_order_id`,`refund_id`,`held_source_lot_id`,`issue_kind`,`source_txn_id`,`allocation_lot_id`,`debt_part_guard`,`substitute_guard`),
  KEY `idx_mall_release_case_pending` (`release_order_id`,`created_at`),
  KEY `idx_mall_release_case_allocation` (`source_txn_id`,`allocation_lot_id`),
  KEY `fk_mall_release_case_impact` (`refund_id`,`release_order_id`,`held_source_lot_id`),
  KEY `fk_mall_release_case_debt_part` (`refund_id`,`debt_part_id`),
  KEY `fk_mall_release_case_settlement` (`debt_part_id`,`source_txn_id`,`allocation_lot_id`),
  KEY `fk_mall_release_case_substitute` (`substitute_id`,`refund_id`,`release_order_id`,`held_source_lot_id`,`source_txn_id`,`allocation_lot_id`),
  CONSTRAINT `fk_mall_release_case_allocation` FOREIGN KEY (`source_txn_id`, `allocation_lot_id`) REFERENCES `points_allocations` (`txn_id`, `lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_case_debt_part` FOREIGN KEY (`refund_id`, `debt_part_id`) REFERENCES `points_mall_refund_debt_parts` (`refund_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_case_event` FOREIGN KEY (`release_order_id`) REFERENCES `points_mall_hold_release_events` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_case_impact` FOREIGN KEY (`refund_id`, `release_order_id`, `held_source_lot_id`) REFERENCES `points_mall_refund_hold_impacts` (`refund_id`, `hold_order_id`, `source_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_case_settlement` FOREIGN KEY (`debt_part_id`, `source_txn_id`, `allocation_lot_id`) REFERENCES `points_mall_debt_settlements` (`part_id`, `settlement_txn_id`, `settlement_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_release_case_substitute` FOREIGN KEY (`substitute_id`, `refund_id`, `release_order_id`, `held_source_lot_id`, `source_txn_id`, `allocation_lot_id`) REFERENCES `points_mall_refund_substitutes` (`id`, `refund_id`, `hold_order_id`, `source_lot_id`, `revoke_txn_id`, `substitute_lot_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_release_case_points` CHECK (((`unresolved_points` between 1 and 2147483647) and (((`issue_kind` = _utf8mb4'debt_settlement') and (`debt_part_id` is not null) and (`substitute_id` is null)) or ((`issue_kind` = _utf8mb4'substitute_recovery') and (`debt_part_id` is null) and (`substitute_id` is not null)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_case_no_update` BEFORE UPDATE ON `points_mall_release_reconciliation_cases` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reconciliation case is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_release_case_no_delete` BEFORE DELETE ON `points_mall_release_reconciliation_cases` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='release reconciliation case is immutable' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_mall_shipping_receipts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_shipping_receipts` (
  `order_id` int NOT NULL,
  `amount` int unsigned NOT NULL,
  `reference` varchar(100) NOT NULL,
  `confirmed_by` int NOT NULL,
  `bank_received_at` datetime(3) NOT NULL,
  `confirmed_at` datetime(3) NOT NULL,
  PRIMARY KEY (`order_id`),
  KEY `idx_points_mall_receipt_actor` (`confirmed_by`,`confirmed_at`,`order_id`),
  CONSTRAINT `fk_points_mall_receipt_actor` FOREIGN KEY (`confirmed_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_mall_receipt_order` FOREIGN KEY (`order_id`) REFERENCES `points_mall_fulfillment` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_mall_receipt` CHECK (((`amount` > 0) and (char_length(trim(`reference`)) > 0) and (`bank_received_at` <= `confirmed_at`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_mall_stock_holds`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_mall_stock_holds` (
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `order_item_id` int NOT NULL,
  `product_id` int NOT NULL,
  `quantity` int unsigned NOT NULL,
  `hold_movement_id` bigint unsigned NOT NULL,
  `release_movement_id` bigint unsigned DEFAULT NULL,
  `release_order_id` int DEFAULT NULL,
  `debit_txn_id` bigint unsigned DEFAULT NULL,
  `state` enum('active','consumed','released') NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `finalized_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`order_item_id`),
  UNIQUE KEY `uq_mall_stock_hold_movement` (`hold_movement_id`),
  UNIQUE KEY `uq_mall_stock_release_movement` (`release_movement_id`),
  KEY `idx_mall_stock_hold_order` (`order_id`,`user_id`,`state`,`order_item_id`),
  KEY `idx_mall_stock_hold_debit` (`debit_txn_id`),
  KEY `idx_mall_stock_hold_release_order` (`release_order_id`,`user_id`),
  KEY `idx_mall_stock_hold_product` (`product_id`,`state`,`order_id`),
  KEY `idx_mall_stock_hold_item_identity` (`order_item_id`,`order_id`,`product_id`),
  KEY `idx_mall_stock_hold_debit_identity` (`order_id`,`user_id`,`debit_txn_id`),
  CONSTRAINT `fk_mall_stock_hold_debit` FOREIGN KEY (`debit_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_hold_debit_identity` FOREIGN KEY (`order_id`, `user_id`, `debit_txn_id`) REFERENCES `points_mall_point_holds` (`order_id`, `user_id`, `debit_txn_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_hold_item` FOREIGN KEY (`order_item_id`) REFERENCES `order_items` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_hold_item_identity` FOREIGN KEY (`order_item_id`, `order_id`, `product_id`) REFERENCES `order_items` (`id`, `order_id`, `product_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_hold_movement` FOREIGN KEY (`hold_movement_id`) REFERENCES `sku_inventory_movements` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_hold_points` FOREIGN KEY (`order_id`, `user_id`) REFERENCES `points_mall_point_holds` (`order_id`, `user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_hold_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_hold_release_event` FOREIGN KEY (`release_order_id`, `user_id`) REFERENCES `points_mall_hold_release_events` (`order_id`, `user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mall_stock_release_movement` FOREIGN KEY (`release_movement_id`) REFERENCES `sku_inventory_movements` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_mall_stock_hold_quantity` CHECK ((`quantity` between 1 and 2147483647)),
  CONSTRAINT `chk_mall_stock_hold_state` CHECK ((((`state` = _utf8mb4'active') and (`finalized_at` is null) and (`release_movement_id` is null) and (`release_order_id` is null) and (`debit_txn_id` is null)) or ((`state` = _utf8mb4'consumed') and (`finalized_at` is not null) and (`finalized_at` >= `created_at`) and (`release_movement_id` is null) and (`release_order_id` is null) and (`debit_txn_id` is not null)) or ((`state` = _utf8mb4'released') and (`finalized_at` is not null) and (`finalized_at` >= `created_at`) and (`release_movement_id` is not null) and (`release_order_id` is not null) and (`release_order_id` = `order_id`) and (`debit_txn_id` is null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_stock_hold_transition` BEFORE UPDATE ON `points_mall_stock_holds` FOR EACH ROW BEGIN
 IF OLD.state<>'active' OR NEW.state NOT IN ('consumed','released') OR
    NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.user_id <=> OLD.user_id) OR
    NOT (NEW.order_item_id <=> OLD.order_item_id) OR NOT (NEW.product_id <=> OLD.product_id) OR
    NOT (NEW.quantity <=> OLD.quantity) OR NOT (NEW.hold_movement_id <=> OLD.hold_movement_id) OR
    NOT (NEW.created_at <=> OLD.created_at) OR
    OLD.finalized_at IS NOT NULL OR OLD.release_movement_id IS NOT NULL OR OLD.release_order_id IS NOT NULL OR OLD.debit_txn_id IS NOT NULL OR
    NEW.finalized_at IS NULL OR NEW.finalized_at<OLD.created_at OR
    (NEW.state='consumed' AND (NEW.release_movement_id IS NOT NULL OR NEW.release_order_id IS NOT NULL OR NEW.debit_txn_id IS NULL)) OR
    (NEW.state='released' AND (NEW.release_movement_id IS NULL OR NEW.release_order_id IS NULL OR NEW.debit_txn_id IS NOT NULL)) THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid mall stock hold transition';
 END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_mall_stock_hold_no_delete` BEFORE DELETE ON `points_mall_stock_holds` FOR EACH ROW BEGIN
 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='mall stock holds cannot be deleted';
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_redemption_items`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_redemption_items` (
  `product_id` int NOT NULL,
  `points_cost` int unsigned NOT NULL,
  `status` enum('draft','active','paused') NOT NULL DEFAULT 'draft',
  `per_order_limit` smallint unsigned NOT NULL DEFAULT '1',
  `shipping_mode` enum('free','fixed','threshold_free','restricted') NOT NULL DEFAULT 'restricted',
  `shipping_fee` int unsigned DEFAULT NULL,
  `free_shipping_min_points` int unsigned DEFAULT NULL,
  `starts_at` datetime(3) DEFAULT NULL,
  `ends_at` datetime(3) DEFAULT NULL,
  `updated_by` int NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  `offer_version` bigint unsigned NOT NULL DEFAULT '0',
  `member_limit_unit` varchar(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `per_member_limit` int unsigned DEFAULT NULL,
  `member_limit_scope` varchar(24) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  PRIMARY KEY (`product_id`),
  KEY `fk_points_item_actor` (`updated_by`),
  CONSTRAINT `fk_points_item_actor` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_item_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_item_dates` CHECK (((`ends_at` is null) or (`starts_at` is null) or (`ends_at` > `starts_at`))),
  CONSTRAINT `chk_points_item_free_min` CHECK (((`shipping_mode` = _utf8mb4'threshold_free') = (`free_shipping_min_points` is not null))),
  CONSTRAINT `chk_points_item_shipping_fee` CHECK (((`shipping_mode` in (_utf8mb4'fixed',_utf8mb4'threshold_free')) = (`shipping_fee` is not null))),
  CONSTRAINT `chk_points_item_values` CHECK (((`points_cost` > 0) and (`per_order_limit` > 0))),
  CONSTRAINT `chk_sku_offer_member_limit` CHECK ((((`member_limit_unit` is null) and (`per_member_limit` is null) and (`member_limit_scope` is null)) or ((`member_limit_unit` is not null) and (`member_limit_scope` is not null) and (`member_limit_scope` = _utf8mb4'sku_lifetime') and (((`member_limit_unit` = _utf8mb4'unlimited') and (`per_member_limit` is null)) or ((`member_limit_unit` in (_utf8mb4'requests',_utf8mb4'units')) and (`per_member_limit` is not null) and (`per_member_limit` > 0))))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_redemption_orders`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_redemption_orders` (
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `product_id` int DEFAULT NULL,
  `product_name_snapshot` varchar(255) DEFAULT NULL,
  `quantity` int DEFAULT NULL,
  `points_each` int unsigned DEFAULT NULL,
  `points_spent` int unsigned NOT NULL,
  `shipping_mode` enum('free','fixed','threshold_free') NOT NULL,
  `shipping_fee` int unsigned NOT NULL,
  `shipping_payment_status` enum('not_required','unpaid','paid') NOT NULL,
  `debit_txn_id` bigint unsigned DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `order_item_id` int DEFAULT NULL,
  `payment_due_at` datetime(3) DEFAULT NULL,
  `payment_state` enum('legacy','awaiting_payment','awaiting_review','paid','cancelled','expired','no_payment_required','reserving_no_payment') NOT NULL DEFAULT 'legacy',
  `active_payment_id` int DEFAULT NULL,
  `active_payment_kind` enum('order_payment','points_mall_shipping') DEFAULT NULL,
  PRIMARY KEY (`order_id`),
  UNIQUE KEY `uq_points_redemption_order_owner` (`order_id`,`user_id`),
  UNIQUE KEY `uq_points_redemption_owner_points` (`order_id`,`user_id`,`points_spent`),
  UNIQUE KEY `uq_points_redemption_debit` (`debit_txn_id`),
  UNIQUE KEY `uq_sku_redemption_order_item` (`order_item_id`),
  UNIQUE KEY `uq_points_redemption_owner_debit` (`order_id`,`user_id`,`debit_txn_id`),
  KEY `idx_points_redemption_user` (`user_id`,`order_id`),
  KEY `idx_sku_redemption_member_limit` (`user_id`,`product_id`,`quantity`),
  KEY `fk_points_redemption_product` (`product_id`),
  KEY `fk_sku_redemption_item_identity` (`order_item_id`,`order_id`,`product_id`),
  KEY `idx_points_redemption_payment_due` (`payment_state`,`payment_due_at`,`order_id`),
  KEY `idx_points_redemption_active_payment` (`payment_state`,`active_payment_id`,`order_id`),
  KEY `idx_points_redemption_active_payment_fk` (`active_payment_id`,`order_id`,`active_payment_kind`),
  CONSTRAINT `fk_points_redemption_active_payment` FOREIGN KEY (`active_payment_id`, `order_id`, `active_payment_kind`) REFERENCES `payments` (`id`, `order_id`, `payment_kind`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_redemption_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_redemption_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_redemption_txn` FOREIGN KEY (`debit_txn_id`) REFERENCES `points_transactions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_redemption_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_redemption_item_identity` FOREIGN KEY (`order_item_id`, `order_id`, `product_id`) REFERENCES `order_items` (`id`, `order_id`, `product_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_redemption_payment_state` CHECK ((((`payment_state` = _utf8mb4'legacy') and (`payment_due_at` is null) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is not null)) or ((`payment_state` = _utf8mb4'awaiting_payment') and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is null) and (`shipping_payment_status` = _utf8mb4'unpaid')) or ((`payment_state` = _utf8mb4'awaiting_review') and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is not null) and (`active_payment_kind` = _utf8mb4'points_mall_shipping') and (`debit_txn_id` is null) and (`shipping_payment_status` = _utf8mb4'unpaid')) or ((`payment_state` = _utf8mb4'reserving_no_payment') and (`shipping_fee` = 0) and (`shipping_payment_status` = _utf8mb4'not_required') and (`shipping_mode` in (_utf8mb4'free',_utf8mb4'threshold_free')) and (`payment_due_at` is null) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is null)) or ((`payment_state` = _utf8mb4'no_payment_required') and (`shipping_fee` = 0) and (`shipping_payment_status` = _utf8mb4'not_required') and (`shipping_mode` in (_utf8mb4'free',_utf8mb4'threshold_free')) and (`payment_due_at` is null) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is not null)) or ((`payment_state` = _utf8mb4'paid') and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is not null) and (`active_payment_kind` = _utf8mb4'points_mall_shipping') and (`debit_txn_id` is not null) and (`shipping_payment_status` = _utf8mb4'paid')) or ((`payment_state` in (_utf8mb4'cancelled',_utf8mb4'expired')) and (`shipping_fee` > 0) and (`payment_due_at` is not null) and (`payment_due_at` = (`created_at` + interval 24 hour)) and (`active_payment_id` is null) and (`active_payment_kind` is null) and (`debit_txn_id` is null) and (`shipping_payment_status` = _utf8mb4'unpaid')))),
  CONSTRAINT `chk_points_redemption_shipping` CHECK (((`shipping_fee` = 0) = (`shipping_payment_status` = _utf8mb4'not_required'))),
  CONSTRAINT `chk_points_redemption_values_v2` CHECK ((((`payment_state` = _utf8mb4'legacy') and (`product_id` is not null) and (`quantity` is not null) and (`quantity` > 0) and (`points_each` is not null) and (`points_spent` = (`points_each` * `quantity`))) or ((`payment_state` <> _utf8mb4'legacy') and (`product_id` is null) and (`quantity` is null) and (`points_each` is null) and (`order_item_id` is null) and (`points_spent` > 0))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_redemption_bind_debit` BEFORE UPDATE ON `points_redemption_orders` FOR EACH ROW BEGIN
 IF (OLD.payment_state='legacy' AND NEW.payment_state<>'legacy') OR
    (OLD.payment_state<>'legacy' AND NEW.payment_state='legacy') OR
    (OLD.payment_state<>'legacy' AND
      (NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.user_id <=> OLD.user_id) OR
       NOT (NEW.shipping_fee <=> OLD.shipping_fee) OR NOT (NEW.points_spent <=> OLD.points_spent) OR
       NOT (NEW.created_at <=> OLD.created_at) OR NOT (NEW.payment_due_at <=> OLD.payment_due_at))) OR
    (OLD.payment_state<>'legacy' AND OLD.debit_txn_id IS NOT NULL AND NOT (NEW.debit_txn_id <=> OLD.debit_txn_id)) OR
    (OLD.payment_state<>'legacy' AND OLD.debit_txn_id IS NULL AND NEW.debit_txn_id IS NOT NULL AND
      NOT EXISTS (SELECT 1 FROM points_mall_point_holds h WHERE h.order_id=NEW.order_id AND
        h.user_id=NEW.user_id AND h.state='consumed' AND h.debit_txn_id=NEW.debit_txn_id)) OR
    (OLD.payment_state='reserving_no_payment' AND NEW.payment_state NOT IN ('reserving_no_payment','no_payment_required')) OR
    (NEW.payment_state='reserving_no_payment' AND OLD.payment_state<>'reserving_no_payment') THEN
   SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid mall redemption sidecar transition';
 END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `points_rules`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_rules` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `status` enum('draft','active','retired') NOT NULL DEFAULT 'draft',
  `earn_points` int unsigned NOT NULL,
  `per_amount` int unsigned NOT NULL,
  `min_order_amount` int unsigned NOT NULL DEFAULT '0',
  `grant_event` enum('payment_confirmed','order_completed') NOT NULL,
  `maturity_days` smallint unsigned NOT NULL DEFAULT '0',
  `created_by` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `activated_at` datetime(3) DEFAULT NULL,
  `retired_at` datetime(3) DEFAULT NULL,
  `active_slot` tinyint GENERATED ALWAYS AS (if((`status` = _utf8mb4'active'),1,NULL)) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_points_rule_active` (`active_slot`),
  KEY `fk_points_rule_actor` (`created_by`),
  CONSTRAINT `fk_points_rule_actor` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_rule_values` CHECK (((`earn_points` > 0) and (`per_amount` > 0)))
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `points_transactions`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `points_transactions` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `type` enum('earn','activate','redeem','expire','revoke','adjust','reversal') NOT NULL,
  `pending_delta` int NOT NULL DEFAULT '0',
  `available_delta` int NOT NULL DEFAULT '0',
  `debt_delta` int NOT NULL DEFAULT '0',
  `lot_id` bigint unsigned DEFAULT NULL,
  `order_id` int DEFAULT NULL,
  `idem_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `request_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `reason` varchar(200) DEFAULT NULL,
  `actor_user_id` int DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_points_txn_idem` (`idem_key`),
  UNIQUE KEY `uq_points_txn_source_identity` (`id`,`user_id`,`type`),
  KEY `idx_points_txn_user` (`user_id`,`id`),
  KEY `idx_points_txn_order` (`order_id`),
  KEY `fk_points_txn_lot` (`lot_id`),
  KEY `fk_points_txn_actor` (`actor_user_id`),
  CONSTRAINT `fk_points_txn_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_txn_lot` FOREIGN KEY (`lot_id`) REFERENCES `points_lots` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_txn_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_points_txn_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_points_txn_activate` CHECK (((`type` <> _utf8mb4'activate') or ((`pending_delta` < 0) and (`available_delta` = -(`pending_delta`))))),
  CONSTRAINT `chk_points_txn_earn` CHECK (((`type` <> _utf8mb4'earn') or ((`pending_delta` > 0) and (`available_delta` = 0)))),
  CONSTRAINT `chk_points_txn_expire` CHECK (((`type` <> _utf8mb4'expire') or ((`available_delta` < 0) and (`pending_delta` = 0) and (`debt_delta` = 0)))),
  CONSTRAINT `chk_points_txn_redeem` CHECK (((`type` <> _utf8mb4'redeem') or ((`available_delta` < 0) and (`pending_delta` = 0) and (`debt_delta` = 0))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = big5 */ ;
/*!50003 SET character_set_results = big5 */ ;
/*!50003 SET collation_connection  = big5_chinese_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_txn_no_update` BEFORE UPDATE ON `points_transactions` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points ledger is append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = big5 */ ;
/*!50003 SET character_set_results = big5 */ ;
/*!50003 SET collation_connection  = big5_chinese_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=`cosmetic_v2_definer`@`localhost`*/ /*!50003 TRIGGER `trg_points_txn_no_delete` BEFORE DELETE ON `points_transactions` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='points ledger is append-only' */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;

--
-- Table structure for table `product_categories`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_categories` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `division_id` bigint unsigned DEFAULT NULL,
  `group_id` bigint unsigned DEFAULT NULL,
  `name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
  `slug` varchar(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `show_in_nav` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_categories_name` (`name`),
  UNIQUE KEY `uq_product_categories_slug` (`slug`),
  UNIQUE KEY `uq_sku_category_division_id` (`division_id`,`id`),
  KEY `idx_product_categories_group` (`group_id`,`sort_order`,`id`),
  KEY `idx_product_categories_division` (`division_id`),
  KEY `fk_sku_category_group_division` (`division_id`,`group_id`),
  CONSTRAINT `fk_product_categories_group` FOREIGN KEY (`group_id`) REFERENCES `product_category_groups` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_category_division` FOREIGN KEY (`division_id`) REFERENCES `business_divisions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_category_group_division` FOREIGN KEY (`division_id`, `group_id`) REFERENCES `product_category_groups` (`division_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_product_categories_values` CHECK (((`sort_order` >= 0) and (`is_active` in (0,1)) and (`show_in_nav` in (0,1)))),
  CONSTRAINT `chk_product_categories_version` CHECK ((`version` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `product_category_groups`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_category_groups` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `division_id` bigint unsigned DEFAULT NULL,
  `name` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
  `slug` varchar(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `show_in_nav` tinyint(1) NOT NULL DEFAULT '1',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_category_groups_name` (`name`),
  UNIQUE KEY `uq_category_groups_slug` (`slug`),
  UNIQUE KEY `uq_sku_group_division_id` (`division_id`,`id`),
  KEY `idx_category_groups_display` (`is_active`,`sort_order`,`id`),
  CONSTRAINT `fk_sku_group_division` FOREIGN KEY (`division_id`) REFERENCES `business_divisions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_category_groups_active` CHECK ((`is_active` in (0,1))),
  CONSTRAINT `chk_category_groups_nav` CHECK ((`show_in_nav` in (0,1))),
  CONSTRAINT `chk_category_groups_sort` CHECK ((`sort_order` >= 0)),
  CONSTRAINT `chk_category_groups_version` CHECK ((`version` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `product_content_templates`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_content_templates` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(80) NOT NULL,
  `layout` json NOT NULL,
  `created_by` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_content_template_name` (`name`),
  KEY `fk_product_content_template_actor` (`created_by`),
  CONSTRAINT `fk_product_content_template_actor` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `product_detail_images`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_detail_images` (
  `id` int NOT NULL AUTO_INCREMENT,
  `product_id` int NOT NULL,
  `image` varchar(255) NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_product_detail_images_order` (`product_id`,`sort_order`,`id`),
  CONSTRAINT `fk_product_detail_images_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `product_families`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_families` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `division_id` bigint unsigned DEFAULT NULL,
  `category_id` bigint unsigned DEFAULT NULL,
  `name` varchar(100) NOT NULL,
  `description` text NOT NULL,
  `slug` varchar(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `main_asset_id` bigint unsigned DEFAULT NULL,
  `content_layout` json DEFAULT NULL,
  `product_kind` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'manual_review',
  `fulfillment_profile` json DEFAULT NULL,
  `status` enum('draft','active','inactive') NOT NULL DEFAULT 'draft',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_by` int NOT NULL,
  `updated_by` int NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sku_family_slug` (`slug`),
  KEY `idx_sku_family_catalog` (`division_id`,`status`,`category_id`,`id`),
  KEY `idx_sku_family_category_division` (`division_id`,`category_id`),
  KEY `fk_sku_family_category` (`category_id`),
  KEY `fk_sku_family_main_asset` (`main_asset_id`),
  KEY `fk_sku_family_creator` (`created_by`),
  KEY `fk_sku_family_actor` (`updated_by`),
  CONSTRAINT `fk_sku_family_actor` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_family_category` FOREIGN KEY (`category_id`) REFERENCES `product_categories` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_family_category_division` FOREIGN KEY (`division_id`, `category_id`) REFERENCES `product_categories` (`division_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_family_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_family_division` FOREIGN KEY (`division_id`) REFERENCES `business_divisions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_family_main_asset` FOREIGN KEY (`main_asset_id`) REFERENCES `product_media_assets` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_sku_family_active` CHECK (((`status` <> _utf8mb4'active') or ((`division_id` is not null) and (`category_id` is not null) and (`main_asset_id` is not null)))),
  CONSTRAINT `chk_sku_family_kind` CHECK ((`product_kind` in (_utf8mb4'fixed_physical',_utf8mb4'service',_utf8mb4'manual_review'))),
  CONSTRAINT `chk_sku_family_profile` CHECK (((`fulfillment_profile` is null) or (json_type(`fulfillment_profile`) = _utf8mb4'OBJECT'))),
  CONSTRAINT `chk_sku_family_version` CHECK ((`version` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `product_family_media`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_family_media` (
  `family_id` bigint unsigned NOT NULL,
  `asset_id` bigint unsigned NOT NULL,
  `kind` varchar(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'detail',
  `sort_order` int NOT NULL,
  PRIMARY KEY (`family_id`,`asset_id`),
  UNIQUE KEY `uq_sku_family_media_order` (`family_id`,`kind`,`sort_order`),
  KEY `fk_sku_media_asset` (`asset_id`),
  CONSTRAINT `fk_sku_media_asset` FOREIGN KEY (`asset_id`) REFERENCES `product_media_assets` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_media_family` FOREIGN KEY (`family_id`) REFERENCES `product_families` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_sku_media_order` CHECK (((`sort_order` >= 0) and (`kind` = _utf8mb4'detail')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `product_media_assets`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_media_assets` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `stored_path` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `mime` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `byte_size` int unsigned NOT NULL,
  `sha256` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `status` enum('staged','attached','retired') NOT NULL DEFAULT 'staged',
  `created_by` int NOT NULL,
  `upload_request_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `attached_at` datetime(3) DEFAULT NULL,
  `retire_after` datetime(3) DEFAULT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sku_asset_path` (`stored_path`),
  UNIQUE KEY `uq_sku_asset_request` (`created_by`,`upload_request_key`),
  KEY `idx_sku_asset_retire` (`status`,`retire_after`,`id`),
  CONSTRAINT `fk_sku_asset_actor` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_sku_asset_mime` CHECK ((`mime` in (_utf8mb4'image/png',_utf8mb4'image/jpeg',_utf8mb4'image/webp'))),
  CONSTRAINT `chk_sku_asset_values` CHECK (((`byte_size` > 0) and (`byte_size` <= 5242880) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `product_skin_types`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_skin_types` (
  `product_id` int NOT NULL,
  `skin_type_id` int NOT NULL,
  PRIMARY KEY (`product_id`,`skin_type_id`),
  KEY `fk_product_skin_type` (`skin_type_id`),
  CONSTRAINT `fk_product_skin_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_product_skin_type` FOREIGN KEY (`skin_type_id`) REFERENCES `skin_types` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `products`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `products` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `price` decimal(12,2) NOT NULL,
  `member_price` decimal(12,2) DEFAULT NULL,
  `stock` int NOT NULL DEFAULT '0',
  `image` varchar(255) NOT NULL DEFAULT '',
  `category` varchar(100) NOT NULL,
  `category_id` bigint unsigned DEFAULT NULL,
  `isHot` tinyint(1) NOT NULL DEFAULT '0',
  `specification` text,
  `storage` text,
  `usage` text,
  `notice` text,
  `status` varchar(20) NOT NULL DEFAULT 'active',
  `catalog_visibility` enum('public','points_only') NOT NULL DEFAULT 'public',
  `fulfillment_type` enum('physical','manual_review') NOT NULL DEFAULT 'physical',
  `content_layout` json DEFAULT NULL,
  `product_code` varchar(64) CHARACTER SET ascii COLLATE ascii_general_ci DEFAULT NULL,
  `variant_group` varchar(64) CHARACTER SET ascii COLLATE ascii_general_ci DEFAULT NULL,
  `variant_label` varchar(80) DEFAULT NULL,
  `family_id` bigint unsigned DEFAULT NULL,
  `options_json` json DEFAULT NULL,
  `spec_key` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `variant_asset_id` bigint unsigned DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `sku_version` bigint unsigned NOT NULL DEFAULT '0',
  `stock_version` bigint unsigned NOT NULL DEFAULT '0',
  `sku_updated_at` datetime(3) DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_products_product_code` (`product_code`),
  UNIQUE KEY `uq_products_variant` (`variant_group`,`category_id`,`variant_label`),
  UNIQUE KEY `uq_sku_family_spec` (`family_id`,`spec_key`),
  KEY `idx_products_category` (`category_id`),
  KEY `idx_sku_family_options` (`family_id`,`status`,`sort_order`,`id`),
  KEY `fk_sku_product_asset` (`variant_asset_id`),
  CONSTRAINT `fk_products_category` FOREIGN KEY (`category_id`) REFERENCES `product_categories` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_product_asset` FOREIGN KEY (`variant_asset_id`) REFERENCES `product_media_assets` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_product_family` FOREIGN KEY (`family_id`) REFERENCES `product_families` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_product_manual_channel` CHECK (((`fulfillment_type` = _utf8mb4'physical') or (`catalog_visibility` = _utf8mb4'points_only'))),
  CONSTRAINT `chk_products_member_price` CHECK (((`member_price` is null) or ((`member_price` >= 0) and (`member_price` <= `price`)))),
  CONSTRAINT `chk_products_variant_pair` CHECK ((((`variant_group` is null) and (`variant_label` is null)) or ((`variant_group` is not null) and (`variant_label` is not null) and (char_length(`variant_group`) > 0) and (char_length(trim(`variant_label`)) > 0)))),
  CONSTRAINT `chk_sku_inventory_values` CHECK (((`stock` >= 0) and (`price` >= 0))),
  CONSTRAINT `chk_sku_product_mapped` CHECK (((`family_id` is null) or ((`product_code` is not null) and (`variant_label` is not null) and (`options_json` is not null) and (`spec_key` is not null) and (`sku_version` > 0) and (`sku_updated_at` is not null) and (`stock` is not null) and (`stock` >= 0) and (`price` is not null) and (`price` >= 0)))),
  CONSTRAINT `chk_sku_product_options` CHECK (((`options_json` is null) or (json_type(`options_json`) = _utf8mb4'OBJECT'))),
  CONSTRAINT `chk_sku_product_sort` CHECK ((`sort_order` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `service_appointments`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `service_appointments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `status` enum('scheduled','cancelled','completed') NOT NULL DEFAULT 'scheduled',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `created_by` int NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  `slot_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_service_appointment_order` (`order_id`),
  KEY `idx_service_appointment_due` (`status`,`starts_at`,`id`),
  KEY `fk_service_appointment_member` (`user_id`),
  KEY `fk_service_appointment_actor` (`created_by`),
  KEY `idx_service_appointment_slot` (`slot_id`,`status`),
  CONSTRAINT `fk_service_appointment_actor` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_appointment_member` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_appointment_order` FOREIGN KEY (`order_id`) REFERENCES `service_entitlements` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_appointment_slot` FOREIGN KEY (`slot_id`) REFERENCES `service_schedule_slots` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_appointment_time` CHECK (((`ends_at` > `starts_at`) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `service_booking_requests`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `service_booking_requests` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `user_id` int NOT NULL,
  `slot_id` bigint unsigned NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `expected_appointment_version` bigint unsigned DEFAULT NULL,
  `status` enum('pending','approved','rejected','cancelled','expired') NOT NULL DEFAULT 'pending',
  `expires_at` datetime(3) NOT NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  `version` bigint unsigned NOT NULL DEFAULT '1',
  `decision_reason` varchar(300) DEFAULT NULL,
  `appointment_id` bigint unsigned DEFAULT NULL,
  `active_order_id` int GENERATED ALWAYS AS ((case when (`status` = _utf8mb4'pending') then `order_id` else NULL end)) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_booking_pending_order` (`active_order_id`),
  KEY `idx_booking_slot_hold` (`slot_id`,`status`,`expires_at`),
  KEY `idx_booking_member` (`user_id`,`id`),
  KEY `fk_booking_request_order` (`order_id`),
  KEY `fk_booking_request_appointment` (`appointment_id`),
  CONSTRAINT `fk_booking_request_appointment` FOREIGN KEY (`appointment_id`) REFERENCES `service_appointments` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_booking_request_order` FOREIGN KEY (`order_id`) REFERENCES `service_entitlements` (`order_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_booking_request_slot` FOREIGN KEY (`slot_id`) REFERENCES `service_schedule_slots` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_booking_request_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_booking_request_approved` CHECK ((((`status` = _utf8mb4'approved') and (`appointment_id` is not null)) or ((`status` <> _utf8mb4'approved') and (`appointment_id` is null)))),
  CONSTRAINT `chk_booking_request_time` CHECK (((`ends_at` > `starts_at`) and (`expires_at` > `created_at`) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `service_entitlements`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `service_entitlements` (
  `order_id` int NOT NULL,
  `order_item_id` int NOT NULL,
  `product_id` int NOT NULL,
  `user_id` int NOT NULL,
  `status` enum('unpaid','available','booked','completed','refunded','cancelled') NOT NULL DEFAULT 'unpaid',
  PRIMARY KEY (`order_id`),
  UNIQUE KEY `uq_service_entitlement_item` (`order_item_id`),
  KEY `fk_service_entitlement_identity` (`order_item_id`,`order_id`,`product_id`),
  KEY `fk_service_entitlement_member` (`user_id`),
  CONSTRAINT `fk_service_entitlement_identity` FOREIGN KEY (`order_item_id`, `order_id`, `product_id`) REFERENCES `order_items` (`id`, `order_id`, `product_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_entitlement_member` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_entitlement_order` FOREIGN KEY (`order_id`) REFERENCES `commerce_order_terms` (`order_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `service_resource_qualifications`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `service_resource_qualifications` (
  `resource_id` bigint unsigned NOT NULL,
  `product_id` int NOT NULL,
  `is_active` tinyint NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`resource_id`,`product_id`),
  KEY `fk_service_qualification_product` (`product_id`),
  CONSTRAINT `fk_service_qualification_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_service_qualification_resource` FOREIGN KEY (`resource_id`) REFERENCES `service_schedule_resources` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_qualification_values` CHECK (((`is_active` in (0,1)) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `service_schedule_resources`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `service_schedule_resources` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_service_resource_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `service_schedule_rules`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `service_schedule_rules` (
  `product_id` int NOT NULL,
  `duration_minutes` int NOT NULL,
  `buffer_before_minutes` int NOT NULL DEFAULT '0',
  `buffer_after_minutes` int NOT NULL DEFAULT '0',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`product_id`),
  CONSTRAINT `fk_service_rule_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_rule_minutes` CHECK (((`duration_minutes` between 5 and 480) and (`buffer_before_minutes` between 0 and 120) and (`buffer_after_minutes` between 0 and 120) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `service_schedule_slots`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `service_schedule_slots` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `resource_id` bigint unsigned NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `capacity` int NOT NULL,
  `status` enum('open','closed') NOT NULL DEFAULT 'open',
  `version` bigint unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  KEY `idx_service_slot_resource` (`resource_id`,`starts_at`,`ends_at`),
  CONSTRAINT `fk_service_slot_resource` FOREIGN KEY (`resource_id`) REFERENCES `service_schedule_resources` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_service_slot_values` CHECK (((`ends_at` > `starts_at`) and (`capacity` between 1 and 20) and (`version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `shipments`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `shipments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` int NOT NULL,
  `carrier_name` varchar(200) DEFAULT NULL,
  `carrier_code` varchar(200) DEFAULT NULL,
  `tracking_number` varchar(200) DEFAULT NULL,
  `tracking_url` varchar(2048) DEFAULT NULL,
  `source` varchar(32) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `status_updated_at` datetime(3) DEFAULT NULL,
  `logistics_status` varchar(30) NOT NULL DEFAULT '待交寄',
  `shipped_at` datetime(3) DEFAULT NULL,
  `delivered_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `shipped_at_basis` enum('UTC') DEFAULT NULL,
  `delivered_at_basis` enum('UTC') DEFAULT NULL,
  `status_updated_at_basis` enum('UTC') DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_shipments_order` (`order_id`,`id`),
  KEY `idx_shipments_tracking` (`tracking_number`),
  CONSTRAINT `fk_shipments_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_shipment_delivered_basis` CHECK (((`delivered_at_basis` is null) or ((`delivered_at_basis` = _big5'UTC') and (`delivered_at` is not null)))),
  CONSTRAINT `chk_shipment_shipped_basis` CHECK (((`shipped_at_basis` is null) or ((`shipped_at_basis` = _big5'UTC') and (`shipped_at` is not null)))),
  CONSTRAINT `chk_shipment_status_basis` CHECK (((`status_updated_at_basis` is null) or ((`status_updated_at_basis` = _big5'UTC') and (`status_updated_at` is not null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `skin_analysis_records`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `skin_analysis_records` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `age` varchar(20) NOT NULL,
  `feel` varchar(100) NOT NULL,
  `problem` json NOT NULL,
  `routine` json NOT NULL,
  `skin_type` varchar(100) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_skin_analysis_user` (`user_id`,`created_at`),
  CONSTRAINT `fk_skin_analysis_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `skin_types`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `skin_types` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_skin_types_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `sku_inventory_movements`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `sku_inventory_movements` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `product_id` int NOT NULL,
  `movement_type` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `delta` int NOT NULL,
  `stock_before` int NOT NULL,
  `stock_after` int NOT NULL,
  `stock_version_after` bigint unsigned NOT NULL,
  `order_item_id` int DEFAULT NULL,
  `event_key` varchar(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `request_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `actor_user_id` int DEFAULT NULL,
  `reason` varchar(200) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sku_inventory_event` (`event_key`),
  UNIQUE KEY `uq_sku_inventory_version` (`product_id`,`stock_version_after`),
  KEY `idx_sku_inventory_order_item` (`order_item_id`),
  KEY `fk_sku_inventory_actor` (`actor_user_id`),
  CONSTRAINT `fk_sku_inventory_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_inventory_item` FOREIGN KEY (`order_item_id`) REFERENCES `order_items` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_sku_inventory_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_sku_inventory_kind` CHECK ((`movement_type` in (_utf8mb4'opening',_utf8mb4'sale',_utf8mb4'adjustment',_utf8mb4'legacy_cancel',_utf8mb4'approved_return',_utf8mb4'mall_hold',_utf8mb4'mall_hold_release'))),
  CONSTRAINT `chk_sku_inventory_movement_values` CHECK (((`stock_before` >= 0) and (`stock_after` >= 0) and (`stock_after` = (`stock_before` + `delta`)) and (`stock_version_after` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `users`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `email` varchar(254) NOT NULL,
  `email_canonical` varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin GENERATED ALWAYS AS (lower(trim(`email`))) STORED,
  `password` varchar(255) NOT NULL,
  `phone` varchar(30) DEFAULT NULL,
  `birthday` date DEFAULT NULL,
  `role` varchar(20) NOT NULL DEFAULT 'user',
  `status` varchar(20) NOT NULL DEFAULT 'active',
  `is_deleted` tinyint(1) NOT NULL DEFAULT '0',
  `reset_token` varchar(255) DEFAULT NULL,
  `reset_token_expiry` datetime DEFAULT NULL,
  `email_verified_at` datetime(3) DEFAULT NULL,
  `auth_version` int unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  UNIQUE KEY `uq_users_email_canonical` (`email_canonical`),
  KEY `idx_users_reset_token` (`reset_token`),
  CONSTRAINT `chk_users_email_nonblank` CHECK ((char_length(trim(`email`)) > 0))
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

-- Dump completed on 2026-11-19  0:19:07
