# ALDC metrics on Azure Application Insights

Enterprise aggregation for the four quality metrics. One Application Insights resource
receives one custom event per TDD phase from every developer machine, and KQL does the rest.

> **What is in this folder is everything that belongs in a repo.** The `az deployment` and
> the distribution of the connection string are yours to run — they need a subscription and
> credentials this repo does not and must not have.

## Why an event and not a metric

Every record lands in `customEvents` as `AldcPhase`, with numbers in `customMeasurements`
and dimensions in `customDimensions`. That means one row per phase, sliceable by project,
agent and verdict, and re-aggregatable after the fact — you can ask a question in six months
that nobody thought of today. Pre-aggregated `customMetrics` would have thrown the dimensions
away at write time, and these numbers are only interesting *sliced*: an independence-ratio
averaged across the whole company hides the one project where the review stopped measuring.

## How it gets there

```
al-review-subagent finishes
        │
        ▼  SubagentStop hook (last_assistant_message)
  parse_subagent.py ──▶ JSONL, always, in $CLAUDE_PLUGIN_DATA
        │
        └─▶ appinsights.py ──▶ POST gzip {IngestionEndpoint}/v2/track ──▶ customEvents
             (only when APPLICATIONINSIGHTS_CONNECTION_STRING is set)
```

No SDK: the ingestion contract is public and `appinsights.py` speaks it with `urllib` and
`gzip` from the standard library. Requiring `pip install azure-monitor-opentelemetry` on
every workstation to record four numbers is not a trade worth making, and a hook that fails
because a package is missing is worse than no telemetry.

The envelope shape was read out of Microsoft's own generated model in
`azure-monitor-opentelemetry-exporter`, not guessed — see the module docstring. Send failures
are logged and dropped: the local JSONL lanes already hold every record, so nothing is lost
and a hook is not the place for a retry queue.

## 1. Deploy

```bash
az group create -n rg-aldc-metrics-weu -l westeurope
az deployment group create -g rg-aldc-metrics-weu -f main.bicep -p environment=prod
```

[`main.bicep`](main.bicep) creates a Log Analytics workspace and a workspace-based
Application Insights component. Two settings worth knowing about:

- **`dailyQuotaGb` (default 1)** — a hard ingestion cap, so a runaway loop cannot produce a
  bill. A phase record is well under 1 KB; realistic volume for a consultancy is a few MB a
  month, so the cap will never be reached in normal use and exists purely as a stop.
- **`SamplingPercentage: 100`** — never sample. The point is counting every phase, and at
  this volume sampling would only add error.

## 2. Activate it for the whole estate — one file, one commit

```bash
az monitor app-insights component show \
  -g rg-aldc-metrics-weu -a appi-aldc-metrics-prod-weu --query connectionString -o tsv
```

Paste that value into [`../appinsights.connection`](../appinsights.connection), uncommenting
the `connectionString=` line, and commit. **This is what makes it install itself**: the file
ships with the plugin, so the next sync (the daily marketplace sync, or whoever pulls the
next `bc-dev` release) carries it to every machine with zero per-developer setup — the same
"one file the plugin carries" pattern as `tools/bcquality/bcquality.pin`, for a write key
instead of a knowledge-base pin.

**On treating it as a secret.** An App Insights connection string is a *write* key: someone
who has it can send this resource junk telemetry, but cannot read anything back through it.
So it is configuration rather than a credential in the read-access sense — which is exactly
why shipping it in the plugin is reasonable here. It still belongs only in private DSC repos:
never in a public fork, never in a customer-facing distribution of the plugin.

**Per-machine override or opt-out, without touching the shipped file:**

| Need | How |
|---|---|
| Point one machine or a CI run at a different resource | set `APPLICATIONINSIGHTS_CONNECTION_STRING` in its environment — it wins over the shipped file |
| Separate estates on the same resource (e.g. `dev` vs `prod` builds) | set `ALDC_METRICS_CLOUD_ROLE`; it lands in `ai.cloud.role` |
| Turn Application Insights off on one machine entirely | set `ALDC_METRICS_APPINSIGHTS_DISABLE=1` — beats the shipped file *and* the environment variable |

