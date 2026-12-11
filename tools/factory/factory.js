#!/usr/bin/env node
'use strict';
// ALDC factory runner (5.5.0, phase 5): from an approved spec to an integrated, reviewed branch,
// with no human in between. Host-neutral and dependency-free (Node 20+).
//
// The runner decides the order and enforces the caps; it never calls a model itself. Every piece
// of judgement is a subsession of one crew role (crew.json), run through a host adapter
// (hosts/<host>.js; every host exports the same create(options) -> { name, describe, run }). All state lives in
// <plans.root>/<req>/: a dead run is resumed by running the factory again.
//
//   node factory.js <req> [--project .] [--host <name>] [--crew crew.json] [--budget 15] [--hours 2]
//                        [--parallel N] [--verify "<cmd>"] [--test "<cmd>"] [--certified "<cmd>"] [--request <file>]
// Exit 0 finished, 1 blocked (blocked.md says why), 3 tool failure.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const T = require('../tickets/tickets');
const I = require('../tickets/integrate');
const { plansRoot } = require('../tickets/lib');
const TR = require('../tickets/trace');

class Blocked extends Error {}

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

// ── Parsing what roles return ─────────────────────────────────────────────────────
/** "### Shared File Entries" lines: [{ file, line }]. "none" and blank lines are skipped. */
function sharedEntries(text) {
  const m = String(text || '').match(/###\s*Shared File Entries\s*\n([\s\S]*?)(\n#{1,3}\s|$)/i);
  if (!m) return [];
  return m[1].split(/\r?\n/).map((l) => l.match(/^\s*[-*]\s*`?([^`:]+?)`?\s*:\s*(.+?)\s*$/)).filter(Boolean)
    .filter(([, file, line]) => !/^none$/i.test(file.trim()) && !/^none$/i.test(line.trim()))
    .map(([, file, line]) => ({ file: file.trim(), line: line.trim().replace(/^`|`$/g, '') }));
}

/**
 * 6.0.7: the shared-file entries of an implementer, from its final answer or, when that one has no
 * "### Shared File Entries" section, from the latest earlier answer that has one (a host that keeps
 * them gives `answers`): an agent that the compile gate sent back often ends on a short "fixed".
 * `section` says whether any answer had the section at all.
 */
function sharedFrom(res) {
  const has = (t) => /###\s*Shared File Entries/i.test(String(t || ''));
  const earlier = (Array.isArray(res?.answers) ? res.answers : []).slice().reverse().find(has);
  const text = has(res?.text) ? res.text : earlier;
  return { entries: sharedEntries(text), section: text !== undefined && has(text), earlier: !has(res?.text) && earlier !== undefined };
}

/** A titled JSON report block, parsed: the title above the fence, or (6.0.4) inside it as its first
 * line, as one validator wrote it in the sales-commission run. `accept` checks the shape; null when
 * no block passes. */
function titledBlock(text, title, accept = () => true) {
  const heading = new RegExp(`^\\s*#{1,6}\\s*${title}\\s*\\(JSON\\)\\s*$`, 'i');
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*```/.test(lines[i])) continue;
    const end = lines.findIndex((l, j) => j > i && /^\s*```\s*$/.test(l));
    if (end === -1) break;
    let body = lines.slice(i + 1, end);
    const inside = body.findIndex((l) => l.trim());
    const titledInside = inside !== -1 && heading.test(body[inside]);
    if (titledInside) body = body.slice(inside + 1);
    if (titledInside || lines.slice(0, i).some((l) => heading.test(l))) {
      try { const v = JSON.parse(body.join('\n')); if (accept(v)) return v; } catch { /* next block */ }
    }
    i = end;
  }
  return null;
}

/** The Review-Report JSON block of a reviewer's answer, parsed; null when absent or invalid. */
function reviewReport(text) {
  return titledBlock(text, 'Review-Report');
}

/** The Validation-Report JSON block of a validator's answer, parsed; null when absent or invalid. */
function validationReport(text) {
  return titledBlock(text, 'Validation-Report', (v) => Array.isArray(v?.requirements));
}

/** Gating findings by the review contract's predicate: blocker or major, actionable.
 * 6.0.7: the gate fails closed. Findings are read at the top level (the contract) and inside `review`,
 * where a reviewer on Copilot CLI put them (cronus-042: NEEDS_REVISION with a major finding passed as
 * "gating: 0"). A NEEDS_REVISION verdict with no readable blocker or major finding gates by itself. */
