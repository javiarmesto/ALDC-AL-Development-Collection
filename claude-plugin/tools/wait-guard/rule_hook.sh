#!/usr/bin/env bash
#
# DSC waiting rule -- SessionStart (run by tools/hooks/sessionstart.sh). Always on unless the
# kill switch DSC_WAIT_GUARD_DISABLE=1 is set. The rule reaches every session; the wait guard
# (pretooluse_hook.sh and posttooluse_hook.sh) enforces it on every shell call and Monitor.
set -uo pipefail
[ "${DSC_WAIT_GUARD_DISABLE:-}" = "1" ] && exit 0
EVENT="${1:-SessionStart}"
msg="DSC waiting rule -- wait for a long command in silence. Run it in the foreground with a timeout that fits it. If the harness moves it to the background and says you will be notified when it completes, end your turn with no tool call: no Monitor, no sleep, no re-reading its output file; you are resumed with the result. Use run_in_background only when you have other work to do meanwhile. A wait loop always carries a time limit (Bash: timeout 900 bash -c '<loop>'; PowerShell: a deadline in the loop condition), so a wait that never ends shows up as a timeout. A guard denies a monitor, a sleep or a poll while a moved command is running, and any wait loop without a time limit."
printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' "$EVENT" "$msg"
