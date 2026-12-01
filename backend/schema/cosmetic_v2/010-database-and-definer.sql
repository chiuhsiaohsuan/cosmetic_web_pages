-- cosmetic_v2-baseline-4 :: create the new schema and the locked trigger DEFINER account
-- Run once, as a local DBA account allowed to create users (never through the application).
-- Fails (and must STOP) if the schema or account already exists: no IF NOT EXISTS, no DROP.
-- The locked DEFINER gets a MySQL-generated random password so validate_password accepts it; ACCOUNT LOCK means it never logs in.
CREATE DATABASE `cosmetic_v2` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'cosmetic_v2_definer'@'localhost' IDENTIFIED BY RANDOM PASSWORD ACCOUNT LOCK;
