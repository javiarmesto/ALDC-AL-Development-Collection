#!/usr/bin/env bash
#
# ALDC time left -- SessionStart (run by tools/hooks/sessionstart.sh). Tells the main session how
# to answer "how long is left?" while an al-conductor run is going: eta.py turns the stima model
# (eta_model.json) and the live snapshot into minutes. Kill switch: ALDC_ETA_HINT_DISABLE=1.
set -uo pipefail
[ "${ALDC_ETA_HINT_DISABLE:-}" = "1" ] && exit 0
EVENT="${1:-SessionStart}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || echo .)"
script="$here/eta.py"
command -v cygpath >/dev/null 2>&1 && script="$(cygpath -m "$script")"
msg="ALDC time left -- when the user asks how long a running al-conductor run has left (or when it will finish), run: python \\\"$script\\\" and answer in one line with its time left (P50, and P80 as the cautious bound) and the wave. It uses the same model as the stima-sviluppo estimate, corrected by the time already spent and the waves done. It says when no run is in progress; then say so."
printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' "$EVENT" "$msg"
