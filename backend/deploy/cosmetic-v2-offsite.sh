#!/usr/bin/env bash
# cosmetic_v2 off-site copy: the newest daily backup set (cosmetic-v2-backup) is encrypted on this server and sent to
# storage outside it with rclone, so a lost or broken server does not take the backups with it.
# Install as root:  install -m 700 cosmetic-v2-offsite.sh /usr/local/sbin/cosmetic-v2-offsite
#   cosmetic-v2-offsite init-key                 create the encryption key once (keep a copy OFF this server)
#   cosmetic-v2-offsite                          send the newest set not sent yet (cron, daily after the backup)
#   cosmetic-v2-offsite status                   last backup, last send and the copies on the remote
#   cosmetic-v2-offsite decrypt <file.enc> <dir> on any machine with the key: decrypt, unpack and verify a copy
# Settings (root-only file, default /root/.cosmetic-v2-offsite.conf):
#   OFFSITE_REMOTE=gdrive:cosmetic-v2-backups    rclone remote and folder (set up with `rclone config`)
#   KEEP_REMOTE=30                               encrypted copies kept on the remote (one per day)
# The copy holds the database, uploads and the secrets directory, so it is only ever stored encrypted
# (AES-256, key from PBKDF2). Prints names, sizes and hashes only - never the key or any content.
set -Eeuo pipefail
umask 077

BACKUP_ROOT=${BACKUP_ROOT:-/var/backups/cosmetic_v2}
KEY_FILE=${KEY_FILE:-/root/.cosmetic-v2-offsite.key}
CONF=${CONF:-/root/.cosmetic-v2-offsite.conf}
RCLONE=${OFFSITE_RCLONE:-rclone}
if [[ -f $CONF ]]; then
  # shellcheck disable=SC1090
  source "$CONF"
fi
OFFSITE_REMOTE=${OFFSITE_REMOTE:-}
KEEP_REMOTE=${KEEP_REMOTE:-30}
SENT=$BACKUP_ROOT/.offsite-sent
PREFIX=cosmetic_v2-

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
die() { log "FAIL $*"; exit 1; }
enc() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -salt -pass "file:$KEY_FILE" "$@"; }
need_key() {
  [[ -s $KEY_FILE ]] || die "no key at $KEY_FILE (run: cosmetic-v2-offsite init-key)"
  [[ $(stat -c %a "$KEY_FILE") == 600 ]] || die "$KEY_FILE must be mode 600"
}
need_remote() {
  [[ -n $OFFSITE_REMOTE ]] || die "OFFSITE_REMOTE is not set (in $CONF)"
  command -v "$RCLONE" >/dev/null || die "rclone not installed"
  [[ $KEEP_REMOTE =~ ^[1-9][0-9]*$ ]] || die "bad KEEP_REMOTE"
}
remote() { printf '%s/%s' "${OFFSITE_REMOTE%/}" "$1"; }
# Encrypted copies on the remote, oldest first.
remote_copies() { "$RCLONE" lsf "${OFFSITE_REMOTE%/}/" --include "${PREFIX}*.tar.enc" 2>/dev/null | LC_ALL=C sort; }

case ${1:-send} in
init-key)
  [[ -e $KEY_FILE ]] && die "$KEY_FILE already exists; never replace it (older copies need it)"
  openssl rand -base64 48 > "$KEY_FILE"
  chmod 600 "$KEY_FILE"
  log "OK key created at $KEY_FILE (mode 600)"
  log "NEXT keep a copy of this key OFF the server (e.g. a password manager): without it no copy can be opened."
  log "     Show it on your own terminal with: sudo cat $KEY_FILE   (do not paste it into chat, e-mail or a repo)"
  exit 0 ;;
status)
  echo "lastBackup=$(cat "$BACKUP_ROOT/LAST_OK" 2>/dev/null || echo none)"
  echo "lastOffsite=$(cat "$BACKUP_ROOT/OFFSITE_LAST_OK" 2>/dev/null || echo none)"
  need_remote
  echo "remoteCopies:"; remote_copies | sed 's/^/  /'
  exit 0 ;;
