#!/usr/bin/env bash
# Drill for cosmetic-v2-offsite.sh with a fake rclone (local folder as the "remote"). Run in a throwaway Linux
# container, e.g.:  docker run --rm -v "$PWD/backend/deploy:/d:ro" node:24 bash /d/cosmetic-v2-offsite.test.sh
set -Eeu  # no pipefail: several checks expect the script to refuse (exit 1) and read its message
W=$(mktemp -d); export BACKUP_ROOT=$W/backups KEY_FILE=$W/key CONF=$W/conf OFFSITE_RCLONE=$W/rclone
S=/d/cosmetic-v2-offsite.sh
ok() { echo "PASS $*"; }
bad() { echo "FAIL $*"; exit 1; }
# Fake rclone: copyto / lsf [--format sp --separator ;] [--include pat] / deletefile on local paths.
cat > "$OFFSITE_RCLONE" <<'R'
#!/usr/bin/env bash
cmd=$1; shift
case $cmd in
  copyto) mkdir -p "$(dirname "$2")"; cp "$1" "$2" ;;
  deletefile) rm -f "$1" ;;
  lsf) dir=; fmt=; inc='*'; while (($#)); do case $1 in --format) fmt=$2; shift 2;; --separator) shift 2;; --include) inc=$2; shift 2;; *) dir=$1; shift;; esac; done
       [[ -d $dir ]] || exit 0
       for f in "$dir"/$inc; do [[ -f $f ]] || continue; if [[ $fmt == sp ]]; then echo "$(stat -c %s "$f");$(basename "$f")"; else basename "$f"; fi; done ;;
esac
R
chmod +x "$OFFSITE_RCLONE"
mkset() { mkdir -p "$BACKUP_ROOT/$1"; ( cd "$BACKUP_ROOT/$1" && head -c 200000 /dev/urandom > db.sql.gz && echo "backup=$1" > meta.txt && sha256sum db.sql.gz meta.txt > SHA256SUMS ); }

bash $S 2>&1 | grep -q "no key" && ok "refuses without a key" || bad "no-key"
bash $S init-key | grep -q "OK key created" && ok "init-key" || bad "init-key"
[[ $(stat -c %a "$KEY_FILE") == 600 ]] && ok "key mode 600" || bad "key mode"
bash $S init-key 2>&1 | grep -q "never replace" && ok "init-key never replaces a key" || bad "replace"
! grep -rq "$(cat "$KEY_FILE")" <(bash $S init-key 2>&1; bash $S status 2>&1) && ok "key never printed" || bad "key printed"
bash $S 2>&1 | grep -q "OFFSITE_REMOTE is not set" && ok "refuses without a remote" || bad "no-remote"
printf 'OFFSITE_REMOTE=%s\nKEEP_REMOTE=2\n' "$W/remote" > "$CONF"
mkdir -p "$BACKUP_ROOT"; bash $S 2>&1 | grep -q "no complete backup set" && ok "refuses with no set" || bad "no-set"

mkset 2026-12-10_03-30-00; mkset 2026-12-11_03-30-00
bash $S | grep -q "OK 2026-12-11_03-30-00 sent" && ok "sends the newest set" || bad "send"
ls "$W/remote" | grep -qx "cosmetic_v2-2026-12-11_03-30-00.tar.enc" && ok "encrypted copy on remote" || bad "remote file"
! tar -tf "$W/remote/cosmetic_v2-2026-12-11_03-30-00.tar.enc" >/dev/null 2>&1 && ok "copy is not a readable tar (encrypted)" || bad "not encrypted"
bash $S | grep -q "SKIP" && ok "same set is not sent twice" || bad "skip"

bash $S decrypt "$W/remote/cosmetic_v2-2026-12-11_03-30-00.tar.enc" "$W/out" | grep -q "OK decrypted and verified" && ok "decrypt + verify" || bad "decrypt"
cmp -s "$W/out/2026-12-11_03-30-00/db.sql.gz" "$BACKUP_ROOT/2026-12-11_03-30-00/db.sql.gz" && ok "decrypted file identical" || bad "identical"
cp "$KEY_FILE" "$W/key.good"; openssl rand -base64 48 > "$KEY_FILE"
bash $S decrypt "$W/remote/cosmetic_v2-2026-12-11_03-30-00.tar.enc" "$W/out2" 2>&1 | grep -q "FAIL" && ok "wrong key refused" || bad "wrong key"
cp "$W/key.good" "$KEY_FILE"; chmod 600 "$KEY_FILE"

mkset 2026-12-12_03-30-00; echo tampered >> "$BACKUP_ROOT/2026-12-12_03-30-00/meta.txt"
bash $S 2>&1 | grep -q "checksums do not match; not sent" && ok "damaged set not sent" || bad "damaged"
rm -rf "$BACKUP_ROOT/2026-12-12_03-30-00"
for d in 2026-12-13_03-30-00 2026-12-14_03-30-00; do mkset $d; bash $S >/dev/null; done
n=$(ls "$W/remote" | grep -c '\.tar\.enc$'); [[ $n == 2 ]] && ok "remote keeps KEEP_REMOTE=2 copies" || bad "retention ($n)"
[[ $(ls "$W/remote" | grep -c '\.sha256$') == 2 ]] && ok ".sha256 pruned with its copy" || bad "sha prune"
bash $S status | grep -q "cosmetic_v2-2026-12-14_03-30-00.tar.enc" && ok "status lists remote copies" || bad "status"
echo "ALL PASS"
