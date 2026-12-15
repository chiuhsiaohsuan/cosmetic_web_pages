#!/usr/bin/env bash
# cosmetic_v2 daily backup: database (consistent InnoDB snapshot) + both upload directories + secrets directory.
# Install as root:  install -m 700 cosmetic-v2-backup.sh /usr/local/sbin/cosmetic-v2-backup
#   cosmetic-v2-backup                       take one backup set (cron, daily)
#   cosmetic-v2-backup restore-check <set>   restore drill: ONLY on a throwaway MySQL 8.4 (e.g. Docker), never production
# Runs as root (MySQL root via the local socket, no password stored). The backup is read-only towards MySQL and the
# app and writes only under BACKUP_ROOT. Prints counts, sizes and hashes only - never secrets or row contents.
set -Eeuo pipefail
umask 077

APP_HOME=${APP_HOME:-/home/chengyi}
DB=${DB:-cosmetic_v2}
BACKUP_ROOT=${BACKUP_ROOT:-/var/backups/cosmetic_v2}
KEEP=${KEEP:-14}                 # complete backup sets kept (one per day)
MIN_FREE_MB=${MIN_FREE_MB:-2048}
UPLOADS=${UPLOADS:-$APP_HOME/cosmetic-uploads}
PRIVATE=$UPLOADS.sku-private
SECRETS=${SECRETS:-$APP_HOME/cosmetic-secrets}

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
die() { log "FAIL $*"; exit 1; }
q() { mysql -N -B -e "$1"; }
has_db() { [[ $(q "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$DB'") == 1 ]]; }
# Exact row count of every base table, "name<TAB>count", sorted by name.
counts() {
  q "SET SESSION group_concat_max_len=1048576;
     SELECT GROUP_CONCAT(CONCAT('SELECT ',QUOTE(TABLE_NAME),',COUNT(*) FROM \`$DB\`.\`',TABLE_NAME,'\`') SEPARATOR ' UNION ALL ')
     FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB' AND TABLE_TYPE='BASE TABLE'" | mysql -N -B | LC_ALL=C sort
}
# Same structure figures as 900-verify-readonly.sql, plus a short hash over every trigger body.
structure() {
  q "SET SESSION group_concat_max_len=67108864; SELECT CONCAT_WS(' ',
   CONCAT('tables=',(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB' AND TABLE_TYPE='BASE TABLE')),
   CONCAT('fk=',(SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='$DB' AND CONSTRAINT_TYPE='FOREIGN KEY')),
   CONCAT('checks=',(SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='$DB' AND CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES')),
   CONCAT('triggers=',(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='$DB')),
   CONCAT('views=',(SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA='$DB')),
   CONCAT('routines=',(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='$DB')),
   CONCAT('wrongDefiner=',(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='$DB' AND DEFINER<>'cosmetic_v2_definer@localhost')),
   CONCAT('nonInnodb=',(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB' AND TABLE_TYPE='BASE TABLE' AND ENGINE<>'InnoDB')),
   CONCAT('triggerSha=',(SELECT IFNULL(LEFT(SHA2(GROUP_CONCAT(TRIGGER_NAME,':',ACTION_STATEMENT ORDER BY TRIGGER_NAME SEPARATOR '\n'),256),16),'none')
     FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='$DB')))"
}

restore_check() {
  local set=${1:?usage: cosmetic-v2-backup restore-check <backup-set-dir>} fail=0 got bad files sec want restored_total
  set=${set%/}
  # Checked before anything is restored: a slim image (e.g. mysql:8.4) has no cmp/diff; install diffutils first.
  local tool; for tool in cmp diff zcat tar sha256sum mysql; do command -v "$tool" >/dev/null || die "$tool not found (mysql:8.4 image: microdnf install -y diffutils)"; done
  # secrets.tar.gz may be left on the server when the set is copied off-host for the drill; every other file is required.
  for want in meta.txt SHA256SUMS db.sql.gz uploads.tar.gz grants.sql counts-before.tsv counts-after.tsv; do
    [[ -f $set/$want ]] || die "not a complete backup set: $set (missing $want)"
  done
  ( cd "$set" && sha256sum -c --quiet --ignore-missing SHA256SUMS ) || die "checksum mismatch"
  meta() { sed -n "s/^$1=//p" "$set/meta.txt"; }
  DB=$(meta db); [[ $DB =~ ^[a-z0-9_]+$ ]] || die "bad db in meta.txt"
  [[ $(q 'SELECT @@server_uuid') != "$(meta serverUuid)" ]] || die "this is the server the backup came from; restore-check refuses to run here"
  ! has_db || die "$DB already exists on this server; use an empty throwaway MySQL"
  log "restore-check $(meta backup): backup from MySQL $(meta mysql), restoring into $(q 'SELECT VERSION()')"
  # mysqldump carries no accounts or grants. Recreate every cosmetic_v2_* account LOCKED with a discarded random
  # password (a real recovery then sets the passwords from the env file and unlocks the two app accounts).
  local acct accts
  mapfile -t accts < <(grep -o 'TO `cosmetic_v2_[a-z_]*`@`[^`]*`' "$set/grants.sql" | cut -c4- | sort -u)
  [[ ${#accts[@]} -gt 0 ]] || die "grants.sql lists no cosmetic_v2 accounts"
  for acct in "${accts[@]}"; do q "CREATE USER IF NOT EXISTS $acct IDENTIFIED BY RANDOM PASSWORD ACCOUNT LOCK" > /dev/null; done
  # The dump's SQL SECURITY DEFINER view needs EXECUTE on its function at CREATE VIEW time, before the function-level
  # grant can exist: grant EXECUTE on the schema for the import only, then revoke it and apply the exact saved grants.
  q "GRANT EXECUTE ON \`$DB\`.* TO \`cosmetic_v2_definer\`@\`localhost\`"
  zcat "$set/db.sql.gz" | mysql --default-character-set=utf8mb4 || die "import failed"
  q "REVOKE EXECUTE ON \`$DB\`.* FROM \`cosmetic_v2_definer\`@\`localhost\`"
  mysql < "$set/grants.sql" || die "applying grants.sql failed"
  for acct in "${accts[@]}"; do q "SHOW GRANTS FOR $acct" | sed 's/$/;/'; done > /tmp/.cv2-grants-now.$$
  if cmp -s /tmp/.cv2-grants-now.$$ "$set/grants.sql"; then log "grants OK  accounts=${#accts[@]} lines=$(wc -l < "$set/grants.sql")"
  else log "grants MISMATCH"; diff /tmp/.cv2-grants-now.$$ "$set/grants.sql" | sed 's/^/  /'; fail=1; fi
  rm -f /tmp/.cv2-grants-now.$$

  got=$(structure)
  if [[ $got == "$(meta structure)" ]]; then log "structure OK  $got"
  else log "structure MISMATCH  got: $got  want: $(meta structure)"; fail=1; fi
  got=$(q "SELECT COUNT(*) FROM \`$DB\`.\`commerce_audit_trigger_metadata\`")
  if [[ $got == "$(meta auditRows)" ]]; then log "audit view OK  rows=$got"; else log "audit view MISMATCH rows=$got want $(meta auditRows)"; fail=1; fi

  # Each table must equal its count either before or after the dump (identical when rowsStable=yes).
  bad=$(LC_ALL=C join -t $'\t' -a1 -a2 -e MISSING -o 0,1.2,2.2 "$set/counts-before.tsv" "$set/counts-after.tsv" \
        | LC_ALL=C join -t $'\t' -a1 -a2 -e MISSING -o 0,1.2,1.3,2.2 - <(counts) \
        | awk -F'\t' '$4!=$2 && $4!=$3 {print "  " $1 " before=" $2 " after=" $3 " restored=" $4}')
  restored_total=$(counts | awk -F'\t' '{s+=$2} END{print s+0}')
  if [[ -z $bad ]]; then log "rows OK  tables=$(meta tableCount) restored=$restored_total backup=$(meta totalRows) rowsStable=$(meta rowsStable)"
  else log "rows MISMATCH"; printf '%s\n' "$bad"; fail=1; fi

  work=$(mktemp -d)
  if tar -C "$work" -xzf "$set/uploads.tar.gz"; then
    files=$(find "$work" -type f | wc -l)
    if [[ $files == "$(meta uploadFiles)" ]]; then log "uploads OK  files=$files dirs=$(meta uploadDirs)"
    else log "uploads MISMATCH  files=$files want $(meta uploadFiles)"; fail=1; fi
  else log "uploads extract FAILED"; fail=1; fi
  rm -rf -- "$work"

  if [[ ! -e $set/secrets.tar.gz ]]; then log "secrets not in this copy (kept on the server; check there with tar -tzf)"
  elif sec=$(tar -tzf "$set/secrets.tar.gz"); then
    for want in cosmetic-v2.env sku-approval.json sku-quote.key; do
      grep -q "/$want\$" <<<"$sec" || { log "secrets MISSING $want"; fail=1; }
    done
    log "secrets listed: $(grep -vc '/$' <<<"$sec") files (names only, nothing extracted)"
  else log "secrets archive unreadable"; fail=1; fi

  if (( fail )); then log "RESTORE_CHECK FAIL"; exit 1; fi
  log "RESTORE_CHECK PASS"
}

[[ $EUID -eq 0 ]] || die "must run as root"
if [[ ${1:-} == restore-check ]]; then restore_check "${2:-}"; exit 0; fi
[[ -z ${1:-} ]] || die "unknown argument: $1"
[[ $DB =~ ^[a-z0-9_]+$ ]] || die "bad DB name"
[[ $KEEP =~ ^[1-9][0-9]*$ ]] || die "bad KEEP"

mkdir -p "$BACKUP_ROOT"; chmod 700 "$BACKUP_ROOT"
exec 9>"$BACKUP_ROOT/.lock"
flock -n 9 || die "another backup is running"

free_mb=$(df -Pm "$BACKUP_ROOT" | awk 'NR==2{print $4}')
(( free_mb >= MIN_FREE_MB )) || die "only ${free_mb} MB free under $BACKUP_ROOT (need $MIN_FREE_MB)"
[[ -d $UPLOADS ]] || die "missing $UPLOADS"
[[ -d $SECRETS ]] || die "missing $SECRETS"
has_db || die "database $DB not found"
struct=$(structure)
[[ $struct =~ (^| )nonInnodb=0( |$) ]] || die "non-InnoDB table present; --single-transaction would not be consistent ($struct)"

ts=$(date +%F_%H-%M-%S)
tmp=$BACKUP_ROOT/.partial-$ts
out=$BACKUP_ROOT/$ts
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp"
log "START $ts"

# 1. Database. Counts taken before and after bracket the dump snapshot; equal means they are exact for it.
counts > "$tmp/counts-before.tsv"
mysqldump --single-transaction --quick --routines --events --triggers --hex-blob \
  --set-gtid-purged=OFF --no-tablespaces --default-character-set=utf8mb4 --databases "$DB" | gzip -6 > "$tmp/db.sql.gz"
counts > "$tmp/counts-after.tsv"
gzip -t "$tmp/db.sql.gz" || die "db.sql.gz failed gzip test"
zcat "$tmp/db.sql.gz" | tail -n 1 | grep -q '^-- Dump completed' || die "dump did not complete"
if cmp -s "$tmp/counts-before.tsv" "$tmp/counts-after.tsv"; then rows_stable=yes; else rows_stable=no; fi

# 2. Uploads: public UPLOAD_ROOT and the private SKU directory (created on the first SKU upload, so it may be absent).
dirs=("$(basename "$UPLOADS")")
[[ -d $PRIVATE ]] && dirs+=("$(basename "$PRIVATE")")
rc=0; tar -C "$(dirname "$UPLOADS")" -czf "$tmp/uploads.tar.gz" -- "${dirs[@]}" || rc=$?
(( rc <= 1 )) || die "uploads tar failed (rc=$rc)"
(( rc == 0 )) || log "WARN uploads changed while archiving; archive kept"
upload_files=$(tar -tvzf "$tmp/uploads.tar.gz" | grep -c '^-' || true)

# 3. Secrets (env file, approval file, quote key). Without the MEMBER_* keys the member e-mail columns cannot be read back.
tar -C "$(dirname "$SECRETS")" -czf "$tmp/secrets.tar.gz" -- "$(basename "$SECRETS")" || die "secrets tar failed"

# 4. Accounts and grants (no passwords): mysqldump does not carry them, and the dump's DEFINER objects need them.
mapfile -t accts < <(q 'SELECT CONCAT(CHAR(96),User,CHAR(96),"@",CHAR(96),Host,CHAR(96)) FROM mysql.user WHERE User LIKE "cosmetic\_v2\_%" ORDER BY User,Host')
for a in "${accts[@]}"; do q "SHOW GRANTS FOR $a" | sed 's/$/;/'; done > "$tmp/grants.sql"
grep -q 'TO `cosmetic_v2_definer`@`localhost`' "$tmp/grants.sql" || die "definer grants not captured"

table_count=$(wc -l < "$tmp/counts-after.tsv")
total_rows=$(awk -F'\t' '{s+=$2} END{print s+0}' "$tmp/counts-after.tsv")
{
  echo "backup=$ts"
  echo "db=$DB"
  echo "mysql=$(q 'SELECT VERSION()')"
  echo "serverUuid=$(q 'SELECT @@server_uuid')"
  echo "structure=$struct"
  echo "rowsStable=$rows_stable"
  echo "tableCount=$table_count"
  echo "totalRows=$total_rows"
  echo "uploadDirs=${dirs[*]}"
  echo "uploadFiles=$upload_files"
  echo "auditRows=$(q "SELECT COUNT(*) FROM \`$DB\`.\`commerce_audit_trigger_metadata\`")"
  echo "accounts=${#accts[@]}"
} > "$tmp/meta.txt"
( cd "$tmp" && sha256sum db.sql.gz uploads.tar.gz secrets.tar.gz grants.sql counts-before.tsv counts-after.tsv meta.txt > SHA256SUMS )
( cd "$tmp" && sha256sum -c --quiet SHA256SUMS ) || die "checksum self-test failed"

mv "$tmp" "$out"
trap - EXIT
date '+%F %T' > "$BACKUP_ROOT/LAST_OK"

# Retention: keep the newest KEEP complete sets; drop partial leftovers older than a day.
mapfile -t sets < <(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??_??-??-??' -printf '%f\n' | LC_ALL=C sort)
for ((i = 0; i < ${#sets[@]} - KEEP; i++)); do rm -rf -- "${BACKUP_ROOT:?}/${sets[i]}"; log "pruned ${sets[i]}"; done
find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name '.partial-*' -mmin +1440 -exec rm -rf -- {} +

log "OK $ts tables=$table_count rows=$total_rows rowsStable=$rows_stable uploads=$upload_files size=$(du -sh "$out" | cut -f1) free=$(df -Pm "$BACKUP_ROOT" | awk 'NR==2{print $4}')MB"
