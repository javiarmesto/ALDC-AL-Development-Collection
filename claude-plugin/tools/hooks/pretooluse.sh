#!/usr/bin/env bash
#
# ALDC PreToolUse dispatcher — the ONLY PreToolUse entry in hooks/hooks.json (no matcher, so
# it runs on every tool call).
#
# Why one process (issue #77): on Windows every hook is a separate `cmd /c bash <script>`, and
# Claude Code starts the hooks of one event in parallel. Concurrent Git Bash (MSYS2) start-ups
# intermittently die before the script runs (`fatal error - add_item (...) failed, errno 1`),
# and the harness then silently skips that hook — guards included. Before this dispatcher a
# Write|Edit call started 3 bash processes and a Read|Bash|PowerShell call 2. Now every tool
# call starts exactly one; the scripts below are children of a live MSYS process.
#
# What it does:
#   1. reads stdin once;
#   2. runs tools/metrics/alive.sh in the background (never blocks, never prints);
#   3. routes by tool_name and feeds the same stdin to the guards:
#        Read                 -> tools/read-guard/pretooluse_hook.sh
#        Bash|PowerShell      -> tools/al-go-guard/pretooluse_hook.sh (AL-Go release inputs),
#                                then tools/git/merge_guard.sh (asks the user before a merge
#                                of a pull request someone else opened),
#                                then tools/read-guard/pretooluse_hook.sh,
#                                then tools/wait-guard/pretooluse_hook.sh (no sleep or poll
#                                while a moved command runs; no wait loop without a time limit)
#        Monitor              -> tools/wait-guard/pretooluse_hook.sh (denied while a wait is armed)
#        Write|Edit          -> tools/conductor-guard/pretooluse_hook.sh,
#                                then tools/comment-guard/pretooluse_hook.sh (no comments in
#                                code except documentation comments),
#                                then tools/al-go-guard/pretooluse_hook.sh (no AL-Go input
#                                overrides in CLAUDE.md/memory),
#                                then tools/main-thread-guard/pretooluse_hook.sh
#        mcp__plugin_bc-dev_freshdesk__*
#                             -> tools/freshdesk-guard/pretooluse_hook.sh (allowlist,
#                                private-note "ask", per-session budget of the yearly quota)
#        mcp__plugin_bc-dev_businesscentral__*
#                             -> tools/bc-guard/pretooluse_hook.sh (DSC's production Business
#                                Central is read-only for bc-dev: only List_ actions run;
#                                the one write, claiming an AppSource object ID range,
#                                asks the user)
#        Task|Agent           -> tools/issue/run_guard.sh (a conductor run starts only once
#                                the user has been asked which Business Central Issue it is)
#      any other tool         -> tools/wait-guard/pretooluse_hook.sh, but only while this agent's
#                                wait is armed (it disarms on real work); otherwise exit 0,
#                                silent. The same wait-guard runs after the routed guards of
#                                every other tool above while this agent's wait is armed.
#
# Contract kept from the guards themselves: a decision is JSON on stdout with exit 0
# (hookSpecificOutput.permissionDecision). The first guard that emits a deny wins and later
# guards are not run (main-thread-guard's fast-path counter must not tick for a call that is
# denied anyway). A guard that exits 2 is a blocking error in Claude Code's contract: its
# stderr already went to ours, and we exit 2 too. A guard that crashes with any other code
# is treated as "no decision" (the harness used to log that as a non-blocking error).
# Guard stderr is passed through unchanged.
#
# Each guard keeps its own kill switch (ALDC_READ_GUARD_DISABLE, ALDC_MAIN_THREAD_GUARD_DISABLE,
# ALDC_ALGO_GUARD_DISABLE, ALDC_MERGE_GUARD_DISABLE,
# ALDC_FRESHDESK_GUARD_DISABLE, DSC_COMMENT_GUARD_DISABLE, ALDC_BC_GUARD_DISABLE, ALDC_ISSUE_RUN_GUARD_DISABLE,
# ALDC_METRICS_ALIVE_DISABLE, DSC_WAIT_GUARD_DISABLE). Self-test: tools/hooks/test_dispatchers.sh.

