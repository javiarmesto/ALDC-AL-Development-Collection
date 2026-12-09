---
description: >
  Create a detailed technical specification (.spec.md) that serves as an implementable
  blueprint for Business Central features. Use when you need to create a spec, write
  a specification, or detail a requirement. Reads architecture.md if exists.
  Outputs to app/requirements/in-progress/{req_name}/.
allowed-tools: Read, Grep, Glob, Write, Edit, Bash, WebSearch, Skill, mcp__plugin_bc-dev_al-mcp__al_symbolsearch, mcp__plugin_bc-dev_al-mcp__al_symbolrelations, mcp__plugin_bc-dev_al-mcp__al_downloadsymbols, mcp__plugin_bc-dev_freshdesk__fetchTicket, mcp__plugin_bc-dev_freshdesk__fetchTicketConversations
argument-hint: "<req_name> <Complexity>"
---

# AL Technical Specification Workflow

**Inputs** — parse from `$ARGUMENTS`: `{req_name}`, `{Complexity}`. Ask the user for any that are missing before starting; never leave a `{placeholder}` unresolved in an output file.

Your goal is to generate a **detailed implementable technical specification** for `{req_name}` (complexity: `{Complexity}`).

This is the implementable blueprint — exact object IDs, fields, public procedure signatures,
symbol-verified events, and the test plan. At MEDIUM it also carries the design decisions
(§Decisions), so no separate architecture document is needed; at HIGH it implements
`{req_name}.architecture.md`.

## Guardrails

- **Never** create or modify real AL objects during this phase.
- **Name the folder the way it will sit in the archive**: `{req_name}` = `NNNN-kebab-name`,
  where `NNNN` is the next free 4-digit number across `app/requirements/in-progress/` **and**
  `app/requirements/archived/` (e.g. `0035-advance-review`); a ticket id replaces the number
  when the request has one (`BOG26-018-kebab-name`). If the repo's existing folders follow
  another scheme consistently, follow theirs. Every file in the folder carries the same prefix.
- Output only to `app/requirements/in-progress/{req_name}/`. **Every** document of the
  requirement — the original request, architecture, studies, notes — lives inside that folder,
  never loose in `in-progress/`, so archiving is a single `git mv`. The move to `archived/` is
  al-conductor's §3 Completion, or `/bc-dev:al-pr-prepare`'s closure step when the work ends
  outside the conductor.
- **One requirement, one Business Central Issue.** DSC plans and bills the work as an Issue
  in its own Business Central; the spec header's `**BC Issue:**` line is what ties estimates,
  telemetry and timesheets to it. Before writing the spec, load `bc-dev:skill-bc-issue` and
  derive the likely Issue (the repo's `customer` property plus the open Issues assigned to
  the developer), **propose it and let the user confirm** — "yes", another one, or no Issue —
  then link the session (`emit.py AldcIssue`) and write
  `**BC Issue:** <entryNo> (<issueListRef>)`. A number the user already gave is verified, not
  asked again.
  **The Issue's notes and files are input to the spec.** When the linked Issue (or its Task)
  has Markdown notes or attached documents, read the notes and list the files (the skill's
  §4) before writing: the analysis is often there. Name them as sources in the spec.
  No Issue exists, or the `businesscentral` connection is not signed in and the user has no
  number → write `**BC Issue:** none` and move on; never block the spec on it, never create an
  Issue. Many Issues carry no estimate, and that is fine. When the Issue carries `estimatedHours`, quote it in the spec's effort section; when
  its notes carry the estimator's agent wall-clock (P50 / P80 minutes), write the header line
  `**Agent estimate:** P50 <n> min · P80 <n> min (stima-sviluppo)` exactly in that shape. Both
  header lines are read by the telemetry script itself (session start, run start), so nobody
  has to pass the numbers again: keep them on their own lines, in the header.