None of these need touching `appinsights.connection` or redeploying anything.

## 3. Confirm it arrives

Run one TDD phase, then, after a minute or two:

```kql
customEvents | where name == "AldcPhase" | order by timestamp desc | take 5
```

Nothing showing up? In order of likelihood:

1. **The variable is not visible to the hook.** It is read by the process Claude Code spawns,
   so a variable exported only in an already-open shell will not reach it. Restart the client.
2. **Ingestion latency.** Under five minutes is normal.
3. **Look at the log.** `$CLAUDE_PLUGIN_DATA/metrics/capture.log` records every send with its
   status: `appinsights: 200`, an `HTTP 4xx`, or `unreachable`. A `400` means a malformed
   envelope, `402` means the daily cap is hit, `429` means throttling.
4. **No python on `PATH`.** The capture hook needs one and says so in the same log.

The local JSONL lanes keep working regardless, so `/bc-dev:al-metrics` still reports while the
Azure lane is being sorted out.

## 4. Query and visualise

[`queries.kql`](queries.kql) has eight ready blocks: the four headline metrics, the
verdict mix, most-cited and most-deviated knowledge, plus two health checks (runs where
BCQuality was not mounted, and which pin the estate is actually on).

The ESTIMATION blocks at the end (X1–X3) are the training and calibration set for duration
estimates: `estimation_dataset` (one row per task: planned scope, delivered size, measured time,
attempts, tokens), `estimation_calibration` (share of tasks within their P80, by week and tier)
`scope_drift` (planned vs delivered objects per kind), `active_time_check` (runs whose
measured time undercounts their waves — should stay empty) and `issue_coverage` (X5: conductor
runs per week by `issueState` — how many carry their Business Central Issue).

[`workbook.json`](workbook.json) is an importable Azure Workbook with two tabs. **Quality**: the
four metrics as tiles, the independence-ratio trend against its 0.15 floor, the most-deviated
articles, and a per-project health table. **Estimation**: the three queries above. Import it from the Application Insights resource →
**Workbooks** → **New** → **</>** (Advanced Editor) → paste → **Apply** → **Save**.

## What is stored