function gating(report) {
  const top = report?.review ? report : report?.['Review-Report'] || report || {};
  const review = top.review || {};
  const seen = new Set();
  const found = [top.findings, review.findings].flatMap((l) => (Array.isArray(l) ? l : []))
    .filter((f) => f && ['blocker', 'major'].includes(String(f.severity || '').toLowerCase()))
    .filter((f) => { const key = f.id || f.message || JSON.stringify(f); if (seen.has(key)) return false; seen.add(key); return true; });
  const verdict = String(review.verdict || top.verdict || '').trim().toUpperCase();
  if (found.length || verdict !== 'NEEDS_REVISION') return found;
  const unmet = (TR.reviewCriteria(review.criteria) || { unmet: [] }).unmet;
  const basis = clip(review['verdict-basis'] || review.notes || '', 300);
  return [{ id: 'runner:needs-revision', severity: 'major', message: `the review verdict is NEEDS_REVISION but it lists no blocker or major finding${unmet.length ? `; unmet criteria: ${unmet.join(', ')}` : ''}${basis ? `. Reviewer's note: ${basis}` : ''}` }];
}

/** First line of a failed command's output worth reading: an error line, else the first non-empty one. */
/** The start of a text for the run log: enough to see what a role said, not its whole answer. */
function clip(text, max = 600) {
  const t = String(text || '').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

function firstError(output) {
  const lines = String(output || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines.find((l) => /\berror\b|cannot|not found|failed|exception/i.test(l)) || lines[0] || '').slice(0, 300);
}

/** On Windows the commands run in cmd.exe: a Git Bash path (/c/Users/...) there resolves to C:\c\Users\...
 * Rewrite /x/... at the start of a token to X:/...; elsewhere the command is returned unchanged.
 * 6.0.4: only when X:/<first segment> exists, so an argument such as --request-target "/v/health"
 * is left alone. */
function nativePaths(command, platform = process.platform, exists = fs.existsSync) {
  if (!command || platform !== 'win32') return command;
  return command.replace(/(^|[\s"'=])\/([a-zA-Z])\/([^\s"'/]*)/g, (all, pre, drive, segment) =>
    (segment && exists(`${drive.toUpperCase()}:/${segment}`) ? `${pre}${drive.toUpperCase()}:/${segment}` : all));
}

/** 6.0.4: what a human must still sign when the spec cites a risk domain (S3: permissions, ledger
 * posting) and no test ran green (S6). Read from <req>.bcq-criteria.json; [] when nothing applies. A
 * finished run with items here is finished, not signed off. */
const RISK = [
  { domain: 'permissions', match: (r) => /^security$/i.test(r.domain || '') || /permission/i.test(`${r.path || ''} ${r.object || ''}`),
    check: 'In a BC environment, run the scenarios with a user who holds only the extension permission set(s), not SUPER' },
  { domain: 'posting', match: (r) => /^finance$/i.test(r.domain || '') || /ledger|posting/i.test(r.path || ''),
    check: 'In a BC environment, post a real document and check the entries it creates' },
];
function signoff(dir, req, steps = []) {
  if (steps.some((x) => x.kind === 'test' && x.result === 'pass')) return [];
  let rows;
  try { rows = JSON.parse(read(path.join(dir, `${req}.bcq-criteria.json`))); } catch { return []; }
  rows = (Array.isArray(rows) ? rows : rows?.criteria || []).filter((r) => r && typeof r === 'object');
  return RISK.map(({ domain, match, check }) => {
    const hit = rows.filter(match);
    return hit.length ? { domain, check, objects: [...new Set(hit.map((r) => r.object).filter(Boolean))], criteria: [...new Set(hit.map((r) => r.path).filter(Boolean))] } : null;
  }).filter(Boolean);
}

// ── Prompts (host-neutral: the agent's own contract does the rest) ────────────────────
const P = {
  researcher: (req, dir) => `Research for requirement ${req}. Read the approved spec ${path.join(dir, `${req}.spec.md`)}${fs.existsSync(path.join(dir, `${req}.architecture.md`)) ? ' and its architecture' : ''}. Return structured findings (AL objects, dependencies, event architecture with its Standard Flow, test project structure), not a plan.`,
  cutter: (req) => `Run the ALDC tickets workflow for requirement ${req} (the ALDC tickets skill; on Claude Code: /aldc:tickets ${req}) in pre-approved mode: write tickets/criteria.md and the tickets, and loop on tickets.js validate until it passes. Record the approved-cut gate in decisions.md. Then stop: the runner builds each ticket after you, in its own worktree. Do not implement a ticket, do not start the Conductor (/aldc:conduct), another workflow or an agent that writes code, do not change a file outside the plan folder, do not write a result or a final report, and leave every ticket's status as ready.`,
  implementer: (req, dir, ticket, refusal = null) => [
    `You build one ticket of requirement ${req}, in pre-approved mode. You run in a git worktree, in parallel with other tickets.`,
    `Use only the ticket's object_ids, do not edit its shared_files (list the entries you need under "### Shared File Entries"), and do not run git.`,
    `Each shared-file entry is the exact AL to add, not prose: for a permission set, the permission lines with the letters the ticket's criteria and decisions.md require (lowercase rimd is indirect, for tables reached only through a codeunit with Permissions). If you are unsure which letters apply, write the narrower ones and say why under "### Notes".`,
    `Plan files (read only): ${dir}. Research: ${path.join(dir, 'research.md')}.`,
    // 6.0.4 (H5): a retry after a refusal is told why; the same refusal again blocks the ticket.
    ...(refusal ? ['', `The integration guard refused your previous attempt at this ticket, and will refuse the same changes again:`, ...refusal.map((p) => `- ${p}`),
      `Fix exactly that. If the ticket cannot be built without it (for example an object another ticket owns), change nothing and say so under "### Issues / Notes".`] : []),
    '', '--- ticket ---', read(ticket.file) || '',
  ].join('\n'),
  integrator: (req, entries, extra) => [
    `Integration step of requirement ${req} on its branch, in pre-approved mode. Apply exactly these shared-file entries (create a file that does not exist yet); change nothing else.`,
    `Before writing a permission set entry, check its letters against tickets/criteria.md and decisions.md: never grant more than they allow (uppercase RIMD is direct access; lowercase rimd is indirect). Where an entry is prose, hedged or grants more, write what the criteria require and list the difference under "### Notes".`,
    ...entries.map((e) => `- ${e.file}: ${e.line}`),
    extra ? `\n${extra}` : '',
  ].join('\n'),
  fix: (req, what) => `Integration step of requirement ${req} on its branch, in pre-approved mode. Fix this and change nothing else:\n\n${what}`,
  // 6.0.7: only say that a certified review follows when one is configured. Told so on a host with none,
  // a reviewer marked 15 BCQuality articles "covered by the certified review" that never ran (cronus-042).
  reviewer: (req, dir, files, criteria, certified = true, evidence = '') => [
    `final`, `Final review of requirement ${req}, scope phase, spec axis. ${certified ? 'The certified BCQuality review runs after you.' : 'No certified BCQuality review runs after you in this run: give every selected BCQuality article its own disposition from the changed code, and mark none as covered by a later review.'}`,
    `Changed files:`, ...files.map((f) => `- ${f}`), '', `Criteria to check (tickets/criteria.md):`, criteria || '(missing)',
    // 6.0.8: a reviewer has no shell, so what only a shell shows is handed over (cronus-042, second run:
    // "unchanged" and "compiles" stayed not-evaluated for want of a diff and of build evidence).
    ...(evidence ? ['', evidence] : []),
    '', `Plan files: ${dir}. Return the Review-Report JSON block.`,
  ].join('\n'),
  validator: (req, dir, request) => [
    'scope: validate',
    `Validate requirement ${req} against the original request. The build and the final review are done.`,
    `- Original request: ${request || 'none saved; use the documents the Source column of the spec\'s Requirement points cites'}`,
    `- Spec with the Requirement points table: ${path.join(dir, `${req}.spec.md`)}`,
    `- Criteria: ${path.join(dir, 'tickets', 'criteria.md')}`,
    `- Final review: ${path.join(dir, `${req}-review-final.json`)}`,
    `- Traceability: ${path.join(dir, 'traceability.md')}`,
    '- Code: the app and test folders of this project.',
    'Return the Validation-Report JSON block.',
  ].join('\n'),
  reporter: (req, dir, sign = []) => `This requirement was built by the ALDC factory runner (tools/factory/factory.js), not by the Conductor: attribute each step to the runner and the crew role that ran it, as factory-run.json records. Write the final report ${path.join(dir, `${req}-complete.md`)} for requirement ${req} from the plan-complete template, consolidating every tickets/T-NN.result.md, factory-run.json, the review files, traceability.md and ${req}-validation.json in ${dir}. Under Requirement coverage, give one row per REQ with the traceability verdict and the validation verdict; list every partial, not covered and manual only point under Not verified with its missing part. Fill Verification, Not verified, Decisions taken without a human and Open risks from evidence only; write not-run with its reason for anything that was not executed. You only report: do not run a build, a test, a review or the certified BCQuality review yourself, and do not start another agent or CLI; what factory-run.json records as not-run stays not-run.${sign.length ? ` Under Not verified, add a **Human sign-off** list with one line per item of factory-run.json's signoff (${sign.map((x) => x.domain).join(', ')}): the check, the objects and the cited criteria. The run is finished, not signed off, until a human does them.` : ''}`,
  retro: (req, dir, outcome) => [
    `Retrospective of the factory run of requirement ${req} (outcome: ${outcome}). Read ${path.join(dir, 'factory-run.json')} (the last run), blocked.md if present, the tickets/T-NN.result.md files and the review files in ${dir}.`,
    `Write ${path.join(dir, 'retro.md')} (replace it if it exists) with: what cost the most and why; retries, refusals and corrections with their cause; and concrete proposals to change rules, skills, crew.json or memory.md, each with the evidence that supports it.`,
    'Propose only: do not edit any other file, and do not run git.',
  ].join('\n'),
};

// ── The run ───────────────────────────────────────────────────────────────────────
/** Cost and verdict file from certified-review.js's summary line (`… | 3.41 USD | <verdict.json>`); 0 when absent.
 * 6.0.4 (H2): `status` is the line's first word (certified, not-certified, not-run) and `reason` its second
 * field when it did not run. */
function certifiedSpend(stdout) {
  const line = String(stdout || '').split(/\r?\n/).reverse().find((l) => /^BCQuality certified review:/.test(l)) || '';
  const m = line.match(/\|\s*([0-9]+(?:\.[0-9]+)?)\s*USD\s*\|\s*(\S+\.verdict\.json)?/);
  const out = { usd: m ? Number(m[1]) : 0, verdict: m && m[2] ? m[2] : null };
  // 6.0.4 (H6): token totals, when the line carries them (`| tokens in 64 / cache-write 4386746 / cache-read 2751223 / out 34210 |`).
  const t = line.match(/tokens in (\d+) \/ cache-write (\d+) \/ cache-read (\d+) \/ out (\d+)/);
  if (t) out.tokens = { input: +t[1], cacheWrite: +t[2], cacheRead: +t[3], output: +t[4] };
  const status = (line.match(/^BCQuality certified review:\s*(\S+)/) || [])[1];
  if (status === 'not-run') { out.status = status; out.reason = (line.split('|')[1] || '').trim(); }
  return out;
}

/** 6.0.4 (H2): the certified command with {base} and the run budget left in it. `{budget}` is replaced by
 * what is left; a certified-review.js command without it gets `--max-total-usd <left>` (or its own
 * value, when lower). `capped` is false for any other command, which the run cannot bound. */
function certifiedCommand(command, { base, left }) {
  const usd = Math.max(0, left).toFixed(2);
  const c = command.replaceAll('{base}', base);
  if (c.includes('{budget}')) return { command: c.replaceAll('{budget}', usd), capped: true };
  if (!/certified-review\.js/.test(c)) return { command: c, capped: false };
  const own = c.match(/--max-total-usd(?:\s+|=)([0-9]+(?:\.[0-9]+)?)/);
  if (own) return { command: c.replace(own[0], `--max-total-usd ${Math.min(+own[1], +usd).toFixed(2)}`), capped: true };
  return { command: c.replace(/certified-review\.js(["']?)/, `certified-review.js$1 --max-total-usd ${usd}`), capped: true };
}

async function runFactory(opts) {
  const project = path.resolve(opts.project || '.');
  const req = opts.req;
  const crew = opts.crew || JSON.parse(read(path.join(__dirname, 'crew.json')));
  const host = opts.host;
  const caps = { ...crew.caps, ...(opts.caps || {}) };
  const given = { verify: opts.verify ?? crew.verify, test: opts.test ?? crew.test, certified: opts.certified ?? crew.certified };
  // 6.0.3: a Git Bash path in a command fails in cmd.exe on every try (pilot: 3 integrators fixed sound code).
  const commands = Object.fromEntries(Object.entries(given).map(([k, v]) => [k, nativePaths(v)]));
  if (opts.parallel) process.env.ALDC_PARALLEL = String(opts.parallel);
  const dir = path.join(plansRoot(project), req);
  const logFile = path.join(dir, 'factory-run.json');
  const history = JSON.parse(read(logFile) || '{"runs":[]}');
  const run = { id: new Date().toISOString(), host: host.name, caps, steps: [], outcome: 'running' };
  history.runs.push(run);
  const started = Date.now();
  const spent = () => run.steps.reduce((s, x) => s + (x.cost || 0), 0);
  let reserved = 0;   // budget handed to steps still running
  const save = () => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(logFile, JSON.stringify(history, null, 2) + '\n'); };
  const note = (kind, detail) => { run.steps.push({ at: new Date().toISOString(), kind, ...detail }); save(); };

  async function step(role, { prompt, cwd = project, ticket = null, attempt = 1 }) {
    const r = crew.roles[role];
    if (!r) throw new Error(`crew has no role ${role}`);
    const left = caps.budgetUsd - spent() - reserved;
    const timeLeft = caps.hours * 3600e3 - (Date.now() - started);
    if (left <= 0) throw new Blocked(`budget cap reached: ${spent().toFixed(2)} of ${caps.budgetUsd} USD`);
    if (timeLeft <= 0) throw new Blocked(`time cap reached: ${caps.hours} h`);
    const agent = r.agent?.[host.name] ?? null;
    const budget = Math.min(r.budget, left);
    reserved += budget;
    let res;
    try { res = await host.run({ role, agent, prompt, cwd, ticket, attempt, budget, timeoutMs: Math.min(r.timeoutMin * 60e3, timeLeft), project, req }); }
    finally { reserved -= budget; }
    note('role', { role, agent, ticket, attempt, cwd: path.relative(project, cwd).split(path.sep).join('/') || '.', ok: res.ok, exit: res.exit, cost: res.cost, seconds: res.seconds, session: res.session,
      // 6.0.6: a failed role says why in the log; before, only its exit code was kept.
      ...(res.ok ? {} : { error: clip(res.error) || 'no error text, and no answer' }) });
    return res;
  }
  function shell(kind, command) {
    if (!command) { note(kind, { result: 'not-run', reason: `no ${kind} command` }); return { ok: true, notRun: true, output: '' }; }
    const r = spawnSync(command, { cwd: project, shell: true, encoding: 'utf8', timeout: 20 * 60e3, maxBuffer: 64 << 20 });
    const full = (r.stdout || '') + (r.stderr || '');
    const output = full.slice(-6000);
    // 6.0.4: the first error is looked for in the whole output; the tail kept for the fixer may have lost it.
    note(kind, { command, exit: r.status, result: r.status === 0 ? 'pass' : 'fail', ...(r.status === 0 ? {} : { error: firstError(full) || (r.error ? r.error.message : '') }) });
    return { ok: r.status === 0, output, stdout: r.stdout || '' };
  }
  /** verify (and test) until green, sending failures to one integrator; false after the last try. */
  async function greenOrFix(label) {
    for (let i = 0; i <= caps.retries; i++) {
      const v = shell('verify', commands.verify);
      const t = v.ok ? shell('test', commands.test) : { ok: true };
      if (v.ok && t.ok) return true;
      if (i === caps.retries) return false;
      await step('integrator', { prompt: P.fix(req, `${label}: ${v.ok ? 'tests fail' : 'the build is red'}.\n\n${v.ok ? t.output : v.output}`), attempt: i + 1 });
    }
    return false;
  }
  const result = (t, body) => fs.writeFileSync(t.file.replace(/\.md$/i, '.result.md'), body);
  /** Files that ship and are changed in the main checkout now. */
  const shipping = () => new Set(I.changedFiles(project).map((f) => f.file));
  /**
   * 6.0.8: a role that does not build is held to that. What it changed in files that ship since
   * `before` is set aside in one git stash, and the log says so. For the cutter, a ticket it marked
   * built goes back to ready and the results and final report it wrote are removed: in cronus-042 a
   * cutter built both tickets in the main checkout, and the run reviewed that as if the crew had.
   */
  function contain(role, before, plansBefore = null) {
    const stray = [...shipping()].filter((f) => !before.has(f));
    let aside = { status: 'clean' };
    if (stray.length) {
      try { aside = I.setAside(project, stray, `aldc factory ${req}: what the ${role} changed outside its job`); }
      catch (e) { throw new Blocked(`the ${role} changed project files (${stray.slice(0, 6).join(', ')}) and they could not be set aside: ${e.message}`); }
    }
    const reset = []; const removed = [];
    if (plansBefore) {
      for (const t of T.loadTickets(project, req) || []) if (t.data.status && t.data.status !== 'ready') { setStatus(t.data.id, 'ready'); reset.push(t.data.id); }
      for (const f of planOutputs()) if (!plansBefore.has(f)) { fs.rmSync(f, { force: true }); removed.push(path.relative(dir, f).split(path.sep).join('/')); }
    }
    if (stray.length || reset.length || removed.length) note('overreach', { role, files: stray, stash: aside.ref || null, ...(plansBefore ? { tickets: reset, removed } : {}) });
  }
  /** What only the runner and its later roles write: ticket results, integration records, the final report. */
  function planOutputs() {
    const td = path.join(dir, 'tickets');
    const inTickets = fs.existsSync(td) ? fs.readdirSync(td).filter((n) => /\.(result\.md|integration\.json|shared\.json)$/i.test(n)).map((n) => path.join(td, n)) : [];
    return [...inTickets, path.join(dir, `${req}-complete.md`)].filter((f) => fs.existsSync(f));
  }
  /** Objects inside the ticket's ID ranges that tracked AL files of the checkout already declare. */
  function onBranch(t) {
    const ranges = T.parseRanges(t.data.object_ids).filter(Boolean);
    const files = (spawnSync('git', ['ls-files', '*.al'], { cwd: project, encoding: 'utf8' }).stdout || '').split(/\r?\n/).filter(Boolean);
    return files.flatMap((file) => I.objectsIn(read(path.join(project, file))).filter((o) => ranges.some((r) => o.id >= r.from && o.id <= r.to)).map((o) => ({ ...o, file })));
  }
  const setStatus = (id, s) => T.setStatus(project, req, id, s);
  /** Integration step for merged tickets: shared-file entries, build, tests, one commit, then close them. */
  async function finish(merged, wave) {
    const entries = merged.flatMap((m) => m.entries);
    if (entries.length) await step('integrator', { prompt: P.integrator(req, entries) });
    const green = await greenOrFix(`wave ${wave}`);
    // 6.0.3: a red integration is not committed as if it were done. It is kept as a wip commit, so a
    // resumed run starts from a clean tree, and factory-run.json marks it red.
    const ids = merged.map((m) => m.t.data.id).join(', ');
    const c = I.commitIntegration(project, req, green ? `chore(${req}): integrate ${ids}` : `wip(${req}): integrate ${ids}, build red (blocked)`);
    note('commit', { status: c.status, commit: c.commit, ...(green ? {} : { red: true }) });
    for (const { t, r, entries: e } of merged) {
      result(t, [`# ${t.data.id} result: ${t.data.title}`, '',
        `**Status:** ${green ? 'done' : 'blocked'} · **Date:** ${new Date().toISOString()} · **Wave:** ${wave || 'resumed'} · **Integration:** merged ${r.merge} into aldc/${req}`, '',
        '## What changed', '', '| File | Object |', '|---|---|', ...(r.files || []).map((f) => `| ${f} | ${(r.objects || []).filter((o) => o.file === f).map((o) => `${o.type} ${o.id}`).join(', ') || '-'} |`), '',
        '## Evidence', '', '| Check | Result | Source |', '|---|---|---|',
        `| Integration | merged | \`${t.data.id}.integration.json\` |`,
        `| Build after integration | ${commands.verify ? (green ? 'green' : 'red') : 'not-run (no verify command)'} | factory-run.json |`,
        `| Tests | ${commands.test ? (green ? 'pass' : 'fail') : 'not-run (no test command)'} | factory-run.json |`,
        `| Shared file entries | ${e.length ? 'applied in the integration step' : (t.data.shared_files || []).length ? 'none named by the implementer, though the ticket lists shared files' : 'none'} | ${e.map((x) => x.file).join(', ') || '-'} |`, '',
        '**Review:** pending final review', ''].join('\n'));
      setStatus(t.data.id, green ? 'done' : 'blocked');
    }
    if (!green) throw new Blocked(`wave ${wave} does not build or pass its tests after ${caps.retries} corrections`);
  }

  /** Retro on close: proposals in retro.md, never applied. It never changes the outcome. */
  async function retro() {
    if (!run.steps.some((x) => x.kind === 'role')) return note('retro', { result: 'not-run', reason: 'no role ran in this run' });
    const porcelain = () => (spawnSync('git', ['status', '--porcelain'], { cwd: project, encoding: 'utf8' }).stdout || '').split(/\r?\n/).filter(Boolean);
    const before = new Set(porcelain());
    const file = path.join(dir, 'retro.md');
    try {
      const res = await step('retro', { prompt: P.retro(req, dir, run.outcome) });
      if (!fs.existsSync(file) && res.text) fs.writeFileSync(file, `# Retro: ${req}\n\n${run.id}\n\n${res.text}\n`);
      // A retro proposes; anything it changed in tracked files is put back. Its own plan folder is
      // where it writes: where plans are versioned, retro.md is a tracked file and must stay.
      const own = (f) => { const r = path.relative(dir, path.resolve(project, f)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
      const touched = porcelain().filter((l) => !before.has(l) && /^ ?M /.test(l)).map((l) => l.slice(3)).filter((f) => !own(f));
      for (const t of touched) spawnSync('git', ['checkout', '--', t], { cwd: project });
      note('retro', { result: fs.existsSync(file) ? 'written' : 'missing', ...(touched.length ? { reverted: touched } : {}) });
    } catch (e) { note('retro', { result: 'not-run', reason: e.message }); }
  }

  try {
    // 0. The factory works on the main checkout: checked before any role spends money (6.0.3).
    const where = I.checkout(project);
    if (!where.ok) throw new Blocked(where.reason);
    // An approved spec is the factory's input; everything before it stays human.
    if (!fs.existsSync(path.join(dir, `${req}.spec.md`))) throw new Blocked(`no approved spec: ${path.relative(project, path.join(dir, `${req}.spec.md`))}`);
    // 6.0.4: an open hitl decision without a default is not a mode, it is a missing approval (S1).
    const g = TR.gate(project, req);
    note('spec-gate', g.gated ? { blocking: g.blocking.map((r) => r.id), defaulted: g.defaulted.map((r) => r.id) } : { result: 'not-gated', reason: g.note });
    if (!g.ok) throw new Blocked(`the spec is not approvable: open hitl decision(s) without a default: ${g.blocking.map((r) => `${r.id} (${r.decision})`).join('; ')}. Record them in decisions.md or give them a default`);
    // 1. Research, persisted once.
    if (!fs.existsSync(path.join(dir, 'research.md'))) {
      const res = await step('researcher', { prompt: P.researcher(req, dir) });
      if (!fs.existsSync(path.join(dir, 'research.md')) && res.text) fs.writeFileSync(path.join(dir, 'research.md'), `# Research: ${req}\n\n${new Date().toISOString().slice(0, 10)}\n\n${res.text}\n`);
      if (!fs.existsSync(path.join(dir, 'research.md'))) throw new Blocked('the researcher returned nothing to persist');
    }
    // 2. The cut, validated by tickets.js, not by the model.
    for (let i = 0; !T.validate(project, req).ok; i++) {
      if (i > caps.retries) throw new Blocked(`the cut does not validate: ${T.validate(project, req).problems.slice(0, 5).join('; ')}`);
      const before = shipping(); const plansBefore = new Set(planOutputs());
      await step('cutter', { prompt: P.cutter(req), attempt: i + 1 });
      contain('cutter', before, plansBefore);
    }
    // 3. Integration branch; a resumed run drops what a dead one left half done.
    const prep = I.prepare(project, req);
    note('prepare', { branch: prep.branch, base: prep.base });
    const left = I.cleanup(project);
    if (left.removed.length) note('cleanup', { removed: left.removed.length });
    const sharedFile = (id) => path.join(dir, 'tickets', `${id}.shared.json`);
    const pending = [];
    for (const id of T.summary(project, req).in_progress) {
      const rec = JSON.parse(read(path.join(dir, 'tickets', `${id}.integration.json`)) || '{}');
      const t = (T.loadTickets(project, req) || []).find((x) => x.data.id === id);
      if (rec.status === 'merged') pending.push({ t, r: rec, entries: JSON.parse(read(sharedFile(id)) || '[]') });
      else setStatus(id, 'ready');
    }
    if (pending.length) { note('resume', { merged: pending.map((m) => m.t.data.id) }); await finish(pending, 0); }
    // 4. Waves.
    const tries = {};
    const refusals = {};   // 6.0.4 (H5): the last integration refusal of each ticket
    for (let wave = 1; ; wave++) {
      const w = T.wave(project, req);
      if (!w.tickets.length) break;
      const tickets = (T.loadTickets(project, req) || []).filter((t) => w.tickets.some((x) => x.id === t.data.id));
      const build = [];
      for (const t of tickets) {
        if (t.data.mode === 'hitl' && !new RegExp(`\\b${t.data.id}\\b`).test(read(path.join(dir, 'decisions.md')) || '')) {
          result(t, `# ${t.data.id} result: ${t.data.title}\n\n**Status:** blocked · **Date:** ${new Date().toISOString()}\n\nhitl ticket: the human decision its Scope names is not in decisions.md, and the factory runs unattended.\n`);
          setStatus(t.data.id, 'blocked'); note('blocked', { ticket: t.data.id, reason: 'hitl without a recorded decision' });
        } else { setStatus(t.data.id, 'in-progress'); build.push(t); }
      }
      if (!build.length) continue;
      note('wave', { wave, tickets: build.map((t) => t.data.id), parallel: w.parallel });
      // Implement in parallel, each ticket in its own worktree cut from the integration branch.
      const jobs = build.map((t) => {
        const n = (tries[t.data.id] = (tries[t.data.id] || 0) + 1);
        const wt = path.join(I.worktreesRoot(project), `factory-${t.data.id}-${n}`);
        const add = spawnSync('git', ['worktree', 'add', '-q', wt, '-b', `factory/${req}/${t.data.id}-${n}`, 'HEAD'], { cwd: project, encoding: 'utf8' });
        if (add.status !== 0) throw new Error(`git worktree add: ${add.stderr}`);
        return { t, wt, n };
      });
      const settled = await Promise.allSettled(jobs.map(({ t, wt, n }) => step('implementer', { prompt: P.implementer(req, dir, t, refusals[t.data.id]), cwd: wt, ticket: t.data.id, attempt: n })));
      const stop = settled.find((x) => x.status === 'rejected');
      const outs = [];
      settled.forEach((x, i) => {
        if (x.status === 'fulfilled') outs.push({ ...jobs[i], res: x.value });
        else { I.discard(project, jobs[i].wt); tries[jobs[i].t.data.id]--; setStatus(jobs[i].t.data.id, 'ready'); }
      });
      // Integrate one at a time.
      const merged = [];
      for (const { t, wt, res } of outs) {
        let r;
        try { r = res.ok ? I.integrateTicket(project, req, t.data.id, wt) : { status: 'failed', problems: [`the implementer exited ${res.exit}`] }; }
        catch (e) { r = { status: 'failed', problems: [`integrate.js: ${e.message}`] }; }   // a tool failure costs this ticket a try, not the run
        if (r.leftover) note('leftover', { ticket: t.data.id, worktree: r.leftover });
        // 6.0.6: an implementer that left nothing to integrate said why; keep its words.
        const said = r.status === 'empty' ? clip(res.text) : '';
        note('integrate', { ticket: t.data.id, status: r.status, problems: r.problems, conflicts: r.conflicts, ...(said ? { answer: said } : {}) });
        if (r.status === 'merged') {
          const { entries, section, earlier } = sharedFrom(res);
          fs.writeFileSync(sharedFile(t.data.id), JSON.stringify(entries, null, 2) + '\n');
          // 6.0.7: a ticket that lists shared files and comes back with no entry for them is logged with
          // what the implementer said; on Windows a page shipped without its permission lines this way.
          const declared = t.data.shared_files || [];
          if (earlier || (declared.length && !entries.length)) note('shared', { ticket: t.data.id, entries: entries.length, declared, section: !section ? 'missing' : earlier ? 'in an earlier answer' : 'present', ...(entries.length ? {} : { answer: clip(res.text) }) });
          merged.push({ t, r, entries }); continue;
        }
        if (fs.existsSync(wt)) I.discard(project, wt);
        // Nothing to integrate, but the ticket's objects are already on the branch (an earlier
        // integration step wrote them): close it with that evidence instead of rebuilding it.
        const present = r.status === 'empty' ? onBranch(t) : [];
        if (present.length) {
          result(t, `# ${t.data.id} result: ${t.data.title}\n\n**Status:** done · **Date:** ${new Date().toISOString()} · **Wave:** ${wave} · **Integration:** nothing to merge\n\nThe implementer changed nothing: the ticket's objects are already on aldc/${req} (${present.map((o) => `${o.type} ${o.id} in ${o.file}`).join(', ')}). The final review checks its criteria.\n\n**Review:** pending final review\n`);
          setStatus(t.data.id, 'done'); note('satisfied', { ticket: t.data.id, objects: present }); continue;
        }
        // 6.0.4 (H5): the integration guard is deterministic. The same refusal twice blocks the ticket
        // at once (Pleo: T-03 was refused 3 times for the same object, 2.89 USD for nothing).
        const refusal = r.status === 'refused' ? [...(r.problems || [])].sort() : null;
        const repeated = refusal && refusals[t.data.id] && JSON.stringify(refusal) === JSON.stringify(refusals[t.data.id]);
        refusals[t.data.id] = refusal;
        if (repeated || tries[t.data.id] > caps.retries) {
          result(t, `# ${t.data.id} result: ${t.data.title}\n\n**Status:** blocked · **Date:** ${new Date().toISOString()}\n\n${repeated ? `The integration guard refused ${tries[t.data.id]} attempts with the same problems; another try would repeat it. Fix the ticket (object_ids, Objects table) and run the factory again` : `Integration failed ${tries[t.data.id]} times`}: ${(r.problems || r.conflicts || [r.status]).join('; ')}\n${said ? `\nThe implementer's last answer began:\n\n${said.split('\n').map((l) => `> ${l}`).join('\n')}\n` : ''}`);
          setStatus(t.data.id, 'blocked');
          if (repeated) note('blocked', { ticket: t.data.id, reason: 'the same integration refusal twice' });
        } else setStatus(t.data.id, 'ready');
      }
      if (merged.length) await finish(merged, wave);
      if (stop) throw stop.reason;
    }
    const s = T.summary(project, req);
    if (s.blocked.length) throw new Blocked(`blocked tickets: ${s.blocked.join(', ')}${s.waiting.length ? `; waiting on them: ${s.waiting.map((w) => w.id).join(', ')}` : ''}`);
    // 5. Final review: spec axis first, then the certified review covers the final code.
    const finalFile = path.join(dir, `${req}-review-final.json`);
    const base = JSON.parse(read(path.join(dir, 'integration.json')) || '{}').baseCommit;
    const changed = () => (spawnSync('git', ['diff', '--name-only', `${base}..HEAD`], { cwd: project, encoding: 'utf8' }).stdout || '').split(/\r?\n/).filter(Boolean);
    /** What the reviewer cannot get without a shell: the diff against the base and what the runner built. */
    const reviewEvidence = (from) => {
      const diff = spawnSync('git', ['diff', '--no-color', `${from}..HEAD`], { cwd: project, encoding: 'utf8', maxBuffer: 64 << 20 }).stdout || '';
      const last = (kind) => run.steps.filter((x) => x.kind === kind).at(-1);
      const said = (kind) => { const x = last(kind); return !x ? 'not-run' : x.result === 'not-run' ? `not-run (${x.reason})` : x.result; };
      const cut = diff.length > 60000;
      return [`Evidence from the runner (you have no shell): build ${said('verify')}; tests ${said('test')}. Treat not-run as not-run.`,
        `Diff against the base ${String(from).slice(0, 12)}${cut ? ' (first 60000 characters; read the files for the rest)' : ''}:`, '', diff.slice(0, 60000) || '(empty)'].join('\n');
    };
    for (let i = 0; i < 2; i++) {
      const res = await step('spec-reviewer', { prompt: P.reviewer(req, dir, changed(), read(path.join(dir, 'tickets', 'criteria.md')), !!commands.certified, reviewEvidence(base)), attempt: i + 1 });
      const report = reviewReport(res.text);
      if (!report) throw new Blocked('the final review returned no Review-Report JSON');
      fs.writeFileSync(finalFile, JSON.stringify(report, null, 2) + '\n');
      const g = gating(report);
      // 6.0.8: the log names what gated; the report file is overwritten by the next attempt.
      note('review', { axis: 'spec', verdict: (report.review || report['Review-Report']?.review || {}).verdict || null, gating: g.length, ...(g.length ? { findings: g.map((f) => ({ id: f.id || null, severity: f.severity || null, message: clip(f.message || f.title || '', 300) })) } : {}) });
      if (!g.length) break;
      if (i === 1) throw new Blocked(`the final review still has ${g.length} gating finding(s) after one correction`);
      await step('integrator', { prompt: P.fix(req, g.map((f) => `- ${f.message || f.title} (${f.location?.file || ''}:${f.location?.line || ''})`).join('\n')) });
      if (!(await greenOrFix('review correction'))) throw new Blocked('the review correction does not build');
      note('commit', I.commitIntegration(project, req, `fix(${req}): final review findings`));
    }
    // 5b. Requirement traceability: one verdict per requirement point (trace.js, no model).
    const tm = TR.matrix(project, req);
    if (tm.traceable) {
      note('trace', { counts: tm.counts, execution: tm.execution });
      const unmet = tm.rows.filter((r) => ['unmet', 'not covered'].includes(r.verdict)).map((r) => r.req);
      if (unmet.length) throw new Blocked(`requirement points not delivered: ${unmet.join(', ')} (traceability.md)`);
    } else note('trace', { result: 'not-traceable', reason: tm.note });
    // 5c. Validation against the original request (a model judges what trace.js cannot): a
    // contradiction gets one correction, then the validation runs once more.
    const request = opts.request ? path.resolve(project, opts.request) : [path.join(dir, 'request.md')].find((p) => fs.existsSync(p)) || null;
    const validationFile = path.join(dir, `${req}-validation.json`);
    for (let i = 0; i < 2; i++) {
      const res = await step('validator', { prompt: P.validator(req, dir, request), attempt: i + 1 });
      const v = validationReport(res.text);
      if (!v) throw new Blocked('the validation returned no Validation-Report JSON');
      fs.writeFileSync(validationFile, JSON.stringify(v, null, 2) + '\n');
      const bad = (v.requirements || []).filter((r) => r.verdict === 'contradicted');
      note('validation', { summary: v.summary || null, contradicted: bad.map((r) => r.req) });
      if (!bad.length) break;
      if (i === 1) throw new Blocked(`the delivered work still contradicts the request after one correction: ${bad.map((r) => r.req).join(', ')} (${path.basename(validationFile)})`);
      await step('integrator', { prompt: P.fix(req, bad.map((r) => `- ${r.req}: ${r.fix?.change || r.missing || 'contradicts the request'}${r.fix?.file ? ` (${r.fix.file})` : ''}`).join('\n')) });
      if (!(await greenOrFix('validation correction'))) throw new Blocked('the validation correction does not build');
      note('commit', I.commitIntegration(project, req, `fix(${req}): match the request (validation)`));
    }
    // 5d. Standards axis last, so the certified verdict covers the final code.
    if (commands.certified) {
      // 6.0.4 (H2): the certified review gets what is left of the run budget as its own total; the run
      // cap is checked only between steps, and Pleo's certified step spent 12.44 USD of 7.7 left.
      const left = Math.floor((caps.budgetUsd - spent() - reserved) * 100) / 100;
      const cmd = certifiedCommand(commands.certified, { base: base || 'main', left });
      if (left <= 0) note('certified', { result: 'not-run', reason: `no run budget left (${spent().toFixed(2)} of ${caps.budgetUsd} USD spent)` });
      else {
        const c = shell('certified', cmd.command);
        // 6.0.2: the certified review spends model money in its own model calls; count it in the run.
        const spend = certifiedSpend(c.stdout);
        const budget = cmd.capped ? { budget: left } : { budget: 'not passed: the command has no {budget} and is not certified-review.js' };
        if (spend.status === 'not-run') note('certified', { result: 'not-run', reason: spend.reason, cost: spend.usd, ...budget, ...(spend.verdict ? { verdict: spend.verdict } : {}) });
        else note('certified', { result: c.ok ? 'certified' : 'not-certified', cost: spend.usd, ...(spend.tokens ? { tokens: spend.tokens } : {}), ...budget, ...(spend.verdict ? { verdict: spend.verdict } : {}) });
      }
    } else note('certified', { result: 'not-run', reason: 'no certified command for this host' });
    // 5e. Human sign-off (6.0.4): S3 risk domains with no test run, recorded before the report.
    run.signoff = signoff(dir, req, run.steps); save();
    // 6. Final report, written by a role from the files.
    if (!fs.existsSync(path.join(dir, `${req}-complete.md`))) { const before = shipping(); await step('reporter', { prompt: P.reporter(req, dir, run.signoff) }); contain('reporter', before); }
    if (!fs.existsSync(path.join(dir, `${req}-complete.md`))) throw new Blocked('the reporter wrote no final report');
    run.outcome = 'finished'; save();
    await retro();
  } catch (e) {
    if (!(e instanceof Blocked)) { run.outcome = 'failure'; run.error = e.message; save(); throw e; }
    run.outcome = 'blocked'; run.reason = e.message;
    const s = T.summary(project, req);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'blocked.md'), `# blocked: ${req}\n\n${new Date().toISOString()} · factory run ${run.id} · host ${host.name}\n\n**Reason:** ${e.message}\n\n**Left:** ${s.total ? `${s.done.length}/${s.total} tickets done; ready ${s.ready.join(', ') || 'none'}; blocked ${s.blocked.join(', ') || 'none'}` : 'nothing cut yet'}.\n\nRun the factory again once the cause is fixed: it resumes from these files.\n`);
    save();
    await retro();
  } finally {
    run.seconds = Math.round((Date.now() - started) / 1000); run.cost = +spent().toFixed(4); save();
  }
  return run;
}

/** The host adapters that ship next to this file. */
const hosts = () => fs.readdirSync(path.join(__dirname, 'hosts')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).sort();

async function main(argv) {
  const args = argv.slice(2);
  const opt = (name, d) => { const i = args.indexOf(name); if (i === -1) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
  const project = opt('--project', '.'), hostName = opt('--host', process.env.ALDC_FACTORY_HOST || 'claude'), crewFile = opt('--crew');
  const budget = opt('--budget'), hours = opt('--hours'), parallel = opt('--parallel');
  const verify = opt('--verify'), test = opt('--test'), certified = opt('--certified'), request = opt('--request');
  const [req] = args;
  if (!req) { console.error(`usage: factory.js <req> [--project .] [--host ${hosts().join('|')}] [--crew crew.json] [--budget USD] [--hours H] [--parallel N] [--verify cmd] [--test cmd] [--certified cmd]`); return 3; }
  let host;
  try { host = require(path.join(__dirname, 'hosts', `${hostName}.js`)).create({ project }); }
  catch (e) { console.error(`factory: no host adapter ${hostName} (${e.message}); available: ${hosts().join(', ')}`); return 3; }
  const caps = {};
  if (budget) caps.budgetUsd = +budget;
  if (hours) caps.hours = +hours;
  try {
    const run = await runFactory({ project, req, host, crew: crewFile ? JSON.parse(fs.readFileSync(crewFile, 'utf8')) : undefined, caps, parallel, verify, test, certified, request });
    console.log(JSON.stringify({ outcome: run.outcome, reason: run.reason, cost: run.cost, seconds: run.seconds, steps: run.steps.length, ...(run.signoff?.length ? { signoff: run.signoff.map((x) => `${x.domain}: ${x.check} (${x.objects.join(', ') || 'objects not named'})`) } : {}) }));
    return run.outcome === 'finished' ? 0 : 1;
  } catch (e) { console.error(`factory: ${e.message}`); return 3; }
}

if (require.main === module) main(process.argv).then((code) => { process.exitCode = code; });
module.exports = { signoff, clip, firstError, nativePaths, certifiedSpend, certifiedCommand, runFactory, sharedEntries, sharedFrom, reviewReport, validationReport, gating, Blocked, main };