set -uo pipefail

INPUT="$(cat 2>/dev/null || true)"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd || echo .)"

waitdir="${DSC_WAIT_GUARD_DIR:-$HOME/.claude/aldc-plugin-data/wait-guard}"
wg_key=""
wg_re='"agent_id"[[:space:]]*:[[:space:]]*"([^"]+)"'
if [[ $INPUT =~ $wg_re ]]; then wg_key="${BASH_REMATCH[1]}"; else
  wg_re='"session_id"[[:space:]]*:[[:space:]]*"([^"]+)"'
  [[ $INPUT =~ $wg_re ]] && wg_key="${BASH_REMATCH[1]}"
fi
wg_key="${wg_key//[^A-Za-z0-9_-]/_}"
armed=0
[ -n "$wg_key" ] && [ -e "$waitdir/$wg_key.json" ] && armed=1
[ "${DSC_WAIT_GUARD_DISABLE:-}" = "1" ] && armed=0

# 1. Liveness heartbeat — fully detached, output discarded. `( cmd & )` reparents the child so
# the dispatcher does not wait for it.
if [ -f "$root/metrics/alive.sh" ]; then
  ( printf '%s' "$INPUT" | bash "$root/metrics/alive.sh" >/dev/null 2>&1 & ) >/dev/null 2>&1
fi

tool="$(printf '%s' "$INPUT" | grep -oE '"tool_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1 \
  | sed -E 's/^"[^"]+"[[:space:]]*:[[:space:]]*"//; s/"$//' || true)"

case "$tool" in
  Read)                 guards=("read-guard/pretooluse_hook.sh") ;;
  Bash|PowerShell)      guards=("al-go-guard/pretooluse_hook.sh" "git/merge_guard.sh" "read-guard/pretooluse_hook.sh" "wait-guard/pretooluse_hook.sh") ;;
  Monitor)              guards=("wait-guard/pretooluse_hook.sh") ;;
  Write|Edit)           guards=("conductor-guard/pretooluse_hook.sh" "comment-guard/pretooluse_hook.sh" "al-go-guard/pretooluse_hook.sh" "main-thread-guard/pretooluse_hook.sh") ;;
  mcp__plugin_bc-dev_freshdesk__*) guards=("freshdesk-guard/pretooluse_hook.sh") ;;
  mcp__plugin_bc-dev_businesscentral__*) guards=("bc-guard/pretooluse_hook.sh") ;;
  Task|Agent)           guards=("issue/run_guard.sh") ;;
  *)                    [ "$armed" = "1" ] || exit 0; guards=() ;;
esac

if [ "$armed" = "1" ]; then
  case "$tool" in
    Bash|PowerShell|Monitor) ;;
    *) guards+=("wait-guard/pretooluse_hook.sh") ;;
  esac
fi

first_output=""
for g in "${guards[@]}"; do
  script="$root/$g"
  [ -f "$script" ] || continue
  out="$(printf '%s' "$INPUT" | bash "$script")"
  rc=$?
  if [ "$rc" -eq 2 ]; then
    # Blocking error: the guard's stderr is already on ours; anything it printed on stdout
    # is ignored by Claude Code for exit 2, same as before.
    exit 2
  fi
  [ "$rc" -eq 0 ] || continue
  [ -n "$out" ] || continue
  if printf '%s' "$out" | grep -qE '"permissionDecision"[[:space:]]*:[[:space:]]*"deny"'; then
    printf '%s\n' "$out"
    exit 0
  fi
  [ -z "$first_output" ] && first_output="$out"
done

# No deny: pass on the first non-deny decision a guard made (freshdesk-guard's "ask" on
# createTicketNote; an "allow" would pass the same way). Otherwise silent.
[ -n "$first_output" ] && printf '%s\n' "$first_output"
exit 0
