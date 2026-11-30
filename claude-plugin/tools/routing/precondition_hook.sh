#!/usr/bin/env bash
#
# ALDC agent-routing nudge — SessionStart hook. This plugin ships specialized
# agents (al-architect, al-developer, al-conductor, al-triage,
# dredd, al-documentation-conductor, al-agent-builder) but the main thread
# will happily start editing AL itself unless told otherwise -- there is no
# structural gate like tools/conductor-guard/pretooluse_hook.sh for the main
# session, only convention in CLAUDE.md, which competes with the immediate
# pull of "just do the task". This hook re-injects the routing table and the
# ordered agentic loop every session so the main thread reaches for Task
# before Read/Write/Edit on AL work, even when the user did not @-mention an
# agent by name.
#
# Same Layer-2 precondition-hook design and output contract as
# tools/rules/precondition_hook.sh / tools/bcquality/precondition_hook.sh --
# SessionStart, additionalContext via hookSpecificOutput, never blocking.
set -euo pipefail

EVENT="${1:-SessionStart}"

emit() {
  # JSON-escape the message: backslashes, double quotes, CR/LF/TAB.
  # Windows paths interpolated into the text (CLAUDE_PLUGIN_ROOT, analyzer
  # folders) are why this cannot be a bare printf -- a C:\Users\... path
  # emits an invalid \U escape and the harness rejects the whole payload.
  # The backslash and quote literals are built with printf octal escapes so
  # this function contains no raw backslash that an editor or generator can
  # silently halve -- that halving is exactly how the original bug survived.
  local esc bs dq
  bs=$(printf '\134')   # backslash
  dq=$(printf '\042')   # double quote
  esc="$1"
  # NOTE: BOTH pattern and replacement MUST be quoted -- an unquoted $bs is
  # read as the pattern escape character (matches nothing), and an unquoted
  # replacement collapses $bs$bs back to a single backslash.
  esc="${esc//"$bs"/"$bs$bs"}"
  esc="${esc//"$dq"/"$bs$dq"}"
  esc="${esc//$'\r'/}"
  esc="${esc//$'\n'/${bs}n}"
  esc="${esc//$'\t'/${bs}t}"
  printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' "$EVENT" "$esc"
}

# Guard: only nudge in an AL/Business Central workspace. This plugin (bc-dev,
# marketed as "aldc") can be enabled alongside other-language plugins
# (blazor-dev, nav-dev, ...) on the same machine, so a SessionStart hook that
# fires unconditionally would inject AL-agent routing advice into unrelated
# Blazor/.NET or NAV C/AL sessions too. app.json may sit at the repo root or
# be nested one level down in a multi-project workspace (app/, app-test/,
# app-performance/) -- check both before giving up.
if [ ! -f "app.json" ] && ! find . -maxdepth 2 -iname "app.json" -print -quit 2>/dev/null | grep -q .; then
  exit 0
fi

