#!/usr/bin/env bash
#
# DSC wait guard -- PostToolUse on Bash|PowerShell (its own entry in hooks/hooks.json). When the
# harness moves a command to the background (the response carries backgroundTaskId and
# timedOutAfterMs), it arms the agent for 30 minutes and tells it to end its turn instead of
# polling. Every other call is ignored at once: this runs after every shell command, so the
# fast path is a text match, no python. The rules live in wait_guard.py; self-test:
# python tools/wait-guard/test_wait_guard.py
# Kill switch: DSC_WAIT_GUARD_DISABLE=1. No python on PATH -> silent. The state folder is
# DSC_WAIT_GUARD_DIR, default ~/.claude/aldc-plugin-data/wait-guard (the same one the PreToolUse
# hook reads).
set -uo pipefail
[ "${DSC_WAIT_GUARD_DISABLE:-}" = "1" ] && exit 0
INPUT="$(cat 2>/dev/null || true)"
case "$INPUT" in *timedOutAfterMs*) ;; *) exit 0 ;; esac
dir="${DSC_WAIT_GUARD_DIR:-$HOME/.claude/aldc-plugin-data/wait-guard}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/../python/find-python.sh" 2>/dev/null || aldc_python() { echo python3 python py; }
for c in $(aldc_python); do
  command -v "$c" >/dev/null 2>&1 || continue
  printf '%s' "$INPUT" | DSC_WAIT_GUARD_DIR="$dir" "$c" "$here/wait_guard.py" hook
  exit 0
done
exit 0
