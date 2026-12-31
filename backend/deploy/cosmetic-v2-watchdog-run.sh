#!/bin/bash
# Started by /etc/cron.d/cosmetic-v2-watchdog every 5 minutes: runs tools/site-watchdog.cjs with a node that exists.
# The cron file passes the node found at install time; when that one is gone (nvm installed a newer Node.js and
# removed the old one), the newest ~/.nvm node is used, then the node on PATH. With none, one line goes to the log
# and to syslog; the API also notices (後台「工作總覽」and an e-mail) when the watchdog has not run for 20 minutes.
NODE="${1:-}"
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  NODE=$(ls -1d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -n 1)
fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then NODE=$(command -v node 2>/dev/null); fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) node not found (cron gave: ${1:-none}); the watchdog did not run"
  logger -t cosmetic-v2-watchdog "node not found; the watchdog did not run" 2>/dev/null
  exit 1
fi
cd "$(dirname "$0")/.." || exit 1
exec "$NODE" tools/site-watchdog.cjs
