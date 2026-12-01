-- REVIEW ONLY: not executed. Only for a NEW, separately approved database:
-- cosmetic_test_member_20261022_64c9ab31 at 127.0.0.1:33307.
-- Never source this file into an existing database. No customer/P3 data copied.
-- Minimal variant of fixture.sql's six commerce prerequisite tables:
-- users.email is 254/utf8mb4/NOT NULL; reset columns match forgotPass.js.
-- Database charset must be utf8mb4; use utf8mb4_general_ci for legacy columns.
-- Then apply 001_shipments, 003_payment_method, 004_line_outbox,
-- 005_line_claim_send_finalize, 006_line_friendship, 007, 008 in that order.
-- 002_product_categories is outside this member-only baseline; order_requests
-- is already created by 001. Category API testing needs a separately reviewed 002.
-- Stop on the first failure. No IF NOT EXISTS, inserts, cleanup or retry here.
CREATE TABLE users (id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(100),email VARCHAR(254) CHARACTER SET utf8mb4 NOT NULL,password VARCHAR(255),phone VARCHAR(30),birthday DATE NULL,role VARCHAR(20) DEFAULT 'member',status VARCHAR(20) DEFAULT 'active',is_deleted TINYINT DEFAULT 0,reset_token VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,reset_token_expiry DATETIME(3) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE products (id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(100),price DECIMAL(12,2),stock INT,status VARCHAR(20) DEFAULT 'active',image VARCHAR(200),category VARCHAR(100),isHot TINYINT DEFAULT 0,specification TEXT,storage TEXT,`usage` TEXT,notice TEXT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE cart_item (id INT PRIMARY KEY AUTO_INCREMENT,user_id INT,product_id INT,quantity INT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE orders (id INT PRIMARY KEY AUTO_INCREMENT,user_id INT NULL,receiver_name VARCHAR(200),receiver_phone VARCHAR(200),receiver_email VARCHAR(254),receiver_address TEXT,total_amount DECIMAL(12,2),order_status VARCHAR(30),payment_status VARCHAR(30),created_at DATETIME DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE order_items (id INT PRIMARY KEY AUTO_INCREMENT,order_id INT,product_id INT,quantity INT,price DECIMAL(12,2)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE payments (id INT PRIMARY KEY AUTO_INCREMENT,order_id INT,payer_name VARCHAR(200),account_last5 VARCHAR(5),amount DECIMAL(12,2),status VARCHAR(30),submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
