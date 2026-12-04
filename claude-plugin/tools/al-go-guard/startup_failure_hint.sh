#!/usr/bin/env bash
#
# DSC AL-Go startup_failure hint -- PostToolUse on Bash|PowerShell (its own entry in
# hooks/hooks.json). When a shell result shows a GitHub Actions run with startup_failure, it
# tells the agent to check the repo custom property branch-protection-enabled before calling it
# a problem: when that property is not "true" the GitHub admins have CI/CD switched off for the
# repo, every run ends in startup_failure, and that is expected. Every other call is ignored at
# once with a text match, no python. Kill switch: DSC_STARTUP_FAILURE_HINT_DISABLE=1.
set -uo pipefail
[ "${DSC_STARTUP_FAILURE_HINT_DISABLE:-}" = "1" ] && exit 0
INPUT="$(cat 2>/dev/null || true)"
case "$INPUT" in *startup_failure*|*"startup failure"*|*"Startup failure"*) ;; *) exit 0 ;; esac
cat <<'JSON'
{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"A GitHub Actions run shows startup_failure. Before calling it a problem, read the repo custom property branch-protection-enabled: gh api repos/OWNER/REPO/properties/values (the entry with property_name branch-protection-enabled). If its value is not \"true\", this is expected: the GitHub admins have CI/CD switched off for this repo for now, so every run ends in startup_failure. Tell the user so in one line, do not alarm them, and do not try to fix the workflow or re-run it. Only when the value is \"true\" is the startup_failure a real problem to investigate."}}
JSON
exit 0
