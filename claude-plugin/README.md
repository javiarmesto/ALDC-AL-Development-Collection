# ALDC — AL Development Collection for Claude Code

AI-Native Development toolkit for Microsoft Dynamics 365 Business Central.

## Installation

### From the DSC marketplace (recommended)

```
/plugin marketplace add DSC-Group-Srl/dscgroup-bc-nav-agentic-dev
/plugin install bc-dev
```

### Local development / testing

From a clone of the source repo ([`DSC-Group-Srl/ALDC-AL-Development-Collection`](https://github.com/DSC-Group-Srl/ALDC-AL-Development-Collection)),
register this directory as a local marketplace:

```
/plugin marketplace add ./claude-plugin
/plugin install bc-dev
```

Verify registration:

```
/plugin
/agents
/
```

You should see the user-facing agents (`al-architect`, `al-conductor`, `al-developer`, `al-agent-builder`, `al-documentation-conductor`, plus the on-demand `al-triage`/`dredd`) and 12 slash commands prefixed with `/bc-dev:`.

## First-Time Setup

After installing the plugin, initialize your project:

```
/bc-dev:al-initialize
```

This will:
1. Copy path-scoped AL rules to your project's `.claude/rules/`
2. Generate a `CLAUDE.md` for your project
3. Set up VS Code workspace configuration
4. Configure launch.json for debugging

## Agents

| Agent | Command | Purpose |
|-------|---------|---------|
| AL Architect | `agent "aldc:al-architect"` | Solution design, data modeling, integration strategy |
| AL Conductor | `agent "aldc:al-conductor"` | TDD orchestration: plan, implement, review, commit |
| AL Developer | `agent "aldc:al-developer"` | Tactical implementation, debugging, code generation |
| Agent Builder | `agent "aldc:al-agent-builder"` | Create custom agents for BC AI Development Toolkit |
| AL Documentation Conductor | `agent "aldc:al-documentation-conductor"` | Full app documentation on demand, one guide per reader: internal guide for DSC consultants, customer guide for customers and AppSource, partner guide (or PTE internals), optional client DAF/MAN docx. Four steps with two PM gates: pre-analysis, content proposal, Italian drafts, then Italian + English (needs the `dsc-docs` plugin for the DSC template) |

### Agent Routing

```
New feature (MEDIUM/HIGH)?  -> aldc:al-architect -> /bc-dev:al-spec-create -> aldc:al-conductor
New feature (LOW)?          -> /bc-dev:al-spec-create -> aldc:al-developer
Bug fix / debugging?        -> aldc:al-developer
Architecture review?        -> aldc:al-architect
Full TDD cycle?             -> aldc:al-conductor
Project estimation?         -> /bc-cons:stima-sviluppo (plugin bc-cons; bc-dev does not estimate)
```

## Workflows (Slash Commands)

Invoked explicitly from the chat input. Implemented as plugin slash commands under `commands/`.

| Workflow | Command | Purpose |
|----------|---------|---------|
| Spec Create | `/bc-dev:al-spec-create` | Create functional-technical specifications |
| Build | `/bc-dev:al-build` | Build, package, deploy extensions |
| PR Prepare | `/bc-dev:al-pr-prepare` | Prepare pull requests with validation |
| Memory Create | `/bc-dev:al-memory-create` | Prune and recreate the project CLAUDE.md (decisions move to `app/requirements/memory.md`) |
| Context Create | `/bc-dev:al-context-create` | Generate project context for AI |
| Initialize | `/bc-dev:al-initialize` | Full environment and workspace setup |
| Agent Create | `/bc-dev:al-agent-create` | Create a coded BC agent (Agent SDK) |
| Agent Task | `/bc-dev:al-agent-task` | Generate agent task integration code |
| Agent Test | `/bc-dev:al-agent-test` | Generate test codeunits for agents |
| Agent Instructions | `/bc-dev:al-agent-instructions-create` | Generate agent NL instructions |
| Docs Capture | `/bc-dev:al-docs-capture` | Capture and review the functional guide's tutorial screenshots from Page Scripting recordings (bc-tutorial-kit) |
| Quality Metrics | `/bc-dev:al-metrics` | Report independence-ratio, deviation rate, undeclared deviations and prescribed-vs-cited |

## Knowledge Skills

Loaded automatically by agents when needed:

| Skill | Domain |
|-------|--------|
| `skill-api` | API pages, OData, REST |
| `skill-copilot` | AI features, PromptDialog |
| `skill-debug` | Debugging, snapshot debugging |
| `skill-events` | Event subscribers, publishers |
| `skill-pages` | Page types, FastTabs, actions |
| `skill-performance` | CPU profiling, FlowField optimization |
| `skill-permissions` | Permission sets, XLIFF, security |
| `skill-testing` | TDD, AL Test Toolkit |
| `skill-translate` | XLF translation, NAB AL Tools |
| `skill-migrate` | BC version migration |
| `skill-bc-issue` | Link the work to its Issue in DSC's Business Central; read the estimate, notes and attached files on it |
| `skill-app-id-range` | Claim the object ID range of an AppSource app from DSC's Product Ranges register |
| `skill-code-reader` | Source of other DSC apps and standard BC through the DSC Code Reader |
| `skill-freshdesk` | Freshdesk tickets as symptom/requirement source, private notes |

## BCQuality (optional, auto-managed)

`aldc:dredd`, `aldc:al-triage`, and the `al-conductor` review phase can back their findings with [BCQuality](https://github.com/microsoft/BCQuality), a citable BC knowledge base. It is **not** a per-project clone: a `SessionStart` hook (`tools/bcquality/precondition_hook.sh` / `.ps1`) auto-installs and refreshes **one shared cache at `~/.claude/bcquality`**, reused by every AL project on the machine — no `../bcquality` folder cluttering your repo, no manual install step.

- First session ever: the hook kicks off a background clone and the session runs the native A–G checklist meanwhile (nothing blocks).
- Later sessions: the hook re-uses the cache instantly, and refreshes it in the background at most once every 12h (override with `$BCQUALITY_UPDATE_INTERVAL_HOURS`).
- **Source and version live in [`tools/bcquality/bcquality.pin`](tools/bcquality/bcquality.pin)** — the single source of truth both hooks read. It ships pinned to a BCQuality **release tag**, so every machine consults the same corpus and a run is reproducible; a weekly workflow in the source repo opens a PR when a newer release lands, with the added/changed/removed knowledge files listed in the body. To consume a fork, change `url` there.
- Override the location with `$BCQUALITY_HOME`. A project that must pin differently from the rest of the estate can still override `url`/`ref`/`pinnedCommit` via an `aldc.yaml → external.bcquality` block (optional, advanced use only) — it wins over the shipped pin.
- Absent or offline is never a blocker — agents fall back to the native A–G checklist and say so.

## AL static analyzer (`tools/al-lint/`)

`dsc-al-lint` — DSC's deterministic analyzer for the BCQuality anti-patterns that can be decided from syntax (built in DSC's `dsc-code-reader`, shipped here as one ~1 MB bundle: `dsc-al-lint.mjs` + the brotli-compressed tree-sitter AL grammar + the web-tree-sitter runtime). Needs only Node.js >= 20, no `npm install`. Every rule id is a BCQuality article path at the release in `tools/bcquality/bcquality.pin`; `tools/al-lint/SOURCE` names the code-reader commit and the BCQuality commit it was built for, and `validate_evidence.py` fails when that commit drifts from the pin.

```bash
bash "${CLAUDE_PLUGIN_ROOT}/tools/al-lint/al-lint.sh" --root <repo> --changed-lines --base origin/main --format json
pwsh -File "${CLAUDE_PLUGIN_ROOT}/tools/al-lint/al-lint.ps1" --root <repo> --format json
bash "${CLAUDE_PLUGIN_ROOT}/tools/al-lint/al-lint.sh" --list-rules --format json
bash "${CLAUDE_PLUGIN_ROOT}/tools/al-lint/al-lint.sh" --version
```

`al-developer` runs it on its changed lines after compiling, `al-review-subagent` on the wave diff before its BCQuality consultation, `dredd` on its scope as a pre-pass. Findings are advisory: exit 0 with or without findings, 1 when it could not run, 2 on wrong arguments — an agent that gets 1 or 2 says so and goes on.

## Quality metrics (automatic)

A `SubagentStop` hook records what the BCQuality-guided flow actually produced, phase by
phase, and `/bc-dev:al-metrics` reports it.

Four numbers, each with a threshold that makes it actionable:

| | |
|---|---|
| **independence-ratio** | agent findings / total findings. Implementer and reviewer now draw on the same corpus, so the review can quietly stop being a measurement and become a consistency check. This is the only number that shows it happening — trending to zero means the review is agreeing, not measuring. |
| **deviation rate** | deviated / prescribed. Persistently high on the same article means that rule does not fit how we build: promote it to a `/custom/` override instead of deviating every phase. The report names the top offenders. |
| **undeclared deviations** | Must be zero. Non-zero means the worklist is not being read, and nothing else in the report can be trusted. |
| **cited vs prescribed** | How much the review still finds on its own in prescribed domains. High means the prescriptive pass is scoped too narrowly. |

**Why a hook and not OpenTelemetry.** Claude Code's built-in OTel exports tokens, cost and
tool decisions, and has no API for a plugin to emit its own metrics. These are semantic and
live in the subagents' final text; `SubagentStop` is the one hook that receives it.

**What is stored — and what is not.** Counts, verdicts, and BCQuality knowledge paths (public
Microsoft content). Never a message body, never customer AL, never a path inside the customer
repo, never the full cwd. Enforced in the parser and covered by its self-test
(`tools/metrics/test_parse.sh`), because these files travel.

Four lanes, three of them off until you turn them on:

- `$CLAUDE_PLUGIN_DATA/metrics/aldc-metrics.jsonl` — always; survives plugin updates.
- `<project>/.github/metrics/aldc-metrics.jsonl` — only if that directory exists. Create it to
  version metrics alongside the project.
- **Azure Application Insights — installs itself.** Each record becomes an `AldcPhase`
  custom event, numbers in `customMeasurements` and dimensions in `customDimensions`, so KQL
  can slice the four metrics by project, agent and verdict. The connection string ships with
  the plugin in `tools/metrics/appinsights.connection` — once DSC pastes it in and commits,
  every machine reports with zero per-machine setup, the same "one file, plugin sync carries
  it everywhere" pattern as `bcquality.pin`. `$APPLICATIONINSIGHTS_CONNECTION_STRING` still
  overrides it (point a test machine or CI run elsewhere), and
  `$ALDC_METRICS_APPINSIGHTS_DISABLE=1` opts a machine out entirely. No SDK — the public
  ingestion contract, spoken with stdlib `urllib` and `gzip`. Deployment template, KQL and an
  importable workbook: [`tools/metrics/azure/`](tools/metrics/azure/README.md).
- **Plugin version, tracked automatically.** A `SessionStart` heartbeat sends an
  `AldcHeartbeat` event the moment this machine's `bc-dev` version changes — an upgrade,
  reported as it happens — and otherwise once a day, so a machine that never upgrades still
  shows up as alive on its current version. This needs no review to have run: it answers
  "what does everyone actually have installed" on its own, on the same connection string as
  the metric events above.
- `$ALDC_METRICS_ENDPOINT` (+ optional `$ALDC_METRICS_TOKEN`) — a plain webhook, for anywhere
  that is not App Insights. No credential ships in the plugin; plain HTTP is refused.

Capture is best-effort and never blocks a session. It needs a python interpreter on `PATH`;
without one it logs the gap to `metrics/capture.log` rather than failing.

## Core Principles

- **Extension-only development** — Never modify base application objects
- **Human-in-the-Loop (HITL)** — Critical decisions require user confirmation
- **TDD / spec-driven** — Features follow: spec (with tests) -> plan (work packages) -> parallel implementation in waves -> review + test lane -> commit
- **Event-driven architecture** — Use integration events for extensibility
- **Skills Evidencing** — Agents declare which skills they loaded and patterns applied

## MCP Servers Included

- **al-mcp** — the official AL CLI's MCP server (`al launchmcpserver`): compile, build, download symbols, publish, run tests, and symbol/dependency queries
- **nab-al-tools** — [NAB AL Tools MCP server](https://github.com/jwikman/nab-al-tools/blob/main/extension/mcp-resources) (`npx @nabsolutions/nab-al-tools-mcp@next`, pre-release channel): full XLF translation workflow — create/refresh language files, retrieve and save translations, review states, keyword search, BC terminology glossary. See `skill-translate`. A `SessionStart` hook (`tools/nodejs/ensure-npx.sh`) checks `npx`/Node.js >= 20 is available and tries to install Node.js LTS if it's missing entirely — it never touches an existing Node install (e.g. a broken nvm/fnm setup), it just reports that case.
- **context7** — Library documentation lookup
- **microsoft-docs** — Microsoft Learn documentation search
- **freshdesk** — DSC's helpdesk (dsc-group.freshdesk.com), opt-in via your own `FRESHDESK_API_KEY`: read a ticket by number, post a confirmed private note. Tiny shared call budget, capped per session by `tools/freshdesk-guard/`. See `skill-freshdesk`.

## Plugin Structure

```
claude-plugin/
├── .claude-plugin/
│   ├── plugin.json        # Plugin manifest (name, version, MCP servers, hooks ref)
│   └── marketplace.json   # Marketplace entry (for local / remote distribution)
├── agents/                # user-facing agents (design, TDD conductor, dev, agent builder,
│                          #   docs conductor, triage, dredd) + internal subagents (TDD + docs)
├── commands/              # 12 slash commands (/bc-dev:*)
├── skills/                # 15 knowledge skills (auto-loaded by agents)
├── rules-templates/       # AL coding rules copied by /bc-dev:al-initialize
├── hooks/hooks.json       # one dispatcher per event: SessionStart preconditions (rules, BCQuality, AL CLI,
│                          #   Node/npx, python) and PreToolUse guards via tools/hooks/ and a PostToolUse wait guard; SessionEnd/SubagentStop metrics
├── .mcp.json              # MCP server config (al-mcp, nab-al-tools, freshdesk)
├── CLAUDE.md              # Plugin-level guidance loaded by Claude Code
└── README.md              # This file
```

## Requirements

- Claude Code CLI v1.0.0+
- Visual Studio Code with AL Language extension
- Business Central sandbox or on-premises environment

## License

MIT

## Author

[javiarmesto](https://github.com/javiarmesto)

<!-- test: sample edit to trigger bc-dev-upstream-drift.yml detection -->
