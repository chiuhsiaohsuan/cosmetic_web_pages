-- Only for a NEW disposable local test database, never an existing store database.
CREATE TABLE users (id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(100),email VARCHAR(200),password VARCHAR(255),phone VARCHAR(30),birthday DATE NULL,role VARCHAR(20),status VARCHAR(20),is_deleted TINYINT DEFAULT 0) ENGINE=InnoDB;
CREATE TABLE products (id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(100),price DECIMAL(12,2),stock INT,status VARCHAR(20) DEFAULT 'active',image VARCHAR(200),category VARCHAR(100),isHot TINYINT DEFAULT 0,specification TEXT,storage TEXT,`usage` TEXT,notice TEXT) ENGINE=InnoDB;
CREATE TABLE cart_item (id INT PRIMARY KEY AUTO_INCREMENT,user_id INT,product_id INT,quantity INT) ENGINE=InnoDB;
CREATE TABLE orders (id INT PRIMARY KEY AUTO_INCREMENT,user_id INT NULL,receiver_name VARCHAR(200),receiver_phone VARCHAR(200),receiver_email VARCHAR(200),receiver_address TEXT,total_amount DECIMAL(12,2),order_status VARCHAR(30),payment_status VARCHAR(30),created_at DATETIME DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB;
CREATE TABLE order_items (id INT PRIMARY KEY AUTO_INCREMENT,order_id INT,product_id INT,quantity INT,price DECIMAL(12,2)) ENGINE=InnoDB;
CREATE TABLE payments (id INT PRIMARY KEY AUTO_INCREMENT,order_id INT,payer_name VARCHAR(200),account_last5 VARCHAR(5),amount DECIMAL(12,2),status VARCHAR(30),submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB;
CREATE TABLE product_detail_images (id INT PRIMARY KEY AUTO_INCREMENT,product_id INT,image VARCHAR(200),sort_order INT) ENGINE=InnoDB;
CREATE TABLE news (id INT PRIMARY KEY AUTO_INCREMENT,date DATE,title VARCHAR(200)) ENGINE=InnoDB;
CREATE TABLE articles (id INT PRIMARY KEY AUTO_INCREMENT,date DATE,title VARCHAR(200),description TEXT,context TEXT,category VARCHAR(100),image VARCHAR(200)) ENGINE=InnoDB;
CREATE TABLE skin_types (id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(100)) ENGINE=InnoDB;
CREATE TABLE product_skin_types (product_id INT NOT NULL,skin_type_id INT NOT NULL,PRIMARY KEY(product_id,skin_type_id),FOREIGN KEY(product_id) REFERENCES products(id),FOREIGN KEY(skin_type_id) REFERENCES skin_types(id)) ENGINE=InnoDB;