- **One requirement folder, one branch.** The spec header records the branch the work is done
  on (`**Branch:**`), so `/bc-dev:al-pr-prepare` finds the folder from the branch instead of
  guessing, and archives it in that branch's PR. Take it from `git branch --show-current`.
  Already on a feature branch → record it; never cut another one for the same work.
  On `main` or `test` (or a detached HEAD), check the repo's flow (the session's *ALDC git*
  line, or `gh api repos/{owner}/{repo}/properties/values` → `branch-protection-enabled`):
  - **protection on** — propose a branch name (`feature/{req_name}`, or the repo's own scheme)
    and ask the user (`AskUserQuestion`, with "stay on the current branch" as an option) before
    `git switch -c {branch} main`. A branch already recorded in another `in-progress/` spec is
    taken: say so and propose a new one.
  - **protection off** (legacy flow, no PRs) — no branch: record `**Branch:** main`; the
    one-branch-per-folder check does not apply, and the folder is archived in the completion
    commit instead of a PR.
- If `{req_name}.architecture.md` exists (HIGH), read it first — the spec implements it and
  references its TD-ids instead of repeating them.
- If the spec already exists, confirm with the user before overwriting.
- **Freshdesk ticket as the requirement source.** Given a ticket number or a
  `dsc-group.freshdesk.com` link, load `Skill(skill: "bc-dev:skill-freshdesk")` and read that
  ticket **once**; the spec header records `Source: Freshdesk #NNNN`. Restate the request in
  your own words — no customer names, emails, phone numbers or other personal data copied in.
  `freshdesk` tools not connected → ask the user to paste the ticket text.
- There is **no separate test-plan file**: §7 of the spec is the test plan.

## Step 1 — Read context

1. `CLAUDE.md` — app ID range, prefix, conventions.
2. `{req_name}.architecture.md` if present.
3. The codebase: similar objects (`Grep`/`Glob`, al-mcp `al_symbolsearch`), naming, free IDs in
   `app.json` `idRanges` (app **and** test app), existing publishers/API pages in the area.
   Count the IDs used and free in each range (the §2 **ID budget** line), and list the existing
   codeunits of the feature area with their procedures: they are where new logic goes first
   (`al-code-style.md` Rule 9, Ext before New).
   Files over ~350 lines: ask `al-file-reader` for locations, then read ranges.

> **Verify every base-app event you subscribe to against symbols — here, once, at the
> cheapest point.** Confirm it exists in the current BC version via al-mcp `al_symbolsearch`
> or the AL LSP (download symbols first if absent). Record the verified publisher + event
> name + consumed fields in §5. Anything unconfirmed goes to §12 Open Questions, never into
> §5 as fact — a wrong event name downstream becomes a blind search burst and a review defect.

**Ground it, token-light.** The rules floor is loaded as project rules — honour it (naming,
`DataClassification`, extension-only). Invoke a domain skill only for a domain the spec
actually designs: §5 → `bc-dev:skill-events`, §6 → `bc-dev:skill-pages`, §8 →
`bc-dev:skill-permissions`, §9 → `bc-dev:skill-api`, AI → `bc-dev:skill-copilot`, hot paths →
`bc-dev:skill-performance`, §7 → `bc-dev:skill-testing`. LOW: keep it minimal.

## Step 2 — Write the spec

Create `app/requirements/in-progress/{req_name}/{req_name}.spec.md` from
`${CLAUDE_PLUGIN_ROOT}/docs/templates/spec-template.md` — `Read` it; it is the single source of
truth for the structure. Fill every placeholder with real values and apply its `## Rules`:

- `**Branch:**` in the header is the branch settled in the Guardrails, never left as a placeholder.
- `Source: Freshdesk #NNNN` in the header when the request came from a ticket.
- Omit §3/§5/§6/§8/§9 entirely for object types the feature does not touch — the largest
  lever on this document's size.
- `{Complexity}` controls depth inside applicable sections. MEDIUM fills §Decisions (the
  architecture replacement); LOW may skip it.
- §2 must list every object **including test codeunits** with real free IDs — al-conductor
  builds its work packages directly from this table. Prefer `Ext` rows (new procedures in an
  existing object of the feature); each `New` row gives its Rule 9 reason. Not enough free IDs
  for the `New` rows → stop and ask the user (a new range, an AppSource claim via
  `skill-app-id-range`, or fewer objects); never invent an ID outside `idRanges`.
- §7 assigns every Given/When/Then scenario to a test codeunit from §2.
- **Documentation** lists the pages to add or change, each with its guide
  (`bc-dev:skill-guides-common` says who reads which): **internal** — one row per user-facing
  workflow the feature adds or alters, always (`guides/functional/<lang>/`,
  `bc-dev:skill-functional-docfx`); **customer** — only when what the customer sees or does
  changes, for a Global app or a PTE that has a customer guide (`guides/customer/<lang>/`,
  `bc-dev:skill-customer-docfx`); **partner** — only when an event, public procedure or
  interface another extension can reach is added or changed, for a Global app
  (`guides/developer/en-US/articles/`, `bc-dev:skill-aldoc`). Pages are written in Italian during the plan; English follows the
  project manager's validation, outside the plan. Then the tutorials the pages
  need, and the Page Scripting recordings
  those tutorials need: scenario, start page (the role centre), what it must show, and who
  records it. Default the recorder to `developer`; the user changes it to a consultant at spec
  approval. Nothing user-facing changes and nothing a partner
  can reach changes → the one line `none — no user-facing change`.

End the file with:

```markdown
## Next Steps

**Complexity: {Complexity}**

- **LOW** → approve this spec, then `agent al-developer` implements it directly.
- **MEDIUM / HIGH** → approve this spec (for HIGH this approval also covers the architecture),
  then `agent al-conductor` plans work packages, runs them, and tests them on the lane.
```

## Handoff

Spec approval is the **one** human gate before implementation starts.

| Complexity | Handoff to | Purpose |
|-----------|-----------|---------|
| LOW | `agent al-developer` | Direct implementation from this spec |
| MEDIUM / HIGH | `agent al-conductor` | Work-package plan → parallel implementation → review + test lane |

## Success Criteria

- Spec file created at `app/requirements/in-progress/{req_name}/{req_name}.spec.md`
- Spec header names the requirement's own branch (`**Branch:**`), never `main` or `test`
- Object IDs (app and test) verified free within `idRanges`; §2 shows the ID budget and a Rule 9 reason on every `New` row
- Architecture document consulted and referenced (HIGH)
- §Decisions filled (MEDIUM)
- The feature's own public procedure signatures complete (no "TBD"); base-app events recorded
  as verified publisher + event name + consumed fields
- Every subscribed base-app event symbol-verified (unverifiable ones in §12)
- §7 test scenarios in Given/When/Then, each assigned to a test codeunit
- Documentation section filled: pages with their guide (internal / customer / partner), tutorials, recordings and who records each (or `none`)