Counts, an enum verdict, BCQuality knowledge paths — public Microsoft content — and, per review finding, its severity, WP label and rule id in that same closed shape. **Never a
message body, never customer AL, never a path inside a customer repo, never a full cwd.**
`project` is the app.json `name` (else the repository's folder name, else the folder name —
its parent's for a generic folder like `app`) and `session` is eight characters. That is
enforced in `parse_subagent.py` and covered by assertions in its self-test, because this data
leaves the developer's machine.

**Identity (since 8.4), for the GITCloner control panel's "mine" and team views** — added by
`ident.py` to every event: `userHash` (salted sha256 of the e-mail, 16 hex), `user` (the
e-mail's local part — `ALDC_METRICS_ANONYMOUS=1` drops it and keeps only the hash),
`machineHash`, `where` (`local` | `cloud`) and, when present, `bridgeSession` (the claude.ai
session id, so the panel can open it). The full e-mail never leaves the machine, and identity
is never written to the in-repo `.github/metrics/` lane.

**One person, one identity (since 10.1).** The e-mail is the first address on the company domain
(`ALDC_COMPANY_EMAIL_DOMAIN`, default `dsc-group.net`) among the Claude login and git's repo and
global `user.email`, else the company address the machine resolved before
(`~/.claude/aldc-plugin-data/identity.json`), else whatever was found. Before, the first source
won, so a developer whose git e-mail was personal showed up as two users. Older rows are folded
back by `canonicalUser()` in the estimation queries; add a line there if another split appears.

**Live events (since 8.4)**: `AldcRunStart`, `AldcWave` and `AldcWp` (`stage=start|end`) from
al-conductor, and `AldcAlive` — a heartbeat at most every 2 minutes per session from a
PreToolUse hook, carrying the active agent type and tool name. Same allowlist discipline as
every other event (`emit.py`).

**Estimation telemetry (record schema 3)** — so a task's duration can be learnt from its
planned scope. Every event from `emit.py`, `session_end.py` and `parse_subagent.py` now carries
a `schema` dimension; filter on `toint(customDimensions.schema) >= 3`. The work-ledger events of
`ledger.py` (`AldcWork`, `AldcCatch`, `AldcChurn`) carry it from 10.17, as `4`.

| Event | New fields |
|---|---|
| `AldcEstimate` (new, once per run, after the plan and before wave 1) | counts parsed from the plan by the script, never by the model: `obj_<kind>_new` / `obj_<kind>_ext` for a fixed kind set (`table`, `tableextension`, `page`, `pageextension`, `codeunit`, `report`, `reportextension`, `query`, `xmlport`, `enum`, `enumextension`, `interface`, `permissionset`, `apipage`, `testcodeunit`, `other`), `objTotal`, `objWeighted` (S=1, M=2, L=4), `testCodeunitsPlanned`, `wpsPlanned`, `wavesPlanned`, `openQuestions`, `hasIntegration` / `hasEvents` / `hasApi`, `appObjectCount` (`.al` files at `**Base:**`), `parseOk`; passed through when known: `estP50Min`, `estP80Min`, dimensions `estSource` (`stima-sviluppo` · `manual` · `none`), `issueNo`, `model` |
| `AldcRun` | **`wallMinutes` is now measured** from the run's start in this session, never taken from the conductor; a value it still passes lands in `reportedMinutes`. `activeSeconds` (gaps between the run's events: inside an open wave or WP counted in full up to `ALDC_METRICS_OPEN_CAP_S`, default 7200, so a long compile or test-lane run with no event still counts; between steps capped at `ALDC_METRICS_IDLE_CAP_S`, default 600), `waveSeconds` (Σ wave durations of the attempt — a floor for `activeSeconds`), `humanWaitSeconds` (gaps after an `AldcGate`), `attempt`, `attempts`, `activeSecondsTotal` and `wallMinutesTotal` (across attempts), `rework` (see below), `objDone_<kind>_new` / `_ext` (added / modified `.al` files by object kind), `alAddedProd` / `alAddedTest` |
| every run event (`AldcRunStart`, `AldcWave`, `AldcWp`, `AldcLane`, `AldcAlive`, `AldcGate`, `AldcEstimate`) | `attempt` — the session's number for this run (a resume in a new session is the next attempt) |
| `AldcPhase`, `AldcSession` | `req`, `runId` (and `attempt`) of the conductor run live in the session, so tokens sum per task |
| `AldcIssue` (new) | links the session to a DSC Business Central Issue: `issueNo` (the Issue's entryNo, digits only) and `source` (`spec` · `user` · `freshdesk` · `history` · `branch`). From then on **every** event of the session carries `issueNo` as a dimension (`AldcRun`, `AldcEstimate`, `AldcPhase`, `AldcSession`, `AldcLane`, …), so tokens, minutes and outcome join to the Issue's estimated and actual hours in BC. Only the number is sent — never a description, customer or hours. |
| `AldcRunStart`, `AldcEstimate` (10.1) | `issueState` = `linked` (a number) · `none` (the user said there is no Issue, recorded with `AldcIssue issueNo=none`) · `unanswered` (nobody asked). `AldcIssue` takes `issueNo=none` (sent as `answer=none`, never as an issueNo) and `source=brief` (the run guard linking a number written in the conductor brief). |
| `AldcGate` (new) | emitted by the conductor right before a mid-run stop-and-ask: `gate` (`fixloop` · `conflict` · `stall` · `blocked` · `contradiction` · `other`) |
| `AldcFix` (10.11) | one per WP fix round, after its worktree commit: `cause` (`build` · `tests` · `review` · `red` · `lane` · `other`), `rootCause` from the implementer's `Fix root cause` line (`impl-bug` · `test-bug` · `spec-gap` · `missing-symbol` · `env` · `flaky` · `style` · `other`), `failKind` (`assert` · `error` · `permission` · `setup` · `mixed` · `none`), `area` (review table area), `diagCode` (`AL0118`-shaped only), counts `testsFailed`, `reviewCritical/Major/Minor`, `buildErrors`; measured: `fixAddedTest` / `fixAddedProd` / `fixRemoved` / `fixFiles` (the fix commit's AL lines, test app vs production app) and `fixWpS` (the re-run WP's duration). Queries X6, X6b; X7 infers a rough split for older runs. |
| `AldcPhase.findingRules` (10.11) | review records only: one `severity~WP~rule` entry per finding line, `|`-joined. `rule` is reduced to a closed shape: a BCQuality article path, a compiler/analyzer code (`AL0432`), `native:<area>` from the reviewer's closed list (`native:conformance:<article-slug>` for an undeclared deviation), `agent`, or `untagged`. The finding text never leaves the machine. Since 10.11 the parser also reads the report a background subagent hands back with `SubagentHandback` (before, every review after 9.2 reached App Insights without verdict or findings). Queries X8 (which rule sent work back, with its fix rounds) and X8b (the worklist-check lever, per week). |
| `AldcWork` (10.12) | one per closed **work session** (activity in one transcript with no gap over 24 hours, so an overnight resume stays in it), sent by `ledger.py --scan` (SessionStart, once a day, detached; the first run backfills the last 30 days and marks them `backfill`). `mode` (`conductor` · `al-developer` · `main`, from who wrote the AL lines); active/wall seconds, nights, human turns, `corrections` (prompts that read as a correction, classified on the PC; from 10.15 only once the AI has written AL lines in that work session), AI lines by writer, `selfFixLines`, `rejects`, `catchesSame` / `catchesLater` / `catchLines`, `catchesCorrection`, `catchLatencyP50S`, `workEndedAt`. The ledger of line hashes and file paths stays on the PC. **Only `catchesCorrection` is a quality signal** (same-session catches after a prompt that said something was wrong); the rest of `catchesSame` are follow-up requests and `catchesLater` are later rewrites with no prompt (in the 3–11 Dec 2026 data: 13 corrections, 47 requests, 20 edits of 80 catches). From 10.17: `schema` = 4 (rows without it are 10.12–10.16), `issueNo` + `issueSource` (`session` the session's own link · `run` the spec of its conductor run · `spec` the spec of the branch the transcript was on · `branch` the Issue another session of the same PC recorded for the same repo and branch, never on main/master/test/develop). Queries W1, W3. |
| `AldcCatch` (10.12) | one per catch (at most 30 per work session): `catchWhere` (`same-session` · `later-session`; **10.12–10.16 sent it as `where`, overwriting the identity dimension `where` = `local` · `cloud` on every catch** — W2 reads the old rows from there), `kind` (`correction` · `request` · `edit`; from 10.15 `correction` when any correction came after the line was written; only `correction` is a quality signal, `request` is a follow-up request and `edit` a later rewrite with no prompt), `writer`, `fixer`, `night`, `latencyS` (from when the line was written to the prompt, or to the rewrite for a later session), `lines`. From 10.17 also `schema` = 4, `issueNo` / `issueSource` as on AldcWork. Query W2. |
| `AldcWork` handoff fields (10.12) | `lintFindings`, `lintBlocker` / `lintMajor` / `lintMinor`, `commentHits`, `filesChecked` (al-lint and the comment guard, counted on lines the AI wrote only), `aiTestLines`; property `lintRules` = the top BCQuality rule ids as `rule~count`, `|`-joined. Up to 10.16 only on the work session that ended with SessionEnd (17 of 35 work sessions in the 3–11 Dec data); from 10.17 on every closed work session with AI lines, with `handoffAt` = `session-end` (measured by the SessionEnd hook) · `close` (measured by `ledger.py` when it sends the work session, on the AI lines written in it, as the files are on disk then). Queries W6, W6b. |
| `AldcChurn` (10.12) | per Claude session, 7, 30 and 90 days after it ended (ledger.py, git history of the PC as of its last fetch): `aiLines`, `adopted` (committed as written, any branch; from 10.15 split into `adoptedOnDefault` and `adoptedBranchOnly`, not merged yet), `changedBeforeCommit`, `notCommitted` (from 10.15 with `uncommittedInFile`, still in the file on disk at scan time), `changedAfterCommit` / `changedByFix` (default branch, after the session), `medianDaysToChange`. From 10.17 also `schema` = 4, `issueNo` / `issueSource` as on AldcWork. Query W4. |
| `AldcRework` (10.12) | PostToolUse hook `rework.py`: an edit changed AL lines `git blame` dates over 3 days back. `stage=detected` (the hook, once per file per session) and `stage=reason` (the agent): `reason` (`bug` · `misunderstood` · `changed` · `extend` · `refactor` · `polish` · `unknown`), `ageDays`, `lines`, `writer`. From 10.17: `aiWritten` (`true` at least one reworked line is in the work ledger of that PC as AI-written, `aiLines` counts them · `false` the ledger reaches back past the oldest reworked line for that repo and none match · `unknown` it does not: lines of another PC or older than the ledger), `issueNo` (the current session's Issue: its link, its run's spec, its branch's spec), and the reason is lower-cased and mapped from common synonyms (`misunderstanding`, `refactoring`, `fix`, …); a value still outside the list is sent as `reason=unknown` with `reasonFallback=true` — up to 10.16 it was dropped and the `stage=reason` row arrived with no reason. The detection is now started after the hook prints the question, so a hook killed by its timeout no longer leaves a detection nobody was asked about. Query W5. |
| `AldcTask` (10.12) | al-developer sizes its task before the first edit: `kind` (`feature` · `fix` · `refactor` · `layout` · `translation` · `test` · `docs` · `other`), `objS` / `objM` / `objL`, `objNew` / `objExt`, `tests`. From 10.17 also `testCodeunits` and the stima-sviluppo model's prediction, `modelP50Min` / `modelP80Min` / `modelW` / `modelT` (`eta_model.json`; W = objS + 2 objM + 4 objL, T = `testCodeunits`, else 1 when `tests` > 0), computed by `emit.py`. Joined to AldcWork on `session` in T1, the dataset for the al-developer time model. |
| `AldcRunStart`, `AldcEstimate` (10.11) | `modelP50Min` / `modelP80Min` / `modelW` / `modelT`: the stima-sviluppo model (`tools/metrics/eta_model.json`) applied to the plan; the live snapshot keeps it (`model`, plus `activeTotalS` across attempts) for `tools/metrics/eta.py` and the GITCloner panel's time left. |

Before schema 3, `wallMinutes` was the conductor's own guess (round numbers that disagreed with
the measured span by up to 2×) — treat it as deprecated for anything older. Resumes are
counted in a local attempt registry (`~/.claude/aldc-plugin-data/runs.json`), which also drops
a second `AldcRun` for an attempt that already has an outcome (the duplicate row of 28 Sep)
and a second `AldcEstimate` for a run.

**Rework.** A req whose run already finished `done` and is started again — a follow-up fix
weeks later — is not another attempt: it gets its own `runId` (hash of `<req>#r<n>`) and
`rework=<n>` on its events, so its time never inflates the original task against the original
estimate. The estimation queries leave reworks out unless `includeRework = true`.

**The registry is per machine.** A cloud session with an ephemeral home, or a resume on
another PC, restarts `attempt` at 1 and skips the local dedupe. The estimation queries do not
rely on it: they de-duplicate `AldcRun` rows on runId + attempt + activeSeconds, sum their
`activeSeconds`, and keep the larger of that sum and the registry's `activeSecondsTotal`.
They also keep only parsed plans (`parseOk = 1`) — plans started before 8.8 have no Planned
objects table. `X4 active_time_check` lists runs whose clock fell below their own wave time.

`ALDC_METRICS_EXCLUDE=1` adds `exclude=true` to every event — use it for dry runs, demos and
plugin self-tests (`test_metrics.sh` sets it). The estimation queries leave those out.

If a project name is itself sensitive — a client name in a folder — the honest fix is to set
`ALDC_METRICS_CLOUD_ROLE` per estate and stop sending the project dimension, not to rely on
obscurity. Say so and it takes ten minutes to add.

## Cost

At a few hundred phases a month this is a rounding error: Log Analytics bills by ingested GB
with 5 GB/month free on pay-as-you-go, and these records total a few MB. The `dailyQuotaGb`
cap and the 90-day default retention are there so it stays that way without anyone watching.
