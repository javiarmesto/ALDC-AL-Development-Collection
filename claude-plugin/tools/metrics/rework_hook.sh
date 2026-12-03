#!/usr/bin/env bash
# ALDC metrics - PostToolUse on Edit|MultiEdit|Write. Only AL files go on to rework.py (git blame:
# did this edit change lines committed days ago? then ask the agent why, once per file per
# session). Everything else leaves at once, without python. Kill switch: ALDC_REWORK_DISABLE=1.
set -uo pipefail
[ "${ALDC_REWORK_DISABLE:-}" = "1" ] && exit 0
INPUT="$(cat 2>/dev/null || true)"
case "$INPUT" in *'.al"'*|*'.AL"'*) ;; *) exit 0 ;; esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/../python/find-python.sh" 2>/dev/null || aldc_python() { echo python3 python py; }
for c in $(aldc_python); do
  command -v "$c" >/dev/null 2>&1 || continue
  printf '%s' "$INPUT" | "$c" "$here/rework.py" hook
  exit 0
done
exit 0
