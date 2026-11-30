-- REVIEW TEMPLATE ONLY. NOT EXECUTABLE OR APPROVED. Never use --force or remove this guard in-place.
-- Resolve {{USER_ID_TYPE}} only against reviewed target metadata in a separate artifact.
-- No source fetch, data import, grants, backfill, feature enablement or runner authorization.
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall calendar REVIEW ONLY - no execution approval';

-- A row is created on first import. It serializes even the first selection for each year.
CREATE TABLE points_mall_calendar_years (
 calendar_year SMALLINT UNSIGNED NOT NULL,
 PRIMARY KEY(calendar_year),
 CONSTRAINT chk_mall_calendar_anchor_year CHECK(calendar_year BETWEEN 2000 AND 9998)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- raw_csv is the exact validated UTF-8 text including any BOM and original line endings.
-- Digests bind both those UTF-8 bytes and the canonical parsed workday map.
-- source_url records the claimed origin; neither a URL nor a digest proves official provenance.
CREATE TABLE points_mall_calendar_versions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 calendar_year SMALLINT UNSIGNED NOT NULL,
 raw_csv MEDIUMTEXT NOT NULL,
 source_url VARCHAR(2048) NOT NULL,
 source_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 calendar_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 imported_by {{USER_ID_TYPE}} NOT NULL,
 imported_at DATETIME(3) NOT NULL,
 PRIMARY KEY(id),
 UNIQUE KEY uq_mall_calendar_version_year(calendar_year,id),
 CONSTRAINT fk_mall_calendar_version_year FOREIGN KEY(calendar_year) REFERENCES points_mall_calendar_years(calendar_year) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_calendar_import_actor FOREIGN KEY(imported_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_calendar_year CHECK(calendar_year BETWEEN 2000 AND 9998),
 CONSTRAINT chk_mall_calendar_source CHECK(CHAR_LENGTH(TRIM(source_url))>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Each version receives at most one immutable approval; actor authorization and exact source
-- verification are mandatory in the caller, before inserting this row.
CREATE TABLE points_mall_calendar_approvals (
 version_id BIGINT UNSIGNED NOT NULL,
 calendar_year SMALLINT UNSIGNED NOT NULL,
 approved_by {{USER_ID_TYPE}} NOT NULL,
 approved_at DATETIME(3) NOT NULL,
 PRIMARY KEY(version_id),
 UNIQUE KEY uq_mall_calendar_approval_year(calendar_year,version_id),
 CONSTRAINT fk_mall_calendar_approval_version FOREIGN KEY(calendar_year,version_id)
   REFERENCES points_mall_calendar_versions(calendar_year,id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_calendar_approval_actor FOREIGN KEY(approved_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A selection may only reference an approved version of the same year.
CREATE TABLE points_mall_calendar_selections (
 calendar_year SMALLINT UNSIGNED NOT NULL,
 version_id BIGINT UNSIGNED NOT NULL,
 revision BIGINT UNSIGNED NOT NULL,
 updated_by {{USER_ID_TYPE}} NOT NULL,
 updated_at DATETIME(3) NOT NULL,
 PRIMARY KEY(calendar_year),
 KEY idx_mall_calendar_selection_approval(calendar_year,version_id),
 CONSTRAINT fk_mall_calendar_selection_approval FOREIGN KEY(calendar_year,version_id)
   REFERENCES points_mall_calendar_approvals(calendar_year,version_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_calendar_selection_actor FOREIGN KEY(updated_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_calendar_selection_revision CHECK(revision>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Selection and this append-only event must be changed in the same transaction under a year lock.
CREATE TABLE points_mall_calendar_selection_events (
 calendar_year SMALLINT UNSIGNED NOT NULL,
 revision BIGINT UNSIGNED NOT NULL,
 version_id BIGINT UNSIGNED NOT NULL,
 actor_id {{USER_ID_TYPE}} NOT NULL,
 request_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 changed_at DATETIME(3) NOT NULL,
 PRIMARY KEY(calendar_year,revision),
 UNIQUE KEY uq_mall_calendar_event_version(calendar_year,revision,version_id),
 UNIQUE KEY uq_mall_calendar_selection_request(request_key),
 KEY idx_mall_calendar_selection_event_approval(calendar_year,version_id),
 CONSTRAINT fk_mall_calendar_event_approval FOREIGN KEY(calendar_year,version_id)
   REFERENCES points_mall_calendar_approvals(calendar_year,version_id) ON DELETE RESTRICT,
 CONSTRAINT fk_mall_calendar_event_actor FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT chk_mall_calendar_event_revision CHECK(revision>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER trg_mall_calendar_version_no_update BEFORE UPDATE ON points_mall_calendar_versions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar version is immutable';
CREATE TRIGGER trg_mall_calendar_version_no_delete BEFORE DELETE ON points_mall_calendar_versions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar version is immutable';
CREATE TRIGGER trg_mall_calendar_approval_no_update BEFORE UPDATE ON points_mall_calendar_approvals FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar approval is immutable';
CREATE TRIGGER trg_mall_calendar_approval_no_delete BEFORE DELETE ON points_mall_calendar_approvals FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar approval is immutable';
CREATE TRIGGER trg_mall_calendar_event_no_update BEFORE UPDATE ON points_mall_calendar_selection_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar selection event is immutable';
CREATE TRIGGER trg_mall_calendar_event_no_delete BEFORE DELETE ON points_mall_calendar_selection_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='calendar selection event is immutable';

-- Submission schema must retain the exact (year, revision, version_id) selection events and
-- calculated deadline, with a matching composite FK; later selections must never change an
-- existing submission. That schema is not included in this template.
-- Before any use: review actual types, indexes, trigger compatibility, least-privilege grants,
-- row locking including first import, event/idempotency consistency and MySQL DDL checkpoints.
