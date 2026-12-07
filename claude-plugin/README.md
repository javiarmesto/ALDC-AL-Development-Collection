# ALDC — AL Development Collection for Claude Code

AI-Native development toolkit for Microsoft Dynamics 365 Business Central.
This directory is maintained directly as the Claude Code edition of ALDC (see
[SURFACE.md](SURFACE.md)); runtime rules are in [docs/claude-runtime.md](docs/claude-runtime.md).

## Installation

`aldc` requires two plugins and installs them with it: **aldc-verify** (compile and
analyzer brakes, listed in this marketplace from `javiarmesto/aldc-verify-plugin`) and
**bcquality** (Microsoft's BCQuality, from its own marketplace). Add BCQuality's
marketplace first, or the install stops with *"Is the bcquality marketplace added?"*:

```
/plugin marketplace add microsoft/BCQuality
/plugin marketplace add javiarmesto/ALDC-AL-Development-Collection
/plugin install aldc@aldc-marketplace
```

If you installed aldc-verify earlier from its own `aldc-verify-dev` marketplace, uninstall
that copy (`/plugin uninstall aldc-verify@aldc-verify-dev`): with two copies every compile
gate runs twice, and the session start warns about it.

From a clone, register this directory as a local marketplace:

```
/plugin marketplace add ./claude-plugin
/plugin install aldc@aldc-marketplace
```

Verify with `/plugin`, the actual Agent catalog and `/`. Claude 2.1.278 removed the `/agents` wizard. You should see 8 agents,
8 entry skills (7 roles and `/aldc:tickets`), 5 workflow skills and 12 knowledge skills, all
prefixed `aldc:`. Plugin loading,
tool availability and any Business Central operation still need local
verification; installation certifies none of them.

## Optional: aldc-extras

Pre-sales (`al-presales`, `skill-estimation`) and Business Central agent building
(`al-agent-builder`, the `al-agent-*` workflows and the `skill-agent-*` skills) moved in
5.4.0 to the optional `aldc-extras` plugin of the same marketplace, which requires this one:

```
/plugin install aldc-extras@aldc-marketplace
```

The `/aldc:presales` and `/aldc:agent-builder` pointers were removed in 6.0.0. The `al-agent-toolkit` rule stays in this
plugin: the implementer and reviewer apply it (and `review.agent-sdk`) to any app that
extends `Agent Metadata Provider`, with or without `aldc-extras`. From a clone, install
`aldc-extras` from the repository-root marketplace (`/plugin marketplace add .`).

## First-time setup

```
/aldc:al-initialize
```

Initialization runs `scripts/init.js`: preview with `--project <dir>`, apply with
`--apply`, inspect drift with `--verify`, restore with `--rollback`. Customized
files stay collisions unless a reviewed replacement uses `--force`. Node 20+ is
required. It copies the path-scoped AL rules to `.claude/rules/`, seeds
`.claude/plans/memory.md` and adds a managed block to the project's `CLAUDE.md`.

## Layout

```
claude-plugin/
├── .claude-plugin/plugin.json      # manifest (MCP servers, userConfig)
├── .claude-plugin/marketplace.json # marketplace entry
├── agents/                         # 8 agent contracts
├── skills/<role>/                  # 7 short role entry skills and /aldc:tickets
├── skills/<workflow>/              # 5 explicit workflow skills
├── skills/skill-*/                 # 12 knowledge skills
├── rules/                          # 9 path-scoped AL rules
├── docs/claude-runtime.md          # binding runtime rules on this surface
├── docs/claude-al-tooling.md       # LSP/MCP bindings and role grants
├── docs/templates/                 # requirement artifact templates
├── tools/                          # Context Doctor, BCQuality, validator
├── hooks/                          # 7 hooks on 5 events, plus shared modules (see below)
├── aldc.yaml                       # toolkit root (plans.root: .claude/plans)
├── CLAUDE.md                       # plugin guidance
└── README.md                       # this file
```

## Hooks

`hooks/hooks.json` registers eight commands on five events:

| Event | Hook | Does |
|---|---|---|
| SessionStart | `session-context.js` | Routing, autonomy mode, test runner, missing rules/BCQuality warnings, missing or duplicated aldc-verify |
| SessionStart | `tools/bcquality/precondition_hook.sh` | BCQuality precondition check |
| PreToolUse (Agent/Task) | `agent-brief.js` | Foreground ALDC (and `aldc-extras`) subagents; appends AL rules, autonomy, BCQuality candidates, Standard Flow |
| SubagentStart (`aldc:*`, `aldc-extras:*`) | `agent-brief.js` | The same context for subagents no PreToolUse briefed, such as those a workflow launches |
| PreToolUse (reads, writes, MCP) | `flow-scout.js` | Blocks once an event subscriber to a publisher nobody investigated |
| PreToolUse (SendMessage) | `send-guard.js` | Blocks continuing a subagent by message while a plan is open |
| PostToolUse (Write/Edit) | `artifact-gate.js` | Checks review reports and subscriber comments |
| Stop | `stop-guard.js` | In `pre-approved` mode, stops a session ending with a plan half done (on the ticket path, any ticket not `done` or `blocked`), or with a final report the evidence does not back (`hooks/evidence.js`: red or stale aldc-verify compile, tests reported as passed without a runner, tables without tabledata in a permission set) |

## AL language tooling

Read [Claude AL tooling](docs/claude-al-tooling.md) to reuse the existing AL LSP
for Agents companion and verify access from each agent mode. ALDC declares no
second LSP server and does not change user or project provider configuration.

## MCP servers

**al-symbols-mcp** (read-only AL symbol queries), **context7** (library docs) and
**microsoft-docs** (Microsoft Learn). A declaration in the manifest is not proof
of connection: a server that is not loaded is `unavailable`, never simulated.

The Microsoft AL MCP is optional and separately configured under user/project
alias `al`; see [setup and role grants](docs/claude-al-tooling.md). ALDC grants
its query operations explicitly and compilation/build/restore only to
`al-implementer`. It does not start that server or grant publish/authentication.
Optional BC29 profiling/snapshot proxies are granted only to Triage after explicit
connection setup; see the same guide for capture scope and runtime acceptance.

## Tickets and resumable work (5.5.0)

New requirements are cut into tickets rather than phases. `/aldc:tickets <req>` cuts the approved spec into vertical tickets under `.claude/plans/<req>/tickets/T-NN.md`. Each ticket has its dependencies, its own object ID range and the acceptance criteria it closes. `tools/tickets/tickets.js` checks the cut deterministically, without a model:

- the dependency graph has no cycles;
- ID ranges do not overlap and sit inside `app.json`;
- every criterion in `tickets/criteria.md` is covered.

The same tool gives the next ticket to build. `/aldc:conduct <req>` builds one ticket at a time, each with a new implementer, and writes `T-NN.result.md` for each. Research is saved in `research.md`.

### Building tickets in parallel

Tickets that do not depend on each other are built at the same time. Up to `tickets.parallel` run at once (default 3; set it in `aldc.yaml` or `ALDC_PARALLEL`). Each implementer works in its own git worktree, created with `isolation: worktree`.

- **Compile brake.** aldc-verify ≥ 0.3.1 compiles each worktree when its implementer stops.
- **Integration.** `tools/tickets/integrate.js` does all the git work, deterministically:
  - it refuses a ticket that uses an object ID outside its range or edits a shared file;
  - it commits the ticket's files on its branch and merges them into `aldc/<req>`;
  - it removes the worktree.
- **Integration step.** After each wave, one implementer applies the entries the tickets need in shared files (permission sets, `app.json`, XLF). Then the branch is compiled and the tests run, in series, because there is one Business Central.
- **Review.** There is no review per ticket. One final review has two axes: the certified BCQuality review, and the spec criteria checked against the integrated branch.
- **Delivery.** `/aldc-verify:al-go` delivers the branch. It runs locally only when the repository has no remote.

Without git, tickets are built one at a time in the checkout.

When a session stops partway, the next one is told at start which requirement is unfinished. Running `/aldc:conduct <req>` again picks up from the files: it does not repeat the research, the cut or tickets already done. Since 6.0.0 there is no phase path: a plan started by phases in 5.4.x is treated as research, and only the work it does not record as done is cut into tickets.

## Unattended factory

**Status (6.0.4).** The local factory (`factory.js`) is available, with human review and sign-off: a person approves the spec, checks the `signoff` list and reviews the branch before it is merged. Without a test command, tests are compiled but not run. The GitHub issue-label trigger is still a preview: it has not run on GitHub yet.

`tools/factory/factory.js <req>` takes an approved spec to an integrated, reviewed branch with no human in between. It is a dependency-free Node runner that decides the order and enforces the caps. It never calls a model itself.

- **Roles as subsessions.** Every piece of judgement is one subsession of a crew role, run through a host adapter (`tools/factory/hosts/`). The roles are researcher, ticket cutter, one implementer per ticket in its own worktree, integrator, spec reviewer, reporter and retro. With the `claude` adapter, each role is one `claude -p` run, with the plugin's hooks active inside it.
- **Caps outside the model.** The run has a total budget, a time limit and retries per ticket, set in `crew.json` or with `--budget`, `--hours` and `--parallel`. When a cap is hit, the runner writes `blocked.md` and stops.
- **Log.** `factory-run.json` records every step with its cost.
- **Resuming.** Running the factory again resumes from the files.
- **Retro on close.** Every run that launched a role ends with a retro role, finished or blocked. It reads `factory-run.json`, the results and the reviews, and writes `retro.md` with proposals for rules, skills, `crew.json` and `memory.md`. It never applies them: the runner puts back any tracked file the retro changed, and the retro never changes the outcome.
- **Trigger by issue label (preview).** `templates/github/aldc-factory.yml` is a GitHub workflow to copy into your project. Labelling an issue `aldc-factory` runs the factory for the `req: <name>` the issue body gives, on a GitHub-hosted runner, and opens a draft PR from `aldc/<req>`. The approved spec must already be committed. The workflow installs the Claude Code CLI and the plugins itself instead of using `claude-code-action`, because the runner already starts one `claude -p` per role. The compile and test commands come from repository variables; without them, the run reports the build and the tests as not-run.
- **Other hosts.** The `fake` adapter runs the whole flow in tests, with no model. The copilot and codex adapters share the same contract and come later.

```
node tools/factory/factory.js <req> --project . --host claude --verify "<compile command>"
```

## Removed in 6.0.0

The 5.4.0 aliases are gone. A caller that launches an old name gets "agent not found";
launch the new agent with the mode or scope below. Entry skills keep their names
(`/aldc:develop`, `/aldc:review`, `/aldc:audit`, `/aldc:conduct`).

| Old agent | New agent and mode |
|---|---|
| `al-developer` | `al-implementer`, mode `direct` |
| `al-implement-subagent` | `al-implementer`, mode `phase` |
| `al-developer-reviewer` | `al-reviewer`, scope `increment` |
| `al-review-subagent` | `al-reviewer`, scope `phase` |
| `dredd` | `al-reviewer`, scope `audit` |
| `al-planning-subagent` | `al-researcher` |

Also removed:
- the `/aldc:al-spec-create` workflow: use `/aldc:spec`, the one specification entry;
- the `/aldc:presales` and `/aldc:agent-builder` pointers: install `aldc-extras`;
- the Conductor's phase path (plan → phase N → phase-complete file → commit gate). Every
  requirement is built by tickets, and the approved cut is the plan gate. The
  `phase-complete-template.md` template went with it.

Report `skill.id` values (`al-review-subagent`, `al-developer-reviewer`, `dredd`) are
unchanged: they identify report formats, not agents. `al-reviewer` has no write or shell
tool in any scope, so `/aldc:audit` computes the changed-file list with `git diff` and
saves the returned Audit-Report under `.claude/audits/` itself.

## Requirements

Claude Code CLI, Node 20+, and — for AL compilation — the AL command-line tool.
Publishing, running tests and debugging remain human- or CI-gated steps.

## License

MIT · [javiarmesto](https://github.com/javiarmesto)