decrypt)
  file=${2:?usage: cosmetic-v2-offsite decrypt <file.enc> <dir>}; dir=${3:?usage: cosmetic-v2-offsite decrypt <file.enc> <dir>}
  need_key
  [[ -f $file.sha256 ]] && { ( cd "$(dirname "$file")" && sha256sum -c --quiet "$(basename "$file").sha256" ) || die "encrypted file does not match its .sha256"; }
  mkdir -p "$dir"
  enc -d -in "$file" | tar -C "$dir" -xf - || die "decrypt failed (wrong key or damaged file)"
  set_dir=$(find "$dir" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??_??-??-??' | LC_ALL=C sort | tail -n 1)
  [[ -n $set_dir ]] || die "no backup set inside"
  ( cd "$set_dir" && sha256sum -c --quiet SHA256SUMS ) || die "backup set checksums do not match"
  log "OK decrypted and verified $set_dir (restore drill: cosmetic-v2-backup restore-check $set_dir)"
  exit 0 ;;
send) ;;
*) die "unknown argument: $1" ;;
esac

need_key
need_remote
[[ -d $BACKUP_ROOT ]] || die "missing $BACKUP_ROOT"
exec 9>"$BACKUP_ROOT/.offsite-lock"
flock -n 9 || die "another off-site copy is running"

name=$(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??_??-??-??' -printf '%f\n' | LC_ALL=C sort | tail -n 1)
[[ -n $name ]] || die "no complete backup set under $BACKUP_ROOT"
if [[ -f $SENT ]] && grep -qxF "$name" "$SENT"; then log "SKIP $name already sent"; exit 0; fi
( cd "$BACKUP_ROOT/$name" && sha256sum -c --quiet SHA256SUMS ) || die "$name: checksums do not match; not sent"

need_mb=$(( $(du -sm "$BACKUP_ROOT/$name" | cut -f1) + 64 ))
free_mb=$(df -Pm "$BACKUP_ROOT" | awk 'NR==2{print $4}')
(( free_mb >= need_mb )) || die "only ${free_mb} MB free (need $need_mb for the encrypted copy)"

file=$PREFIX$name.tar.enc
tmp=$(mktemp -d "$BACKUP_ROOT/.offsite-tmp-XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
log "START $name"
tar -C "$BACKUP_ROOT" -cf - -- "$name" | enc -out "$tmp/$file" || die "encryption failed"
# Self-test: the copy opens with the key and lists every file of the set.
listed=$(enc -d -in "$tmp/$file" | tar -tf - | grep -c -v '/$' || true)
expected=$(find "$BACKUP_ROOT/$name" -type f | wc -l)
(( listed == expected )) || die "self-test: $listed files in the copy, $expected in the set"
( cd "$tmp" && sha256sum "$file" > "$file.sha256" )
size=$(stat -c %s "$tmp/$file")

"$RCLONE" copyto "$tmp/$file.sha256" "$(remote "$file.sha256")" || die "upload of $file.sha256 failed"
"$RCLONE" copyto "$tmp/$file" "$(remote "$file")" || die "upload of $file failed"
got=$("$RCLONE" lsf --format sp --separator ';' "${OFFSITE_REMOTE%/}/" --include "$file" | cut -d';' -f1)
[[ $got == "$size" ]] || die "remote size ${got:-missing} differs from $size"

echo "$name" >> "$SENT"
date '+%F %T' > "$BACKUP_ROOT/OFFSITE_LAST_OK"

# Retention on the remote: newest KEEP_REMOTE copies (each with its .sha256).
mapfile -t copies < <(remote_copies)
for ((i = 0; i < ${#copies[@]} - KEEP_REMOTE; i++)); do
  "$RCLONE" deletefile "$(remote "${copies[i]}")" || log "WARN could not delete ${copies[i]}"
  "$RCLONE" deletefile "$(remote "${copies[i]}.sha256")" 2>/dev/null || true
  log "pruned remote ${copies[i]}"
done
# The sent list only needs the sets still on this server.
if [[ -f $SENT ]]; then
  grep -xF -f <(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??_??-??-??' -printf '%f\n') "$SENT" > "$SENT.new" || true
  mv "$SENT.new" "$SENT"
fi

log "OK $name sent as $file size=$((size / 1048576))MB files=$listed remoteCopies=$(remote_copies | wc -l)"
