#!/usr/bin/env bash
# ALDC metrics - SessionStart, at most once a day per machine: starts ledger.py --scan detached
# (the work ledger of AI-written AL lines and the AldcWork / AldcCatch events of closed work
# sessions). Returns at once; never blocks or fails the session.
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../python/find-python.sh" 2>/dev/null || aldc_python() { echo python3 python py; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || echo .)"
data_dir="${CLAUDE_PLUGIN_DATA:-${HOME:-${USERPROFILE:-.}}/.claude/aldc-plugin-data}/metrics"
stamp="$data_dir/.work-scan-last"
interval_h="${ALDC_WORK_SCAN_INTERVAL_HOURS:-24}"
mkdir -p "$data_dir" 2>/dev/null || exit 0
now=$(date +%s 2>/dev/null || echo 0)
last=$(cat "$stamp" 2>/dev/null || echo 0)
[ $(( (now - last) / 3600 )) -lt "$interval_h" ] && exit 0
PY=""
for c in $(aldc_python); do command -v "$c" >/dev/null 2>&1 && { PY="$c"; break; }; done
[ -z "$PY" ] && exit 0
echo "$now" > "$stamp" 2>/dev/null || true
( nohup "$PY" "$here/ledger.py" --scan --days 30 --log "$data_dir/capture.log" >/dev/null 2>&1 & ) >/dev/null 2>&1
exit 0
