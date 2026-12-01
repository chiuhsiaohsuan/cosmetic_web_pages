# Cosmetic Web Development Snapshot

Private development snapshot for the Family / SKU Phase 4 work. It is not a release package and does not include Firebase deployment configuration or GitHub Actions workflows.

## Toolchain

- Node.js 24.18.0
- npm 11.18.0
- Angular CLI and application dependencies are pinned by `package-lock.json`.

## Install and build the frontend

```powershell
npm ci
npm run build
```

The production Angular environment contains the site's configured API URL. Building does not contact that API or deploy the site. Do not run `firebase deploy` from this repository.

## Install backend dependencies

```powershell
Set-Location backend
npm ci
```

`backend/.env.example` contains placeholders only. Create a local `.env` only with credentials for an independently provisioned, synthetic test environment. Never copy secrets from the previous workstation or a production host. Do not start the backend until its DB and all external integrations are confirmed isolated and disabled or mocked.

## Database and points status

`backend/schema/fresh-install-001.sql` is the empty-database baseline for a newly created isolated database. It contains no production data or seed data. Files under `backend/migrations/` are historical/proposed artifacts; they are not an automatic upgrade sequence. Do not apply them to a production database.

The point accrual implementation includes the test-only rule of one point per whole NT$1 spent. Production points remain disabled pending final policy approval and acceptance.

## Tests

Frontend unit tests use `npm test`. The backend package's test script includes unit and MySQL-oriented suites. Review the relevant test and provide a dedicated isolated MySQL instance before running suites that require one. No test suite was run as part of preparing this repository snapshot.

## Snapshot scope

The source allowlist and SHA-256 inventory are in `verification/source-allowlist.sha256.txt`. The snapshot includes source, lockfiles, the fresh-install schema, relevant tests, and selected Phase 3 / Phase 4 evidence. It excludes credentials, runtime `.env` files, uploaded product media, generated screenshots and reports, local environment inventory, Firebase deployment files, and all workflows.