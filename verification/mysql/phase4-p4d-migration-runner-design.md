# P4-4D migration runner design

**Status:** runner implemented and offline-tested; this document and runner remain review-only for execution. No database connection or DDL has been made. Migration 033 still requires a separate, explicit apply authorization.

## Purpose and boundary

Provide a separate, one-shot runner for `backend/migrations/033_commerce_item_refunds.proposed.sql`. It does not extend or bypass the P4-4C integration runner. P4-4C is DML-only, pinned to a different commit, and rejects DDL by design; its current app account and fixture database are not a migration target.

The runner applies only migration 033. It does not create earlier commerce tables, repair schema drift, backfill historical orders, modify grants, change server settings, deploy code, or clean up data. A fresh, disposable test schema is required because the agreed product policy does not include old-order backfill.

## Required inputs

Before selecting an execution target, record and review:

- The exact migration file SHA-256 and runner bundle SHA-256.
- An isolated loopback test schema identity under the `cosmetic_e2e_p4d_` prefix, server UUID, MySQL 8.4 version, and dedicated migration account with only scoped `ALTER`, `CREATE`, `INDEX`, `REFERENCES`, and `SELECT` privileges. Do not use the P4-4C DML account or its schema.
- A confirmed snapshot/restore point and its identifier.
- An exact pre-migration schema fingerprint recorded by preflight. The runner checks the versioned post-migration schema contract and records the observed post-fingerprint.
- A unique Run Tag, a review reference, and an authorization expiry no more than 24 hours after approval.

The CLI has no default mode. `--list` is offline; `--mode preflight --approval <file>` accepts only a local authorization with `authorized: false`; `--mode apply --approval <file>` requires a separate authorization with `authorized: true`, exact target and hashes, `mode: "ddl-migration"`, Run Tag, snapshot and review references, expiry, and the hash of the matching preflight report. Both authorization files must be manually created under `.tmp/phase4-p4d/`; none is currently present. The apply file is created only after the user reviews the runner, target, migration, preflight report, and snapshot. No password, secret, or approval token is accepted through command-line arguments, environment variables, chat, or logs.

## Read-only preflight

Preflight runs before any database write and fails closed unless all checks pass:

1. Require an interactive terminal; prompt locally for the dedicated account password with echo disabled. Do not read `.env` or persist the password.
2. Verify server UUID, schema, current account, MySQL version, strict SQL mode, and enabled foreign-key enforcement against the exact authorization.
3. Verify prerequisites for migration 033: expected `order_items`, `commerce_order_terms`, and `commerce_refunds` columns and signed/unsigned key types; required parent indexes and constraints; InnoDB engines; CHECK enforcement.
4. Require the migration's target columns, indexes, constraints, and `commerce_refund_items` table to be absent. Reject partial application or any non-matching existing definition; never use `IF NOT EXISTS`.
5. Require no existing order-item or commerce refund rows. Non-empty transactional data means the target is not the approved fresh test schema; stop rather than infer a backfill.
6. Bind the preflight report to the exact input hashes, Run Tag, target, snapshot and review references. On apply, require a fresh preflight with the same schema fingerprint and reject any previously used Run Tag.

Preflight may inspect metadata and counts only. It never begins DDL, changes settings, creates a lock table, or writes a probe row.
Inspection query failures report a sanitized query-stage label and error code, without raw SQL error text.

## DDL execution

- One connection, one target schema, no multi-statements, no retry/fallback, and no arbitrary SQL input.
- Verify the migration file hash, then execute its four statements individually and in source order: alter `order_items`; change money columns in `commerce_order_terms`; change `commerce_refunds`; create `commerce_refund_items` with explicit child indexes for both composite foreign keys, its composite foreign keys, and CHECK.
- Record each step as `NOT_STARTED`, `STARTED`, or `VERIFIED`. After each statement, read metadata and verify the exact resulting definition before proceeding.
- MySQL DDL is not treated as a multi-statement transaction. On any error, connection loss, unknown outcome, or metadata mismatch, stop immediately, retain the lock and evidence, and require manual review. Do not retry, roll back by issuing compensating DDL, or continue with later statements.
- Do not delete or reset a Run Tag lock to retry. A partial application requires a separately reviewed repair plan and new authorization.

## Postflight and evidence

After all four steps verify, re-read the schema and enforce the versioned post-contract included in the bundle: DECIMAL precision/scale and signedness, both child-side foreign-key indexes, composite foreign keys, indexes, InnoDB, and enforced CHECK definitions. Emit a sanitized report with target identity, both file hashes, Run Tag, snapshot reference, per-step outcome, and before/after fingerprints. The post-fingerprint is an observed result, not a user-supplied claim. Never include credentials, raw SQL errors, or connection strings.

The runner does not run application migrations, worker jobs, checkout/refund writes, or integration tests. MySQL application verification is a separate, explicitly authorized phase using a disposable fixture and the actual application schema contract.

## Review gates before execution

1. Review this design and select a fresh isolated target under the P4-4D test-schema prefix; do not assume the P4-4C schema is suitable.
2. Review and hash migration 033 against the exact target schema. Confirm the empty transactional tables and snapshot/restore process.
3. Review the implemented runner, offline refusal tests, migration hash, and exact bundle hash. Offline tests cover wrong target, wrong hash, stale/mode-mismatched approval, duplicate Run Tag, schema contracts, grant scope, and apply without authorization; they do not prove MySQL behavior.
4. Provision the isolated schema and account independently, then create the `authorized: false` preflight file. Run preflight only after review; capture and review the exact report and schema fingerprint.
5. Have the user separately authorize DDL and create a distinct `authorized: true` apply file bound to that report. Preparing this document or runner does not authorize DDL.
6. After apply approval, conduct MySQL application integration tests in a disposable fixture environment, separately from migration execution.

## Current offline evidence

- `node --test tools/phase4-p4d/offline.test.cjs`: 11/11 passed.
- `node --check` passed for runner, safety module, and offline tests.
- `node tools/phase4-p4d/runner.cjs --list` reports the migration and bundle hashes without a connection.
- No approval file, password prompt, DB connection, migration DDL, or test data was used. The live MySQL grant rendering and metadata contract remain unverified.

The runner binds the exact migration and code bundle hashes instead of requiring a clean worktree or altering existing changes. Its `--list` path is the only mode that does not require an authorization file or TTY.