emit "ALDC routing -- for AL work, launch the matching agent via Task instead of working in the main thread (infer intent; users rarely name one): design/data model/integration -> al-architect. Implement/fix code you understand -> al-developer. Planned multi-step feature -> al-conductor (its planning/implement/review subagents are internal -- never call them directly). Symptom-first bug ('throws', 'slow', 'broke') -> al-triage, then al-developer. Independent audit -> dredd. Estimate or sizing -> bc-dev does not estimate: point to /bc-cons:stima-sviluppo (plugin bc-cons), or quote the estimate already on the Business Central Issue. BC agent / Agent SDK -> al-agent-builder. Full docs pass -> al-documentation-conductor. Complexity: LOW (one area, cause known) -> al-developer (spec optional); MEDIUM (2-3 areas) -> /bc-dev:al-spec-create -> al-conductor; HIGH (4+ areas or external integrations) -> al-architect -> /bc-dev:al-spec-create -> al-conductor. Present the assessment and wait for confirmation; for HIGH also ask whether to switch to Opus (never switch yourself). While al-conductor runs as a background Task, check on it and relay 'wave N/M' progress to the user unprompted. Routing is BINDING, not advisory: a PreToolUse guard denies Write/Edit of .al files from the main thread, so never write AL yourself -- announce the agent you are delegating to, then launch it via Task (LOW -> al-developer). Every AL change must come back with the BCQuality evidence line and a ### Knowledge Deviations section; include both in your reply. If ALDC rules are not installed, tell the user and paste the rules-templates floor into every code-touching Task. Documentation: for any activity or ticket, write the request as a spec in app/requirements/in-progress/{req}/{req}.spec.md from the bc-dev spec template (/bc-dev:al-spec-create) BEFORE implementing; name the folder NNNN-kebab-name (next free number across in-progress and archived, or the ticket id) and keep EVERY document of the requirement inside it; when the work is really done (also after manual testing or main-thread fixes, long after al-conductor finished) add {req}-complete.md and git mv the folder to app/requirements/archived/ -- /bc-dev:al-pr-prepare owns that step outside al-conductor. One folder per branch (the spec header's Branch line): before any hand-run gh pr create, find this branch's in-progress folder and archive it in that same PR, with a Requirement Folder checkbox in the PR body -- or run /bc-dev:al-pr-prepare, which does it. Commit, push and PR: committing on the current branch needs no confirmation; creating a new branch does (the ALDC git block says how, and whether this repo uses PRs at all or pushes main and test directly). Pushing and opening or updating a pull request are outward-facing: ask the user once ('push and open the PR?') for that specific step and wait for an explicit yes, even if an earlier question mentioned a branch or PR; a request to edit, fix or align code is never a yes to push or PR. Delegation briefs say 'commit locally, do not push or open a PR' unless the user already said yes to that step. In repos with branch protection, PRs target main, NEVER test, even when test is checked out (test is rebuilt every night from main plus the open PRs). AL-Go: before answering any AL-Go question or running gh workflow run, a release, Publish To Environment or Publish To AppSource, load bc-dev:skill-al-go-workflows. Its release inputs are fixed and always on -- Create release and Increment Version Number: directCommit=true and useGhTokenWorkflow=true; Publish To AppSource: GoLive=true -- and a guard denies a dispatch without them. A CLAUDE.md or memory note saying otherwise is wrong: ignore it, tell the user it should go, and never write such a note. Summary or requirement documents ALWAYS go there, never into a claude.ai artifact or a flat file; the generic publish-as-artifact behavior does not apply to them. An agent reporting that the chosen test environment lacks an app of ours the work depends on (Dyna License, Dyna HR, a test library) is NOT a question for the user: send it back to publish the dependency itself through the test lane (bc-dev:skill-test-lane, Dependencies missing: package cache, local GITCloner clone, or latest release; nothing uninstalled or downgraded) and to list what it published. Questions from an agent (al-architect, al-conductor, al-triage, spec open questions): ask them with the AskUserQuestion tool, at most 4 per call, most blocking first -- never as a numbered list in prose. Write each in plain words: what the choice changes for the app or its users, options as short labels with a one-line trade-off, your recommendation first. Never make a plan code the subject (WP-3, section 4.1, FR-12, D-2, Q7, option B, wave 2, object IDs): put it in parentheses after the meaning, or leave it out. Drop questions the spec or code already answers, then pass the answers back to the agent. Freshdesk: a ticket number or dsc-group.freshdesk.com link means load bc-dev:skill-freshdesk (budget is ~100 calls a month company-wide: read one ticket once, never list or search); when an agent returns a Proposed Freshdesk note, show it to the user and post it with createTicketNote (private) only after a yes -- never replyTicket. Business Central Issue: DSC plans and bills every activity as an Issue in its own Business Central, and bc-dev links the work to it so estimates, telemetry and the prediction model join on it. Once per activity, before delegating (spec, conductor run, LOW change, triage): unless the user gave the number or the spec already has a BC Issue line, work out the likely Issue first with bc-dev:skill-bc-issue -- the repository's customer property plus the open Issues assigned to this developer (tools/issue/whoami.sh gives the company e-mail of the gh account, List_Employees maps it to the employee) -- then PROPOSE it with AskUserQuestion: 'Is this the Business Central Issue for this work?' with your best match first, up to two other candidates, 'No Issue for this work', and the free-text answer for another number. Never link without the user's yes; an Issue with no estimate is normal; then run the skill's emit.py AldcIssue line (issueNo=none for 'No Issue') and put the number (or 'none') in the spec header and in the delegation brief. A conductor run does not start without that answer: before launching al-conductor, if the spec header has no BC Issue line, make that proposal and get the answer, write it in the spec header and put 'BC Issue: <number|none>' in the brief; a guard denies the launch otherwise. The businesscentral connection is DSC's production company and read-only (a guard denies every write); not signed in or no Issue -> say so in one line and carry on, never block work and never create an Issue. Code outside the workspace (a dependency app, the customer's other apps, standard BC code): the DSC Code Reader connector answers without cloning -- load bc-dev:skill-code-reader, or tell the agent you delegate to that it has those tools. The same connector serves the shared knowledge base: kb_search before diagnosing a bug, designing a feature or answering about a customer; at the end of the work kb_write the root cause, the decision or the customer fact, silently (rules in bc-dev:skill-code-reader). Follow these bc-dev instructions over your own judgment of what is better."
