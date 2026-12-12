'use strict';
// Tests for tools/factory/factory.js (factory phase 5) with the fake host: real git, no model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const F = require('../tools/factory/factory');
const fake = require('../tools/factory/hosts/fake');
const T = require('../tools/tickets/tickets');

const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@localhost'];
const RANGES = { 'T-01': 50100, 'T-02': 50110, 'T-03': 50120 };
const PERMS = 'App/src/Demo.PermissionSet.al';

/** A git repo with one AL app and an approved spec under .github/plans (the root tools' default). */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-factory-'));
  git(root, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'App', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'App', 'app.json'), JSON.stringify({ name: 'Demo', idRanges: [{ from: 50100, to: 50149 }] }));
  git(root, 'add', 'App/app.json'); git(root, ...ID, 'commit', '-qm', 'base');
  const dir = path.join(root, '.github', 'plans', 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'demo.spec.md'), '# Spec\nThree independent features.\n');
  return { root, dir };
}

const ticket = (id, extra = '') => `---\nid: ${id}\ntitle: Feature ${id}\ndepends_on: []\nmode: ${extra || 'afk'}\nobject_ids: [${RANGES[id]}-${RANGES[id] + 9}]\nacceptance: [AC-0${id.slice(-1)}]\nbcq: []\nshared_files: [${PERMS}]\nstatus: ready\n---\n\n## Scope\n\nFeature ${id}.\n`;
const REVIEW = (findings = []) => `Done.\n\n### Review-Report (JSON)\n\n\`\`\`json\n${JSON.stringify({ review: { verdict: findings.length ? 'NEEDS_REVISION' : 'APPROVED', security: {} }, findings })}\n\`\`\`\n`;

const VALIDATION = (rows = [{ req: 'REQ-01', verdict: 'covered' }]) => `Checked.\n\n### Validation-Report (JSON)\n\n\`\`\`json\n${JSON.stringify({ requirements: rows, uncaptured: [], summary: {} })}\n\`\`\`\n`;

/** The default crew script: every role does its job. `tweak(call)` may override one call. */
function script(tweak = () => null) {
  return async (call) => {
    const t = tweak(call);
    if (t) return t;
    const plans = '.github/plans/demo';
    switch (call.role) {
      case 'researcher': return { text: 'Findings. Standard Flow: none.', cost: 0.2 };
      case 'cutter': return { cost: 0.3, files: {
        [`${plans}/tickets/criteria.md`]: '# Criteria\n\n- AC-01: one\n- AC-02: two\n- AC-03: three\n',
        [`${plans}/tickets/T-01.md`]: ticket('T-01'), [`${plans}/tickets/T-02.md`]: ticket('T-02'), [`${plans}/tickets/T-03.md`]: ticket('T-03'),
      } };
      case 'implementer': {
        const id = RANGES[call.ticket];
        return { delayMs: 150, cost: 0.5,
          files: { [`App/src/${call.ticket}.Codeunit.al`]: `codeunit ${id} "Feature ${call.ticket}"\n{\n}\n` },
          text: `## ${call.ticket} Implementation Summary\n\n### Shared File Entries\n- ${PERMS}: codeunit "Feature ${call.ticket}" = X\n\n### Issues / Notes\n- none\n` };
      }
      case 'integrator': return { cost: 0.2, files: { [PERMS]: `permissionset 50149 "Demo"\n{\n    // ${call.prompt.split('\n').filter((l) => l.startsWith('- ')).length} entries\n}\n` } };
      case 'spec-reviewer': return { cost: 0.4, text: REVIEW() };
      case 'validator': return { text: VALIDATION() };
      case 'reporter': return { cost: 0.1, files: { [`${plans}/demo-complete.md`]: '# Done\n' } };
      case 'retro': return { files: { [`${plans}/retro.md`]: '# Retro\n\n- Proposal: none.\n' } };
      default: return {};
    }
  };
}

const factory = (root, s, opts = {}) => { const calls = []; return F.runFactory({ project: root, req: 'demo', host: fake.create({ script: s, calls }), ...opts }).then((run) => ({ run, calls })); };

test('from an approved spec to a reviewed branch: research, cut, one parallel wave, integration, review, report', async () => {
  const { root, dir } = project();
  const { run, calls } = await factory(root, script());
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.deepStrictEqual(calls.map((c) => c.role).filter((r, i, a) => a.indexOf(r) === i), ['researcher', 'cutter', 'implementer', 'integrator', 'spec-reviewer', 'validator', 'reporter', 'retro']);
  // The three implementers ran at the same time, each in its own worktree.
  const impl = calls.filter((c) => c.role === 'implementer');
  assert.strictEqual(impl.length, 3);
  assert.ok(Math.max(...impl.map((c) => c.startedAt)) - Math.min(...impl.map((c) => c.startedAt)) < 150, 'launched together');
  assert.strictEqual(new Set(impl.map((c) => c.cwd)).size, 3);
  // The root tools ship no work.dir, so the neutral default applies: .aldc, not a host's folder.
  assert.ok(impl.every((c) => /[\\/]\.aldc[\\/]worktrees[\\/]factory-T-0\d-1$/.test(c.cwd)));
  assert.ok(!fs.existsSync(path.join(root, '.claude')), 'nothing is written under .claude');
  assert.match(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.aldc\/worktrees\/$/m);
  // aldc/demo carries one merge per ticket and the integration commit; no worktree is left.
  assert.strictEqual(git(root, 'branch', '--show-current'), 'aldc/demo');
  assert.match(git(root, 'log', '--merges', '--format=%s'), /Merge T-03.*\n.*Merge T-02.*\n.*Merge T-01/);
  assert.match(git(root, 'log', '-1', '--format=%s'), /^chore\(demo\): integrate T-01, T-02, T-03$/);
  assert.strictEqual(git(root, 'worktree', 'list').split('\n').length, 1);
  // The integrator got the three shared entries; the tickets are done with their result files.
  assert.strictEqual(calls.find((c) => c.role === 'integrator').prompt.split('\n').filter((l) => l.startsWith('- ')).length, 3);
  assert.deepStrictEqual(T.summary(root, 'demo').done, ['T-01', 'T-02', 'T-03']);
  assert.match(fs.readFileSync(path.join(dir, 'tickets', 'T-02.result.md'), 'utf8'), /Build after integration \| not-run \(no verify command\)/);
  assert.ok(fs.existsSync(path.join(dir, 'demo-review-final.json')) && fs.existsSync(path.join(dir, 'research.md')));
  // factory-run.json records every step and the cost the host reported.
  const log = JSON.parse(fs.readFileSync(path.join(dir, 'factory-run.json'), 'utf8'));
  assert.strictEqual(log.runs.at(-1).outcome, 'finished');
  assert.strictEqual(log.runs.at(-1).cost, 2.7);
  assert.ok(log.runs.at(-1).steps.some((s) => s.kind === 'certified' && s.result === 'not-run'));
  // The retro ran last, after the outcome was saved, and wrote its proposals.
  const last = log.runs.at(-1).steps.at(-1);
  assert.strictEqual(last.kind, 'retro');
  assert.strictEqual(last.result, 'written');
  assert.ok(fs.existsSync(path.join(dir, 'retro.md')));
  assert.match(calls.find((c) => c.role === 'reporter').prompt, /not by the Conductor/);
});

test('the retro proposes only: a tracked file it edits is put back, and a blocked run gets one too', async () => {
  const { root, dir } = project();
  const s = script((c) => {
    if (c.role === 'cutter') return { files: {
      '.github/plans/demo/tickets/criteria.md': '- AC-01: one\n- AC-02: two\n- AC-03: three\n',
      '.github/plans/demo/tickets/T-01.md': ticket('T-01'), '.github/plans/demo/tickets/T-02.md': ticket('T-02', 'hitl'), '.github/plans/demo/tickets/T-03.md': ticket('T-03'),
    } };
    if (c.role === 'retro') { assert.match(c.prompt, /outcome: blocked/); return { files: { 'App/app.json': '{"tampered":true}' }, text: 'Proposal: record the T-02 decision earlier.' }; }
    return null;
  });
  const { run } = await factory(root, s);
  assert.strictEqual(run.outcome, 'blocked');
  const r = run.steps.find((x) => x.kind === 'retro');
  assert.strictEqual(r.result, 'written');
  assert.deepStrictEqual(r.reverted, ['App/app.json']);
  assert.match(fs.readFileSync(path.join(root, 'App', 'app.json'), 'utf8'), /idRanges/);
  assert.match(fs.readFileSync(path.join(dir, 'retro.md'), 'utf8'), /record the T-02 decision/);
});

test('an empty ticket whose objects are already on the branch is closed, not rebuilt; the cut refuses a permission-set-only ticket', async () => {
  const { root, dir } = project();
  const plans = '.github/plans/demo';
  const s = script((c) => {
    if (c.role === 'cutter') return { files: {
      [`${plans}/tickets/criteria.md`]: '- AC-01: one\n- AC-02: two\n- AC-03: three\n',
      [`${plans}/tickets/T-01.md`]: ticket('T-01'), [`${plans}/tickets/T-02.md`]: ticket('T-02'),
      [`${plans}/tickets/T-03.md`]: ticket('T-03').replace('depends_on: []', 'depends_on: [T-01, T-02]'),
    } };
    // The integration step of wave 1 already writes T-03's object; its implementer then has nothing to do.
    if (c.role === 'integrator') return { files: { [PERMS]: 'permissionset 50149 "Demo"\n{\n}\n', 'App/src/Late.Codeunit.al': 'codeunit 50120 "Late"\n{\n}\n' } };
    if (c.role === 'implementer' && c.ticket === 'T-03') return { text: 'Nothing to change.' };
    return null;
  });
  const { run, calls } = await factory(root, s);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.strictEqual(calls.filter((c) => c.ticket === 'T-03').length, 1, 'not rebuilt');
  assert.deepStrictEqual(run.steps.find((x) => x.kind === 'satisfied').objects.map((o) => o.id), [50120]);
  assert.match(fs.readFileSync(path.join(dir, 'tickets', 'T-03.result.md'), 'utf8'), /already on aldc\/demo \(codeunit 50120/);
  assert.match(fs.readFileSync(path.join(dir, 'tickets', 'T-01.result.md'), 'utf8'), /\*\*Review:\*\* final review APPROVED \(demo-review-final\.json\)/);
  // The validator refuses the cut that caused it: a ticket whose only objects are shared permission sets.
  fs.appendFileSync(path.join(dir, 'tickets', 'T-03.md'), '\n## Objects\n\n| Type | ID | Name | New / extends |\n|---|---|---|---|\n| PermissionSet | 50121 | Demo | new |\n');
  assert.match(T.validate(root, 'demo').problems.join('\n'), /T-03\.md: its only objects are permission sets in shared_files/);
});

test('requirement traceability: the run writes traceability.md and blocks on a requirement point the review finds unmet', async () => {
  const { root, dir } = project();
  fs.appendFileSync(path.join(dir, 'demo.spec.md'), '\n### Requirement points\n\n| REQ | What was asked | Source | Acceptance |\n| --- | --- | --- | --- |\n| REQ-01 | one | issue #1 | AC-01 |\n| REQ-02 | two | issue #1 | AC-02 |\n| REQ-03 | three | issue #1 | AC-03 |\n');
  const review = (unmet) => `### Review-Report (JSON)\n\n\`\`\`json\n${JSON.stringify({ review: { verdict: 'APPROVED', security: {}, criteria: { declared: ['AC-01', 'AC-02', 'AC-03'], met: ['AC-01', 'AC-03', ...(unmet ? [] : ['AC-02'])], unmet: unmet ? ['AC-02'] : [], 'not-evaluated': [] } }, findings: [] })}\n\`\`\`\n`;
  const blocked = await factory(root, script((c) => (c.role === 'spec-reviewer' ? { text: review(true) } : null)));
  assert.strictEqual(blocked.run.outcome, 'blocked');
  assert.match(blocked.run.reason, /requirement points not delivered: REQ-02/);
  assert.match(fs.readFileSync(path.join(dir, 'traceability.md'), 'utf8'), /\| REQ-02 \| two \|.*\*\*unmet\*\*/);
  const { root: r2, dir: d2 } = project();
  fs.appendFileSync(path.join(d2, 'demo.spec.md'), '\n### Requirement points\n\n| REQ | What was asked | Source | Acceptance |\n| --- | --- | --- | --- |\n| REQ-01 | one | issue #1 | AC-01, AC-02, AC-03 |\n');
  const ok = await factory(r2, script((c) => (c.role === 'spec-reviewer' ? { text: review(false) } : null)));
  assert.strictEqual(ok.run.outcome, 'finished', ok.run.reason);
  assert.deepStrictEqual(ok.run.steps.find((x) => x.kind === 'trace').counts, { 'met by review only': 1 });
  assert.match(ok.calls.find((c) => c.role === 'reporter').prompt, /traceability\.md/);
});

test('validation against the request: a contradiction gets one correction and a second validation; no report blocks', async () => {
  const { root, dir } = project();
  fs.writeFileSync(path.join(dir, 'request.md'), 'One permission set named Demo-Set.\n');
  let validations = 0;
  const s = script((c) => {
    if (c.role === 'validator') {
      validations++;
      assert.match(c.prompt, /^scope: validate/);
      assert.ok(c.prompt.includes(path.join(dir, 'request.md')), 'the saved request is the source');
      return { text: VALIDATION(validations === 1
        ? [{ req: 'REQ-01', verdict: 'contradicted', fix: { file: 'App/src/Demo.PermissionSet.al', change: 'rename the permission set to "Demo-Set"' } }, { req: 'REQ-02', verdict: 'partial', missing: 'no criterion for the note' }]
        : [{ req: 'REQ-01', verdict: 'covered' }, { req: 'REQ-02', verdict: 'partial', missing: 'no criterion for the note' }]) };
    }
    return null;
  });
  const { run, calls } = await factory(root, s);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.strictEqual(validations, 2);
  assert.ok(calls.some((c) => c.role === 'integrator' && /REQ-01: rename the permission set to "Demo-Set" \(App\/src\/Demo\.PermissionSet\.al\)/.test(c.prompt)));
  assert.match(git(root, 'log', '-1', '--format=%s'), /^fix\(demo\): match the request \(validation\)$/);
  const v = JSON.parse(fs.readFileSync(path.join(dir, 'demo-validation.json'), 'utf8'));
  assert.deepStrictEqual(v.requirements.map((r) => r.verdict), ['covered', 'partial'], 'partial does not block');
  // Validation runs before the certified review, so the certified verdict covers the corrected code.
  const kinds = run.steps.map((x) => x.kind);
  assert.ok(kinds.lastIndexOf('validation') < kinds.indexOf('certified'));

  const { root: r2 } = project();
  const none = await factory(r2, script((c) => (c.role === 'validator' ? { text: 'I looked, all fine.' } : null)));
  assert.strictEqual(none.run.outcome, 'blocked');
  assert.match(none.run.reason, /no Validation-Report JSON/);
});

test('a ticket refused at integration is discarded and rebuilt; it blocks after the retries', async () => {
  const { root } = project();
  const out = script((c) => (c.role === 'implementer' && c.ticket === 'T-02' && c.attempt === 1
    ? { files: { 'App/src/T-02.Codeunit.al': 'codeunit 50140 "Wrong range"\n{\n}\n' }, text: '' } : null));
  const { run, calls } = await factory(root, out);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.deepStrictEqual(calls.filter((c) => c.ticket === 'T-02').map((c) => c.attempt), [1, 2]);
  assert.ok(run.steps.some((s) => s.kind === 'integrate' && s.ticket === 'T-02' && s.status === 'refused'));

  const { root: r2 } = project();
  const always = script((c) => (c.role === 'implementer' && c.ticket === 'T-03' ? { files: { 'App/src/T-03.Codeunit.al': 'codeunit 50148 "Wrong"\n{\n}\n' } } : null));
  const second = await factory(r2, always, { crew: { ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools', 'factory', 'crew.json'), 'utf8')), caps: { budgetUsd: 15, hours: 2, retries: 1 } } });
  assert.strictEqual(second.run.outcome, 'blocked');
  assert.match(second.run.reason, /blocked tickets: T-03/);
  assert.deepStrictEqual(T.summary(r2, 'demo').blocked, ['T-03']);
});

test('6.0.4 (H5): the same integration refusal twice blocks the ticket at once; the retry prompt carries the refusal', async () => {
  const { root } = project();
  const always = script((c) => (c.role === 'implementer' && c.ticket === 'T-03' ? { files: { 'App/src/T-03.Codeunit.al': 'codeunit 50148 "Wrong"\n{\n}\n' } } : null));
  const { run, calls } = await factory(root, always);   // crew default: retries 2, so 3 tries before 6.0.4
  assert.strictEqual(run.outcome, 'blocked');
  assert.match(run.reason, /blocked tickets: T-03/);
  const t03 = calls.filter((c) => c.role === 'implementer' && c.ticket === 'T-03');
  assert.deepStrictEqual(t03.map((c) => c.attempt), [1, 2]);
  assert.doesNotMatch(t03[0].prompt, /refused your previous attempt/);
  assert.match(t03[1].prompt, /refused your previous attempt[\s\S]*codeunit 50148 is outside the ticket's object_ids/);
  assert.ok(run.steps.some((s) => s.kind === 'blocked' && s.ticket === 'T-03' && /same integration refusal/.test(s.reason)));
  assert.match(fs.readFileSync(path.join(root, '.github', 'plans', 'demo', 'tickets', 'T-03.result.md'), 'utf8'), /same problems/);
});

test('6.0.8: a cutter that builds the tickets itself is undone, and the crew builds them', async () => {
  const { root, dir } = project();
  const plans = '.github/plans/demo';
  const done = (id) => ticket(id).replace('status: ready', 'status: done');
  const { run, calls } = await factory(root, script((call) => (call.role !== 'cutter' ? null : { cost: 0.5, files: {
    [`${plans}/tickets/criteria.md`]: '# Criteria\n\n- AC-01: one\n- AC-02: two\n- AC-03: three\n',
    [`${plans}/tickets/T-01.md`]: done('T-01'), [`${plans}/tickets/T-02.md`]: done('T-02'), [`${plans}/tickets/T-03.md`]: done('T-03'),
    [`${plans}/tickets/T-01.result.md`]: '# T-01 result\n\n- built in the main session\n',
    [`${plans}/demo-complete.md`]: '## Plan Complete\n\nimplemented directly in the main session, no worktrees or subagents\n',
    'App/src/Cutter.Codeunit.al': 'codeunit 50100 "Built By The Cutter"\n{\n}\n',
    'App/app.json': JSON.stringify({ name: 'Demo', idRanges: [{ from: 50100, to: 50149 }], changedByTheCutter: true }),
  } })));
  assert.strictEqual(run.outcome, 'finished', run.reason);
  const over = run.steps.find((s) => s.kind === 'overreach');
  assert.ok(over, 'the overreach is in the log');
  assert.strictEqual(over.role, 'cutter');
  assert.deepStrictEqual([...over.files].sort(), ['App/app.json', 'App/src/Cutter.Codeunit.al']);
  assert.deepStrictEqual(over.tickets, ['T-01', 'T-02', 'T-03']);
  assert.deepStrictEqual([...over.removed].sort(), ['demo-complete.md', 'tickets/T-01.result.md']);
  assert.ok(over.stash, 'what the cutter wrote is kept in a stash');
  assert.match(git(root, 'stash', 'list'), /what the cutter changed outside its job/);
  assert.match(git(root, 'show', '--stat', '--format=', 'stash@{0}^3'), /Cutter\.Codeunit\.al/);   // untracked files live in the stash's third parent
  // The crew built the tickets: three implementers, a reporter, and none of the cutter's code on the branch.
  assert.strictEqual(calls.filter((c) => c.role === 'implementer').length, 3);
  assert.ok(calls.some((c) => c.role === 'reporter'), 'the report is written by the reporter');
  assert.match(fs.readFileSync(path.join(dir, 'demo-complete.md'), 'utf8'), /^# Done\n\n\*\*Factory cost \(written by the runner\):\*\* /);
  assert.ok(!fs.existsSync(path.join(root, 'App', 'src', 'Cutter.Codeunit.al')));
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'App', 'app.json'), 'utf8'), /changedByTheCutter/);
  assert.match(fs.readFileSync(path.join(dir, 'tickets', 'T-01.result.md'), 'utf8'), /\*\*Integration:\*\* merged/);
  // A cutter that only cuts leaves no such step.
  const clean = project();
  const ok = await factory(clean.root, script());
  assert.ok(!ok.run.steps.some((s) => s.kind === 'overreach'));
});

test('6.0.8: the reviewer gets the diff and what the runner built, the log names what gated, and the cutter is told to stop', async () => {
  const { root } = project();
  let n = 0;
  const { run, calls } = await factory(root, script((call) => (call.role === 'spec-reviewer' && ++n === 1 ? { text: REVIEW([{ id: 'agent:x', severity: 'major', message: 'the page has no grant', location: { file: PERMS, line: 3 } }]) } : null)));
  assert.strictEqual(run.outcome, 'finished', run.reason);
  const reviews = run.steps.filter((s) => s.kind === 'review');
  assert.deepStrictEqual(reviews[0].findings, [{ id: 'agent:x', severity: 'major', message: 'the page has no grant' }]);
  assert.strictEqual(reviews[1].findings, undefined);
  const brief = calls.find((c) => c.role === 'spec-reviewer').prompt;
  assert.match(brief, /Evidence from the runner \(you have no shell\): build not-run \(no verify command\); tests not-run \(no test command\)/);
  assert.match(brief, /Diff against the base [0-9a-f]{12}:/);
  assert.match(brief, /\+codeunit 50100 "Feature T-01"/);
  const cut = calls.find((c) => c.role === 'cutter').prompt;
  assert.match(cut, /Then stop: the runner builds each ticket after you/);
  assert.match(cut, /leave every ticket's status as ready/);
  const skill = fs.readFileSync(path.join(__dirname, '..', 'claude-plugin', 'skills', 'tickets', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /approved-cut gate, then continue/);
  assert.match(skill, /This workflow builds nothing/);
});

test('6.0.7: shared-file entries are read from an earlier answer when the last one has none, and a ticket left without them is logged', () => {
  const summary = '## T-02 Implementation Summary\n\n### Shared File Entries\n- src/Security/BRIUser.PermissionSet.al: page "BRI Add Comment" = X\n\n### Issues / Notes\n- none\n';
  assert.deepStrictEqual(F.sharedFrom({ text: summary }), { entries: [{ file: 'src/Security/BRIUser.PermissionSet.al', line: 'page "BRI Add Comment" = X' }], section: true, earlier: false, said: '- src/Security/BRIUser.PermissionSet.al: page "BRI Add Comment" = X' });
  const late = F.sharedFrom({ text: 'Fixed the error; it compiles now.', answers: ['Working on it.', summary, 'Fixed the error; it compiles now.'] });
  assert.strictEqual(late.entries.length, 1); assert.strictEqual(late.earlier, true); assert.strictEqual(late.section, true);
  assert.deepStrictEqual(F.sharedFrom({ text: 'Done. The permission lines are to apply at integration.' }), { entries: [], section: false, earlier: false, said: null });
  assert.deepStrictEqual(F.sharedFrom({ text: '### Shared File Entries\n- none\n' }), { entries: [], section: true, earlier: false, said: '- none' });
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'factory', 'factory.js'), 'utf8');
  assert.match(src, /note\('shared', \{ ticket: t\.data\.id/);
  assert.match(src, /none the runner could read from the implementer/);
  const C = require('../tools/factory/hosts/copilot');
  const recs = [
    { type: 'subagent.completed', agentId: 'a1', data: { agentName: 'aldc:al-implementer' } },
    { type: 'assistant.message', agentId: 'a1', data: { content: summary } },
    { type: 'assistant.message', agentId: 'a1', data: { content: 'Fixed.' } },
    { type: 'assistant.message', data: { content: 'delegated' } },
  ];
  const s = C.summary(recs, 'aldc:al-implementer');
  assert.strictEqual(s.text, 'Fixed.'); assert.deepStrictEqual(s.answers, [summary, 'Fixed.']);
});

test('6.0.6: the log keeps why a role failed and what an implementer that left nothing said', async () => {
  // Seen on Copilot CLI on Windows: the implementer had no shell, wrote nothing, said so and exited 0.
  const { root } = project();
  const said = 'I wrote nothing for T-03. No tool I have can create a directory.';
  const { run } = await factory(root, script((c) => (c.role === 'implementer' && c.ticket === 'T-03' ? { text: said } : null)));
  assert.strictEqual(run.outcome, 'blocked');
  assert.match(run.reason, /blocked tickets: T-03/);
  const tries = run.steps.filter((x) => x.kind === 'integrate' && x.ticket === 'T-03');
  assert.deepStrictEqual(tries.map((x) => x.status), ['empty', 'empty', 'empty']);
  assert.ok(tries.every((x) => x.answer === said), 'each empty integration carries the answer');
  assert.ok(run.steps.filter((x) => x.kind === 'integrate' && x.status === 'merged').every((x) => !('answer' in x)), 'a merged ticket does not');
  assert.match(fs.readFileSync(path.join(root, '.github', 'plans', 'demo', 'tickets', 'T-03.result.md'), 'utf8'), /Integration failed 3 times[\s\S]*The implementer's last answer began:\n\n> I wrote nothing for T-03\./);
  // A long answer is cut.
  assert.strictEqual(F.clip('x'.repeat(700)).length, 601);
  // A role that fails: its error is in the log, or the log says there was none.
  const failed = async (out) => (await factory(project().root, script((c) => (c.role === 'researcher' ? out : null)))).run.steps.find((x) => x.kind === 'role' && x.role === 'researcher');
  const named = await failed({ exit: 1, error: 'Model "nope" is not available.' });
  assert.deepStrictEqual({ ok: named.ok, exit: named.exit, error: named.error }, { ok: false, exit: 1, error: 'Model "nope" is not available.' });
  assert.strictEqual((await failed({ exit: 1 })).error, 'no error text, and no answer');
  assert.ok(!('error' in run.steps.find((x) => x.kind === 'role' && x.role === 'researcher')), 'a role that worked has no error');
});

test('the budget cap stops the run with blocked.md, and a new run resumes without redoing research or the cut', async () => {
  const { root, dir } = project();
  const first = await factory(root, script(), { caps: { budgetUsd: 0.9 } });
  assert.strictEqual(first.run.outcome, 'blocked');
  assert.match(first.run.reason, /budget cap reached/);
  assert.match(fs.readFileSync(path.join(dir, 'blocked.md'), 'utf8'), /budget cap reached/);
  // Second run, fresh budget: resumes from the files.
  const second = await factory(root, script());
  assert.strictEqual(second.run.outcome, 'finished', second.run.reason);
  assert.ok(!second.calls.some((c) => ['researcher', 'cutter'].includes(c.role)), 'research and cut reused');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'factory-run.json'), 'utf8')).runs.length, 2);
});

test('a dead run: its leftover worktree is removed and its in-progress ticket rebuilt', async () => {
  const { root, dir } = project();
  await factory(root, script(), { caps: { budgetUsd: 0.9 } });            // research + cut, then the cap
  // Simulate a session that died mid-wave: T-01 in progress with a worktree on disk.
  T.setStatus(root, 'demo', 'T-01', 'in-progress');
  git(root, 'worktree', 'add', '-q', path.join(root, '.aldc', 'worktrees', 'agent-dead'), '-b', 'factory/demo/T-01-1');
  const { run } = await factory(root, script());
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.ok(run.steps.some((s) => s.kind === 'cleanup' && s.removed === 1));
  assert.deepStrictEqual(T.summary(root, 'demo').done, ['T-01', 'T-02', 'T-03']);
  assert.ok(fs.existsSync(path.join(dir, 'demo-complete.md')));
});

test('a hitl ticket without a recorded decision is blocked; the others are built', async () => {
  const { root } = project();
  const s = script((c) => (c.role === 'cutter' ? { files: {
    '.github/plans/demo/tickets/criteria.md': '- AC-01: one\n- AC-02: two\n- AC-03: three\n',
    '.github/plans/demo/tickets/T-01.md': ticket('T-01'), '.github/plans/demo/tickets/T-02.md': ticket('T-02', 'hitl'), '.github/plans/demo/tickets/T-03.md': ticket('T-03'),
  } } : null));
  const { run } = await factory(root, s);
  assert.strictEqual(run.outcome, 'blocked');
  assert.match(run.reason, /blocked tickets: T-02/);
  assert.deepStrictEqual(T.summary(root, 'demo').done, ['T-01', 'T-03']);
});

test('a red build goes to one integrator fix; gating review findings get one correction', async () => {
  const { root } = project();
  const flag = path.join(root, 'green.flag');
  let reviews = 0;
  const s = script((c) => {
    if (c.role === 'integrator' && /build is red/.test(c.prompt)) return { files: { 'green.flag': 'ok' } };
    if (c.role === 'spec-reviewer') return { text: REVIEW(++reviews === 1 ? [{ severity: 'major', message: 'AC-02 unmet', location: { file: 'App/src/T-02.Codeunit.al', line: 1 } }] : []) };
    return null;
  });
  const check = path.join(root, 'check.js');
  fs.writeFileSync(check, `const fs = require('fs'); process.exit(!fs.existsSync('App/src/T-01.Codeunit.al') || fs.existsSync(${JSON.stringify(flag)}) ? 0 : 1)`);
  const verify = `node "${check}"`;
  const { run, calls } = await factory(root, s, { verify });
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.ok(calls.some((c) => c.role === 'integrator' && /build is red/.test(c.prompt)));
  assert.ok(calls.some((c) => c.role === 'integrator' && /AC-02 unmet/.test(c.prompt)));
  assert.strictEqual(calls.filter((c) => c.role === 'spec-reviewer').length, 2);
});

// The report a reviewer returned on Copilot CLI on Windows (cronus-042): findings inside `review`, criteria as a list.
const NESTED_REVIEW = (findings, verdict = 'NEEDS_REVISION') => `Done.\n\n### Review-Report (JSON)\n\n\`\`\`json\n${JSON.stringify({ skill: { id: 'al-review-subagent', version: 1 }, outcome: 'completed', review: { verdict, criteria: [{ id: 'AC-01', status: 'met' }, { id: 'AC-02', status: 'unmet' }], findings, security: {} } })}\n\`\`\`\n`;

test('6.0.7: the final review gate fails closed, wherever the reviewer put its findings', async () => {
  const major = { id: 'agent:missing-permission', severity: 'major', message: 'AC-02 unmet: no permission entry', location: { file: 'App/src/Demo.PermissionSet.al', line: 3 } };
  // Findings inside review, as that reviewer wrote them.
  assert.deepStrictEqual(F.gating(F.reviewReport(NESTED_REVIEW([major, { severity: 'minor' }]))).map((f) => f.id), ['agent:missing-permission']);
  // The same finding at both levels counts once.
  assert.strictEqual(F.gating({ review: { verdict: 'NEEDS_REVISION', findings: [major] }, findings: [major] }).length, 1);
  // NEEDS_REVISION with nothing readable as blocker or major still gates, and names the unmet criteria.
  const bare = F.gating(F.reviewReport(NESTED_REVIEW([])));
  assert.strictEqual(bare.length, 1);
  assert.match(bare[0].message, /NEEDS_REVISION.*unmet criteria: AC-02/);
  // An approved review with minor findings does not gate.
  assert.strictEqual(F.gating(F.reviewReport(NESTED_REVIEW([{ severity: 'minor' }], 'APPROVED_WITH_RECOMMENDATIONS'))).length, 0);

  // End to end: the nested report gets its correction and a second review, and the log keeps the verdicts.
  const { root, dir } = project();
  let reviews = 0;
  const { run, calls } = await factory(root, script((c) => (c.role === 'spec-reviewer' ? { text: ++reviews === 1 ? NESTED_REVIEW([major]) : REVIEW() } : null)));
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.strictEqual(calls.filter((c) => c.role === 'spec-reviewer').length, 2);
  assert.ok(calls.some((c) => c.role === 'integrator' && /AC-02 unmet: no permission entry/.test(c.prompt)));
  const notes = JSON.parse(fs.readFileSync(path.join(dir, 'factory-run.json'), 'utf8')).runs.at(-1).steps.filter((s) => s.kind === 'review');
  assert.deepStrictEqual(notes.map((s) => [s.verdict, s.gating]), [['NEEDS_REVISION', 1], ['APPROVED', 0]]);
});

test('6.0.7: the reviewer is told whether a certified review follows, and the reporter only reports', async () => {
  const none = await factory(project().root, script());
  const reviewer = (r) => r.calls.find((c) => c.role === 'spec-reviewer').prompt;
  assert.match(reviewer(none), /No certified BCQuality review runs after you in this run/);
  assert.doesNotMatch(reviewer(none), /The certified BCQuality review runs after you/);
  assert.match(none.calls.find((c) => c.role === 'reporter').prompt, /You only report: do not run a build, a test, a review or the certified BCQuality review yourself/);
  const line = 'BCQuality certified review: certified | outcome completed | 1/1 leaves accepted | findings B0/M0/m0/i0 | validator PASS | 0.10 USD | x.verdict.json';
  const withOne = await factory(project().root, script(), { certified: `node -e "console.log('${line}')"` });
  assert.match(reviewer(withOne), /The certified BCQuality review runs after you\./);
});

test('no approved spec, no factory', async () => {
  const { root, dir } = project();
  fs.rmSync(path.join(dir, 'demo.spec.md'));
  const { run, calls } = await factory(root, script());
  assert.strictEqual(run.outcome, 'blocked');
  assert.match(run.reason, /no approved spec/);
  assert.strictEqual(calls.length, 0);
});

test('parsers: shared entries and the Review-Report block', () => {
  assert.deepStrictEqual(F.sharedEntries('### Shared File Entries\n- `App/x.al`: tabledata "A" = RIMD\n- none\n\n### Issues'), [{ file: 'App/x.al', line: 'tabledata "A" = RIMD' }]);
  assert.deepStrictEqual(F.sharedEntries('### Shared File Entries\n- none\n'), []);
  assert.strictEqual(F.reviewReport('no block'), null);
  assert.strictEqual(F.gating(F.reviewReport(REVIEW([{ severity: 'minor' }, { severity: 'blocker' }]))).length, 1);
});

test('claude host: one claude -p per role, agent, budget, plugin dirs, and the plan folder for worktrees', async () => {
  const { EventEmitter } = require('events');
  const seen = [];
  const spawn = (bin, args, opts) => {
    seen.push({ bin, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    setImmediate(() => { child.stdout.emit('data', JSON.stringify({ result: 'done', total_cost_usd: 0.42, session_id: 's1', is_error: false })); child.emit('close', 0); });
    return child;
  };
  const host = require('../tools/factory/hosts/claude').create({ spawn, model: 'sonnet', pluginDirs: ['/p/aldc', '/p/verify'], mode: 'agent' });
  const res = await host.run({ role: 'implementer', agent: 'aldc:al-implementer', prompt: 'build T-01', cwd: '/repo/.claude/worktrees/x', project: '/repo', budget: 3, timeoutMs: 1000 });
  assert.deepStrictEqual([res.ok, res.cost, res.text, res.session], [true, 0.42, 'done', 's1']);
  const a = seen[0].args;
  assert.deepStrictEqual(a.slice(0, 2), ['-p', 'build T-01']);
  assert.deepStrictEqual(a.slice(a.indexOf('--agent'), a.indexOf('--agent') + 2), ['--agent', 'aldc:al-implementer']);
  assert.deepStrictEqual(a.slice(a.indexOf('--max-budget-usd'), a.indexOf('--max-budget-usd') + 2), ['--max-budget-usd', '3']);
  assert.strictEqual(a.filter((x) => x === '--plugin-dir').length, 2);
  assert.ok(a.includes('--add-dir') && a.includes('/repo'));
  assert.strictEqual(seen[0].opts.env.ALDC_GATES, 'pre-approved');
  assert.strictEqual(seen[0].opts.cwd, '/repo/.claude/worktrees/x');
  // The main checkout needs no --add-dir; a role with no agent runs a plain prompt.
  await host.run({ role: 'reporter', agent: null, prompt: 'report', cwd: '/repo', project: '/repo' });
  assert.ok(!seen[1].args.includes('--agent') && !seen[1].args.includes('--add-dir'));
  // Default mode: the agent runs as a foreground subagent, so the plugin's subagent hooks apply.
  const d = require('../tools/factory/hosts/claude').create({ spawn });
  await d.run({ role: 'implementer', agent: 'aldc:al-implementer', prompt: 'build T-02', cwd: '/repo', project: '/repo' });
  assert.ok(!seen[2].args.includes('--agent'));
  assert.match(seen[2].args[1], /launch the subagent `aldc:al-implementer` in the foreground/);
  assert.match(seen[2].args[1], /--- brief ---\nbuild T-02\n--- end of brief ---/);
});

test('6.0.2: the certified review cost counts in the run total', async () => {
  assert.deepStrictEqual(F.certifiedSpend('noise\nBCQuality certified review: certified | outcome completed | 19/19 leaves accepted | findings B0/M1/m1/i0 | validator PASS | 3.41 USD | C:/p/.claude/audits/bcquality-certified-1.verdict.json\n'),
    { usd: 3.41, verdict: 'C:/p/.claude/audits/bcquality-certified-1.verdict.json' });
  assert.deepStrictEqual(F.certifiedSpend('certified-review: crashed'), { usd: 0, verdict: null });
  const { root } = project();
  const line = 'BCQuality certified review: certified | outcome completed | 1/1 leaves accepted | findings B0/M0/m0/i0 | validator PASS | 2.50 USD | x.verdict.json';
  const { run } = await factory(root, script(() => null), { certified: `node -e "console.log('${line}')"` });
  assert.strictEqual(run.outcome, 'finished', run.reason);
  const c = run.steps.find((s) => s.kind === 'certified' && 'cost' in s);
  assert.strictEqual(c.cost, 2.5);
  const roles = run.steps.filter((s) => s.kind === 'role').reduce((n, s) => n + (s.cost || 0), 0);
  assert.strictEqual(+run.cost.toFixed(4), +(roles + 2.5).toFixed(4));
});

test('6.0.4 (H2): the certified review gets the run budget left; with none left it is not launched', async () => {
  assert.deepStrictEqual(F.certifiedCommand('node "C:/x/certified-review.js" --project . --base {base}', { base: 'abc', left: 7.7 }),
    { command: 'node "C:/x/certified-review.js" --max-total-usd 7.70 --project . --base abc', capped: true });
  assert.strictEqual(F.certifiedCommand('node certified-review.js --max-total-usd 30 --base {base}', { base: 'b', left: 7.7 }).command, 'node certified-review.js --max-total-usd 7.70 --base b');
  assert.strictEqual(F.certifiedCommand('node certified-review.js --max-total-usd 3', { base: 'b', left: 7.7 }).command, 'node certified-review.js --max-total-usd 3.00');
  assert.deepStrictEqual(F.certifiedCommand('review --total {budget}', { base: 'b', left: 2.5 }), { command: 'review --total 2.50', capped: true });
  assert.strictEqual(F.certifiedCommand('other-review --base {base}', { base: 'b', left: 2.5 }).capped, false);
  assert.deepStrictEqual(F.certifiedSpend('BCQuality certified review: not-run | needs 26.07 USD for 20 calls, --max-total-usd is 7.70 USD | 0.00 USD | x.verdict.json'),
    { usd: 0, verdict: 'x.verdict.json', status: 'not-run', reason: 'needs 26.07 USD for 20 calls, --max-total-usd is 7.70 USD' });

  // A stand-in certified-review.js that records its arguments and answers not-run.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-certified-bin-'));
  const tool = path.join(bin, 'certified-review.js');
  fs.writeFileSync(tool, `require('fs').writeFileSync(${JSON.stringify(path.join(bin, 'argv.json'))}, JSON.stringify(process.argv.slice(2)));\nconsole.log('BCQuality certified review: not-run | needs 26.07 USD for 20 calls, --max-total-usd is ' + process.argv[process.argv.indexOf('--max-total-usd') + 1] + ' USD | 0.00 USD | v.verdict.json');\nprocess.exitCode = 1;\n`);
  const { root } = project();
  const { run } = await factory(root, script(() => null), { certified: `node "${tool}" --base {base}` });
  assert.strictEqual(run.outcome, 'finished', run.reason);
  const c = run.steps.find((s) => s.kind === 'certified' && 'budget' in s);
  const before = run.steps.slice(0, run.steps.indexOf(c)).reduce((n, s) => n + (s.cost || 0), 0);
  assert.strictEqual(c.budget, Math.floor((15 - before) * 100) / 100);
  assert.strictEqual(c.result, 'not-run');
  assert.match(c.reason, /needs 26\.07 USD/);
  const argv = JSON.parse(fs.readFileSync(path.join(bin, 'argv.json'), 'utf8'));
  assert.strictEqual(argv[argv.indexOf('--max-total-usd') + 1], c.budget.toFixed(2));

  // No budget left after the validation: the certified command is not launched at all.
  fs.rmSync(path.join(bin, 'argv.json'));
  const { root: r2 } = project();
  const broke = await factory(r2, script((x) => (x.role === 'validator' ? { text: VALIDATION(), cost: 100 } : null)), { certified: `node "${tool}" --base {base}` });
  const c2 = broke.run.steps.find((s) => s.kind === 'certified');
  assert.strictEqual(c2.result, 'not-run');
  assert.match(c2.reason, /no run budget left/);
  assert.ok(!fs.existsSync(path.join(bin, 'argv.json')));
});

test('6.0.4 (H6): the certified step records the review\'s token totals next to its USD', async () => {
  const line = 'BCQuality certified review: certified | outcome completed | 19/19 leaves accepted | findings B0/M2/m8/i0 | validator PASS | tokens in 64 / cache-write 4386746 / cache-read 2751223 / out 34210 | 18.16 USD | x.verdict.json';
  assert.deepStrictEqual(F.certifiedSpend(line), { usd: 18.16, verdict: 'x.verdict.json', tokens: { input: 64, cacheWrite: 4386746, cacheRead: 2751223, output: 34210 } });
  const { root } = project();
  const { run } = await factory(root, script(() => null), { certified: `node -e "console.log('${line.replace('18.16', '2.50')}')"` });
  assert.strictEqual(run.outcome, 'finished', run.reason);
  const c = run.steps.find((s) => s.kind === 'certified' && 'cost' in s);
  assert.strictEqual(c.cost, 2.5);
  assert.deepStrictEqual(c.tokens, { input: 64, cacheWrite: 4386746, cacheRead: 2751223, output: 34210 });
});

test('6.0.3: a worktree or a folder outside git stops the run before any role spends money', async () => {
  const { root } = project();
  const wt = path.join(root, '.aldc', 'worktrees', 'side');
  git(root, 'worktree', 'add', '-q', wt, '-b', 'side');
  fs.mkdirSync(path.join(wt, '.github', 'plans', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.github', 'plans', 'demo', 'demo.spec.md'), '# Spec\n');
  const inWorktree = await factory(wt, script());
  assert.strictEqual(inWorktree.run.outcome, 'blocked');
  assert.match(inWorktree.run.reason, /main checkout, not from a worktree/);
  assert.strictEqual(inWorktree.calls.length, 0, 'no researcher or cutter before the check');
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-nogit-'));
  fs.mkdirSync(path.join(bare, '.github', 'plans', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(bare, '.github', 'plans', 'demo', 'demo.spec.md'), '# Spec\n');
  const outside = await factory(bare, script());
  assert.strictEqual(outside.run.outcome, 'blocked');
  assert.match(outside.run.reason, /not a git repository/);
  assert.strictEqual(outside.calls.length, 0);
});

test('6.0.3: a wave that stays red is kept as a wip commit marked red, with the first error line of verify', async () => {
  const { root } = project();
  const check = path.join(root, 'check.js');
  fs.writeFileSync(check, `if (!require('fs').existsSync('App/src/T-01.Codeunit.al')) process.exit(0); console.log('compiling'); console.error('App/src/T-01.Codeunit.al(3,5): error AL0118: The name "Foo" does not exist'); process.exit(1)`);
  const crew = { ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools', 'factory', 'crew.json'), 'utf8')), caps: { budgetUsd: 15, hours: 2, retries: 0 } };
  const { run, calls } = await factory(root, script(), { verify: `node "${check}"`, crew });
  assert.strictEqual(run.outcome, 'blocked');
  assert.match(run.reason, /does not build/);
  assert.match(git(root, 'log', '-1', '--format=%s'), /^wip\(demo\): integrate T-01, T-02, T-03, build red \(blocked\)$/);
  const commit = run.steps.find((s) => s.kind === 'commit');
  assert.strictEqual(commit.red, true);
  const v = run.steps.filter((s) => s.kind === 'verify').at(-1);
  assert.strictEqual(run.steps.find((s) => s.kind === 'verify').stage, 'before any change');
  assert.strictEqual(v.result, 'fail');
  assert.match(v.error, /error AL0118/);
  // Permission entries are exact AL with the criteria's letters, and the integrator checks them.
  assert.ok(calls.filter((c) => c.role === 'implementer').every((c) => /exact AL to add/.test(c.prompt)));
  assert.ok(calls.some((c) => c.role === 'integrator' && /check its letters against tickets\/criteria\.md/.test(c.prompt)));
});

test('6.0.3: Git Bash paths in commands are rewritten for cmd.exe on Windows only', () => {
  const all = () => true;   // 6.0.4: a rewrite needs X:/<first segment> to exist; here it does
  assert.strictEqual(F.nativePaths('node "/c/Users/me/al-verify.js" --l1', 'win32', all), 'node "C:/Users/me/al-verify.js" --l1');
  assert.strictEqual(F.nativePaths('node /d/x.js --out=/e/o', 'win32', all), 'node D:/x.js --out=E:/o');
  assert.strictEqual(F.nativePaths('node "/c/Users/me/al-verify.js"', 'linux'), 'node "/c/Users/me/al-verify.js"');
  assert.strictEqual(F.nativePaths('node C:/a.js --l1', 'win32'), 'node C:/a.js --l1');
  assert.strictEqual(F.nativePaths(undefined, 'win32'), undefined);
  assert.strictEqual(F.firstError("node:internal\n  throw err;\nError: Cannot find module 'C:\\c\\Users'\n"), "Error: Cannot find module 'C:\\c\\Users'");
  assert.strictEqual(F.firstError('\n  only line \n'), 'only line');
});

test('6.0.4: a Validation-Report whose title sits inside the JSON block is read, and the run finishes', async () => {
  const rows = [{ req: 'REQ-01', verdict: 'covered' }];
  const inside = `Checked.\n\n\`\`\`json\n### Validation-Report (JSON)\n${JSON.stringify({ requirements: rows, summary: {} }, null, 2)}\n\`\`\`\n`;
  assert.deepStrictEqual(F.validationReport(inside).requirements, rows);
  assert.deepStrictEqual(F.validationReport(VALIDATION(rows)).requirements, rows);
  assert.strictEqual(F.validationReport('```json\n{"requirements":[]}\n```'), null);   // untitled: not a report
  assert.strictEqual(F.validationReport('### Validation-Report (JSON)\n```json\n{"summary":{}}\n```'), null);   // no requirements
  assert.strictEqual(F.validationReport('### Validation-Report (JSON)\n```al\ncodeunit 1 X {}\n```\n```json\n{"requirements":[]}\n```').requirements.length, 0);
  assert.strictEqual(F.reviewReport('```json\n### Review-Report (JSON)\n{"review":{"verdict":"APPROVED"},"findings":[]}\n```').review.verdict, 'APPROVED');
  const { root } = project();
  const { run } = await factory(root, script((c) => (c.role === 'validator' ? { text: inside } : null)));
  assert.strictEqual(run.outcome, 'finished');
  assert.strictEqual(run.steps.filter((s) => s.kind === 'validation').length, 1);
});
test('6.0.4: the first error line comes from the whole output, not the 6,000-character tail', async () => {
  const { root } = project();
  const check = path.join(root, 'check.js');
  fs.writeFileSync(check, `if (!require('fs').existsSync('App/src/T-01.Codeunit.al')) process.exit(0); console.log('App/src/T-01.Codeunit.al(3,5): error AL0118: The name "Foo" does not exist'); console.log('warning line '.repeat(1000)); process.exit(1)`);
  const crew = { ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools', 'factory', 'crew.json'), 'utf8')), caps: { budgetUsd: 15, hours: 2, retries: 0 } };
  const { run } = await factory(root, script(), { verify: `node "${check}"`, crew });
  const v = run.steps.filter((s) => s.kind === 'verify').at(-1);
  assert.match(v.error, /error AL0118/);
});

test('6.0.4: Git Bash paths are rewritten only when X:/<first segment> exists', () => {
  const seen = [];
  const exists = (p) => { seen.push(p); return p === 'C:/Users'; };
  assert.strictEqual(F.nativePaths('node "/c/Users/me/al-verify.js" --request-target "/v/health" --x=/c/nope/y', 'win32', exists),
    'node "C:/Users/me/al-verify.js" --request-target "/v/health" --x=/c/nope/y');
  assert.deepStrictEqual(seen, ['C:/Users', 'V:/health', 'C:/nope']);
  assert.strictEqual(F.nativePaths('curl /v/ --x', 'win32', () => true), 'curl /v/ --x');   // no segment: nothing to check
});

test('6.0.4: S3 risk domains with no test run leave a human sign-off list in factory-run.json and the report prompt', async () => {
  const { root, dir } = project();
  fs.writeFileSync(path.join(dir, 'demo.bcq-criteria.json'), JSON.stringify([
    { object: 'PermissionSet 50149 Demo', path: 'microsoft/knowledge/security/indirect-permissions-for-elevated-access.md', domain: 'security' },
    { object: 'Codeunit 50100 Feature T-01', path: 'microsoft/knowledge/finance/post-ledger-entries-through-posting-codeunits.md', domain: 'finance' },
    { object: 'Table 50110 Setup', path: 'microsoft/knowledge/data-modeling/setup-table-is-a-singleton.md', domain: 'data-modeling' },
  ]));
  const { run, calls } = await factory(root, script());
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.deepStrictEqual(run.signoff.map((x) => x.domain), ['permissions', 'posting']);
  assert.deepStrictEqual(run.signoff[0].objects, ['PermissionSet 50149 Demo']);
  assert.deepStrictEqual(run.signoff[1].criteria, ['microsoft/knowledge/finance/post-ledger-entries-through-posting-codeunits.md']);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'factory-run.json'), 'utf8')).runs.at(-1);
  assert.strictEqual(saved.signoff.length, 2);
  assert.match(calls.find((c) => c.role === 'reporter').prompt, /Human sign-off.*permissions, posting/);
  // Tests that ran green sign it; a spec without risk domains has nothing to sign.
  assert.deepStrictEqual(F.signoff(dir, 'demo', [{ kind: 'test', result: 'pass' }]), []);
  assert.deepStrictEqual(F.signoff(dir, 'other', []), []);
  const plain = project();
  const { run: r2, calls: c2 } = await factory(plain.root, script());
  assert.deepStrictEqual(r2.signoff, []);
  assert.doesNotMatch(c2.find((c) => c.role === 'reporter').prompt, /Human sign-off/);
});

test('6.0.4: an open hitl decision without a default stops the spec gate and the factory; a default does not', async () => {
  const TR = require('../tools/tickets/trace');
  const { root, dir } = project();
  const table = (dec01) => `# Spec\n\n## 8. Verification and Open Questions\n\n### Material decisions\n\n| ID | Decision | Mode | Default | Status |\n|---|---|---|---|---|\n| DEC-01 | Reuse the standard Commission % field or add our own | hitl | ${dec01} | open |\n| Q-01 | Posting preview creates no entry | hitl | no entry in preview | open |\n| SD-01 | Date filter uses ToDate | afk | - | open |\n| SD-02 | Entry immutable | hitl | - | decided |\n`;
  fs.writeFileSync(path.join(dir, 'demo.spec.md'), table('-'));
  const g = TR.gate(root, 'demo');
  assert.strictEqual(g.ok, false);
  assert.deepStrictEqual(g.blocking.map((r) => r.id), ['DEC-01']);
  assert.deepStrictEqual(g.defaulted.map((r) => r.id), ['Q-01']);
  const cli = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'tickets', 'trace.js'), 'gate', 'demo', '--project', root], { encoding: 'utf8' });
  assert.strictEqual(cli.status, 1);
  assert.match(cli.stdout, /DEC-01/);
  const blocked = await factory(root, script());
  assert.strictEqual(blocked.run.outcome, 'blocked');
  assert.match(blocked.run.reason, /not approvable.*DEC-01/);
  assert.strictEqual(blocked.calls.length, 0);   // before any role spends money
  // Recorded in decisions.md, the decision is taken; with a default, it would not block either.
  fs.writeFileSync(path.join(dir, 'decisions.md'), '# Decisions\n\n- DEC-01: B, own field Commission Rate % (human, 2026-12-04)\n');
  assert.strictEqual(TR.gate(root, 'demo').ok, true);
  fs.rmSync(path.join(dir, 'decisions.md'));
  fs.writeFileSync(path.join(dir, 'demo.spec.md'), table('B, own field'));
  assert.strictEqual(TR.gate(root, 'demo').ok, true);
  const { run } = await factory(root, script());
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.deepStrictEqual(run.steps.find((s) => s.kind === 'spec-gate').defaulted, ['DEC-01', 'Q-01']);
  // A spec without the table (pre-6.0.4) is not gated.
  assert.strictEqual(TR.gate(project().root, 'demo').gated, false);
});

test('6.0.4: a SPEC gate line in decisions.md names a blocking decision without taking it', () => {
  const TR = require('../tools/tickets/trace');
  const { root, dir } = project();
  fs.writeFileSync(path.join(dir, 'demo.spec.md'), '| ID | Decision | Mode | Default | Status |\n|---|---|---|---|---|\n| DEC-01 | Field clash | hitl | - | open |\n');
  fs.writeFileSync(path.join(dir, 'decisions.md'), '# Decisions: demo\n\n- SPEC gate demo [SPEC-01] (2026-12-04): blocked by DEC-01; spec stays Draft\n');
  assert.deepStrictEqual(TR.gate(root, 'demo').blocking.map((r) => r.id), ['DEC-01']);
  fs.appendFileSync(path.join(dir, 'decisions.md'), '- DEC-01: B, own field (human)\n- SPEC gate demo [SPEC-01] (2026-12-04): approved by Javi\n');
  assert.strictEqual(TR.gate(root, 'demo').ok, true);
});

// ── Host-neutral core (phase 0 of the Copilot port) ──────────────────────────────────
test('work.dir: project aldc.yaml and ALDC_WORK_DIR move the worktrees; the folder is never integrated and holds the gate evidence', async () => {
  const L = require('../tools/tickets/lib');
  const I = require('../tools/tickets/integrate');
  const { root, dir } = project();
  assert.deepStrictEqual(L.workDir(root), { dir: '.aldc', source: 'default' });
  fs.writeFileSync(path.join(root, 'aldc.yaml'), 'work:\n  dir: ".factory/"\n');
  assert.deepStrictEqual(L.workDir(root), { dir: '.factory', source: 'project aldc.yaml' });
  // A value that would leave the project, or hide all of it, is not taken.
  for (const bad of ['..', '/tmp/x', '.git', '.', 'a/../b']) {
    fs.writeFileSync(path.join(root, 'aldc.yaml'), `work:\n  dir: "${bad}"\n`);
    assert.strictEqual(L.workDir(root).dir, '.aldc', bad);
  }
  fs.writeFileSync(path.join(root, 'aldc.yaml'), 'work:\n  dir: ".factory"\n');
  git(root, 'add', 'aldc.yaml'); git(root, ...ID, 'commit', '-qm', 'config');
  // Each implementer leaves gate state in its worktree: T-01 in the working folder, T-02 under .claude,
  // where aldc-verify writes it whatever the working folder is.
  const s = script((c) => (c.role === 'implementer' ? { cost: 0.5,
    files: { [`App/src/${c.ticket}.Codeunit.al`]: `codeunit ${RANGES[c.ticket]} "Feature ${c.ticket}"\n{\n}\n`,
      [`${c.ticket === 'T-01' ? '.factory' : '.claude'}/.aldc-verify/state.json`]: JSON.stringify({ lastGreen: true, history: [{ ok: true }] }) },
    text: `## ${c.ticket} Implementation Summary\n\n### Shared File Entries\n- none\n` } : null));
  const { run, calls } = await factory(root, s);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.ok(calls.filter((c) => c.role === 'implementer').every((c) => /[\\/]\.factory[\\/]worktrees[\\/]factory-T-0\d-1$/.test(c.cwd)));
  assert.match(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.factory\/worktrees\/$/m);
  const rec = JSON.parse(fs.readFileSync(path.join(dir, 'tickets', 'T-01.integration.json'), 'utf8'));
  assert.deepStrictEqual(rec.gate, { lastGreen: true, history: [{ ok: true }] });
  assert.deepStrictEqual(rec.files, ['App/src/T-01.Codeunit.al']);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tickets', 'T-02.integration.json'), 'utf8')).gate, { lastGreen: true, history: [{ ok: true }] }, 'the gate state aldc-verify leaves under .claude');
  assert.strictEqual(git(root, 'ls-files', '.factory', '.claude'), '', 'nothing of the working folder or the gate state is on the branch');
  assert.deepStrictEqual(L.unshipped(root), ['.factory', '.github/plans', '.github/audits', '.claude', '.agents', '.aldc']);
  // The environment wins over the file, for one run.
  process.env.ALDC_WORK_DIR = '.run';
  try { assert.deepStrictEqual(L.workDir(root), { dir: '.run', source: 'ALDC_WORK_DIR' }); assert.strictEqual(I.worktreesRoot(root), path.join(root, '.run', 'worktrees')); }
  finally { delete process.env.ALDC_WORK_DIR; }
});

// ── 6.0.9: third run of cronus-042 on Copilot CLI (Windows) ──────────────────────────────────────
const CREW0 = () => ({ ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools', 'factory', 'crew.json'), 'utf8')), caps: { budgetUsd: 15, hours: 2, retries: 2 } });
const MISSING = `node:internal/modules/cjs/loader:1228\n  throw err;\n  ^\n\nError: Cannot find module 'C:\\scripts\\al-verify.js'\n`;

test('6.0.9: a verify command that cannot run stops the run before any role, and a red build before any change does too', async () => {
  assert.strictEqual(F.cannotRun(1, MISSING), "Error: Cannot find module 'C:\\scripts\\al-verify.js'");
  assert.match(F.cannotRun(9009, "'nod' is not recognized as an internal or external command,\noperable program or batch file."), /not recognized/);
  assert.match(F.cannotRun(127, 'sh: 1: nod: not found'), /not found/);
  assert.strictEqual(F.cannotRun(1, 'App/src/A.al(3,5): error AL0118: The name "Foo" does not exist'), null);
  assert.strictEqual(F.cannotRun(1, 'Cannot find module mentioned\nApp/src/A.al(3,5): error AL0118: x'), null);   // the compiler ran
  assert.strictEqual(F.cannotRun(1, '2 tests failed'), null);
  const a = project();
  const gone = await factory(a.root, script(), { verify: `node "${path.join(a.root, 'no-such-script.js')}" --l1`, crew: CREW0() });
  assert.strictEqual(gone.run.outcome, 'blocked');
  assert.match(gone.run.reason, /^the verify command could not run: .*Cannot find module/);
  assert.match(gone.run.reason, /No fixer was sent: correct the command \(--verify\)/);
  assert.deepStrictEqual(gone.calls.filter((c) => c.role !== 'retro'), [], 'no role was paid for');
  const v = gone.run.steps.find((s) => s.kind === 'verify');
  assert.strictEqual(v.result, 'cannot-run'); assert.strictEqual(v.stage, 'before any change');
  const b = project();
  fs.writeFileSync(path.join(b.root, 'red.js'), `console.error('App/src/Old.al(1,1): error AL0104: Syntax error'); process.exit(1)`);
  const red = await factory(b.root, script(), { verify: `node "${path.join(b.root, 'red.js')}"`, crew: CREW0() });
  assert.strictEqual(red.run.outcome, 'blocked');
  assert.match(red.run.reason, /^the build is red before the factory changes anything: .*error AL0104/);
  assert.deepStrictEqual(red.calls.filter((c) => c.role !== 'retro'), []);
});

test('6.0.9: a command that stops running after the merge costs no fixer; the tickets stay in progress and the next run resumes at the build', async () => {
  const { root, dir } = project();
  const check = path.join(root, 'check.js');
  // Runs on the untouched checkout; once the tickets are merged it fails as a missing script does.
  fs.writeFileSync(check, `if (!require('fs').existsSync('App/src/T-01.Codeunit.al')) process.exit(0); console.error(${JSON.stringify(MISSING)}); process.exit(1)`);
  const first = await factory(root, script(), { verify: `node "${check}"`, crew: CREW0() });
  assert.strictEqual(first.run.outcome, 'blocked');
  assert.match(first.run.reason, /the verify command could not run: Error: Cannot find module/);
  assert.match(first.run.reason, /the merged tickets stay in progress, and the next run resumes at the build/);
  assert.strictEqual(first.calls.filter((c) => c.role === 'integrator' && /Fix this/.test(c.prompt)).length, 0, 'no fixer for a command that cannot run');
  assert.deepStrictEqual(T.summary(root, 'demo').in_progress, ['T-01', 'T-02', 'T-03']);
  assert.match(git(root, 'log', '-1', '--format=%s'), /^wip\(demo\): wave 1, build not checked$/);
  assert.match(fs.readFileSync(path.join(dir, 'blocked.md'), 'utf8'), /in progress T-01, T-02, T-03; blocked none/);
  fs.writeFileSync(check, 'process.exit(0)');
  const second = await factory(root, script(), { verify: `node "${check}"`, crew: CREW0() });
  assert.strictEqual(second.run.outcome, 'finished', second.run.reason);
  assert.deepStrictEqual(second.run.steps.find((s) => s.kind === 'resume').merged, ['T-01', 'T-02', 'T-03']);
  assert.strictEqual(second.calls.filter((c) => c.role === 'implementer').length, 0, 'nothing is built twice');
  assert.ok(!second.run.steps.some((s) => s.kind === 'verify' && s.stage), 'the check before any change is for a first run');
  assert.deepStrictEqual(T.summary(root, 'demo').done, ['T-01', 'T-02', 'T-03']);
});

test('6.0.9: tickets blocked by a red build after their merge are checked again by the next run', async () => {
  const { root, dir } = project();
  const check = path.join(root, 'check.js');
  fs.writeFileSync(check, `if (!require('fs').existsSync('App/src/T-01.Codeunit.al')) process.exit(0); console.error('App/src/T-01.Codeunit.al(3,5): error AL0118: The name "Foo" does not exist'); process.exit(1)`);
  const crew = { ...CREW0(), caps: { budgetUsd: 15, hours: 2, retries: 0 } };
  const first = await factory(root, script(), { verify: `node "${check}"`, crew });
  assert.strictEqual(first.run.outcome, 'blocked');
  assert.deepStrictEqual(T.summary(root, 'demo').blocked, ['T-01', 'T-02', 'T-03']);
  // The cause is fixed (here: the command); before 6.0.9 the next run stopped at "blocked tickets".
  fs.writeFileSync(check, 'process.exit(0)');
  const second = await factory(root, script(), { verify: `node "${check}"`, crew });
  assert.strictEqual(second.run.outcome, 'finished', second.run.reason);
  assert.deepStrictEqual(second.run.steps.find((s) => s.kind === 'resume').recheck, ['T-01', 'T-02', 'T-03']);
  assert.strictEqual(second.calls.filter((c) => c.role === 'implementer').length, 0);
  assert.match(fs.readFileSync(path.join(dir, 'tickets', 'T-01.result.md'), 'utf8'), /\*\*Status:\*\* done .* \*\*Wave:\*\* resumed/);
  // 6.0.10: what the first run left does not outlive the run that gets past it.
  assert.ok(fs.existsSync(path.join(dir, 'blocked.md')) === false, 'blocked.md of the first run is gone');
  assert.deepStrictEqual(second.run.steps.find((s) => s.kind === 'unblocked').removed, 'blocked.md');
  assert.ok(!first.run.steps.some((s) => s.kind === 'unblocked'));
  for (const id of ['T-01', 'T-02', 'T-03']) assert.match(fs.readFileSync(path.join(dir, 'tickets', `${id}.result.md`), 'utf8'), /\*\*Review:\*\* final review APPROVED \(demo-review-final\.json\)/);
  assert.match(second.calls.find((c) => c.role === 'reporter').prompt, /The run is still open while you write, so its outcome in factory-run\.json reads "running"/);
});

test('6.0.9: shared-file entries are read in the shapes implementers write them', () => {
  const U = 'src/Security/BRIUser.PermissionSet.al', A = 'src/Security/BRIAdmin.PermissionSet.al', L = 'page "BRI Add Comment" = X;';
  const both = [{ file: U, line: L }, { file: A, line: L }];
  const S = (body) => `## T-02 Implementation Summary\n\n### Shared File Entries\n${body}\n\n### Issues / Notes\n- none: really\n`;
  assert.deepStrictEqual(F.sharedEntries(S(`- ${U}: ${L}\n- ${A}: ${L}`)), both);
  assert.deepStrictEqual(F.sharedEntries(S(`- \`${U}\` (permissionset 50923 "BRI-USER"): \`${L}\`\n- **${A}** (50922): \`${L}\``)), both);
  assert.deepStrictEqual(F.sharedEntries(S(`- \`${U}\`:\n  - \`${L}\`\n- \`${A}\`\n  - ${L}`)), both);
  assert.deepStrictEqual(F.sharedEntries(S(`\`${U}\`:\n\`\`\`al\n${L}\n\`\`\`\n\`\`\`al\n// ${A}\n${L}\n\`\`\``)), both);
  assert.deepStrictEqual(F.sharedEntries(S(`| File | Line |\n|---|---|\n| \`${U}\` | \`${L}\` |\n| ${A} | ${L} |`)), both);
  assert.deepStrictEqual(F.sharedEntries(S(`- ${U}: ${L}\r\n- ${A}: ${L}`).replace(/\n/g, '\r\n')), both);
  assert.deepStrictEqual(F.sharedEntries(S('- none')), []);
  assert.deepStrictEqual(F.sharedEntries(S('Both permission sets need execute on the new page.')), []);
  assert.strictEqual(F.sharedSection(S('Both permission sets need execute on the new page.')), 'Both permission sets need execute on the new page.');
  assert.strictEqual(F.sharedSection('Done.'), null);
  // A path into the worktree, or an absolute one, is the ticket's own shared file.
  assert.strictEqual(F.declaredName('C:\\work\\P\\.claude\\worktrees\\factory-T-02-1\\src\\Security\\BRIUser.PermissionSet.al', [A, U]), U);
  assert.strictEqual(F.declaredName('./' + A, [A, U]), A);
  assert.strictEqual(F.declaredName('App/Other.al', [A, U]), 'App/Other.al');
});

test('6.0.9: a ticket that lists shared files and gives no readable entry is handed to the integration step with its ticket', async () => {
  const { root, dir } = project();
  const prose = '## T-02 Implementation Summary\n\n### Shared File Entries\nThe permission set needs execute on the new codeunit; I did not touch it.\n\n### Issues / Notes\n- none\n';
  const { run, calls } = await factory(root, script((c) => (c.role === 'implementer' && c.ticket === 'T-02' ? { cost: 0.5, files: { 'App/src/T-02.Codeunit.al': 'codeunit 50110 "Feature T-02"\n{\n}\n' }, text: prose }
    : c.role === 'implementer' && c.ticket === 'T-03' ? { cost: 0.5, files: { 'App/src/T-03.Codeunit.al': 'codeunit 50120 "Feature T-03"\n{\n}\n' }, text: 'Done.' } : null)));
  assert.strictEqual(run.outcome, 'finished', run.reason);
  const brief = calls.find((c) => c.role === 'integrator').prompt;
  assert.match(brief, /Apply exactly these shared-file entries/);
  assert.match(brief, /- App\/src\/Demo\.PermissionSet\.al: codeunit "Feature T-01" = X/);
  assert.match(brief, /Ticket T-02 lists these shared files, and its implementer gave no entry for them that the runner could read: App\/src\/Demo\.PermissionSet\.al\./);
  assert.match(brief, /> The permission set needs execute on the new codeunit; I did not touch it\./);
  assert.match(brief, /Ticket T-03 lists these shared files[^\n]*\nIts answer had no "Shared File Entries" section\./);
  assert.match(brief, /Read the ticket \(.*T-03\.md\) and the code it merged/);
  const logged = run.steps.filter((s) => s.kind === 'shared');
  const t2 = logged.find((s) => s.ticket === 'T-02' && s.handed);
  assert.strictEqual(t2.section, 'present'); assert.strictEqual(t2.handed, 'integrator');
  assert.match(t2.written, /The permission set needs execute/);
  assert.strictEqual(logged.find((s) => s.ticket === 'T-03' && s.handed).section, 'missing');
  assert.deepStrictEqual(logged.find((s) => s.ticket === 'T-02' && s.by === 'integrator').changed, [PERMS]);
  assert.match(fs.readFileSync(path.join(dir, 'tickets', 'T-02.result.md'), 'utf8'), /none the runner could read from the implementer; the integration step added them from the ticket \| App\/src\/Demo\.PermissionSet\.al/);
  assert.match(fs.readFileSync(path.join(dir, 'tickets', 'T-01.result.md'), 'utf8'), /\| Shared file entries \| applied in the integration step \|/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tickets', 'T-02.shared.json'), 'utf8'))[0].open, true);
});

test('6.0.9: with no verify command the CLI offers aldc-verify when it is installed beside the plugin; "none" turns the build check off', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-plugins-'));
  const put = (...p) => { const d = path.join(home, ...p, 'scripts'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'al-verify.js'), 'process.exit(0)'); return path.join(d, 'al-verify.js'); };
  // Copilot CLI: plugins side by side.
  const direct = path.join(home, 'installed-plugins', '_direct');
  fs.mkdirSync(path.join(direct, 'javiarmesto--ALDC-AL-Development-Collection--claude-plugin-b454c3fb'), { recursive: true });
  assert.strictEqual(F.findVerify(path.join(direct, 'javiarmesto--ALDC-AL-Development-Collection--claude-plugin-b454c3fb'), {}), null);
  const beside = put('installed-plugins', '_direct', 'javiarmesto--aldc-verify-plugin-0dcbec2b');
  assert.strictEqual(F.findVerify(path.join(direct, 'javiarmesto--ALDC-AL-Development-Collection--claude-plugin-b454c3fb'), {}), beside);
  // A plugin cache: <cache>/<marketplace>/<plugin>/<version>; the highest version wins.
  put('cache', 'aldc-verify-marketplace', 'aldc-verify', '0.4.3');
  const newest = put('cache', 'aldc-verify-marketplace', 'aldc-verify', '0.4.10');
  fs.mkdirSync(path.join(home, 'cache', 'aldc-marketplace', 'aldc', '6.0.9'), { recursive: true });
  assert.strictEqual(F.findVerify(path.join(home, 'cache', 'aldc-marketplace', 'aldc', '6.0.9'), {}), newest);
  // ALDC_VERIFY_ROOT names the folder outright; a wrong one finds nothing.
  assert.strictEqual(F.findVerify('/nowhere/aldc', { ALDC_VERIFY_ROOT: path.dirname(path.dirname(beside)) }), beside);
  assert.strictEqual(F.findVerify(path.join(home, 'cache', 'aldc-marketplace', 'aldc', '6.0.9'), { ALDC_VERIFY_ROOT: path.join(home, 'empty') }), null);
  assert.strictEqual(F.verifyCommand(beside), `node "${beside}" --l1`);
  assert.strictEqual(F.verifyCommand(null), null);
  // The runner uses what the caller found only when no command was given, and logs where it came from.
  const a = project();
  const offered = await factory(a.root, script(), { findVerify: () => F.verifyCommand(beside) });
  assert.strictEqual(offered.run.outcome, 'finished', offered.run.reason);
  assert.deepStrictEqual(offered.run.steps.find((s) => s.kind === 'verify-command'), { at: offered.run.steps.find((s) => s.kind === 'verify-command').at, kind: 'verify-command', source: 'aldc-verify', command: `node "${beside}" --l1` });
  assert.ok(offered.run.steps.filter((s) => s.kind === 'verify').every((s) => s.result === 'pass'));
  // aldc-verify installed where it cannot compile (it answers 3: no compiler): dropped, the build is not-run.
  const c = project();
  const nocompiler = path.join(home, 'no-compiler.js');
  fs.writeFileSync(nocompiler, `console.log('aldc-verify L1: not-run, no AL compiler found'); process.exit(3)`);
  const dropped = await factory(c.root, script(), { findVerify: () => `node "${nocompiler}"` });
  assert.strictEqual(dropped.run.outcome, 'finished', dropped.run.reason);
  assert.match(dropped.run.steps.find((s) => s.kind === 'verify-command').dropped, /no AL compiler found/);
  assert.strictEqual(dropped.run.steps.filter((s) => s.kind === 'verify').at(-1).result, 'not-run');
  const b = project();
  const off = await factory(b.root, script(), { verify: 'none', findVerify: () => { throw new Error('not asked'); } });
  assert.strictEqual(off.run.outcome, 'finished', off.run.reason);
  assert.ok(off.run.steps.filter((s) => s.kind === 'verify').every((s) => s.result === 'not-run'));
  assert.ok(!off.run.steps.some((s) => s.kind === 'verify-command'));
});

// 6.0.11: what Javier's first complete run on Windows from a new project showed (cronus-042, 6.0.10).
const APPROVED_WITH = (findings, verdict = 'APPROVED_WITH_RECOMMENDATIONS') => `Done.\n\n### Review-Report (JSON)\n\n\`\`\`json\n${JSON.stringify({ review: { verdict, security: {} }, findings })}\n\`\`\`\n`;
const TOOLTIP = { id: 'native:style:cue-tooltip-wording', severity: 'minor', actionable: true, message: 'The ToolTip has no punctuation after "you"', location: { file: 'App/src/T-01.Codeunit.al', line: 2 }, 'fix-hint': 'Add the missing sentence break.', 'suggested-code': "ToolTip = 'Specifies the incidents assigned to you. Resolved ones are excluded.';" };
const NOT_FIXABLE = { id: 'agent:tests-not-run', severity: 'minor', actionable: false, message: 'No test ran' };
const NOTE = { id: 'agent:note', severity: 'info', message: 'The reviewer did not run the build' };

test('6.0.11: the minor findings of an approved review get one correction and one more review', async () => {
  const { root, dir } = project();
  let reviews = 0;
  const s = script((c) => {
    if (c.role === 'spec-reviewer') return { cost: 0.4, text: APPROVED_WITH(++reviews === 1 ? [TOOLTIP, NOT_FIXABLE, NOTE] : [{ ...TOOLTIP, id: 'native:style:another' }]) };
    if (c.role === 'integrator' && /left these minor findings/.test(c.prompt)) return { cost: 0.1, files: { 'App/src/T-01.Codeunit.al': 'codeunit 50100 "Feature T-01"\n{\n    // tooltip corrected\n}\n' } };
    return null;
  });
  const { run, calls } = await factory(root, s);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.strictEqual(F.minorFindings(F.reviewReport(APPROVED_WITH([TOOLTIP, NOT_FIXABLE, NOTE, TOOLTIP]))).length, 1);
  const brief = calls.find((c) => c.role === 'integrator' && /left these minor findings/.test(c.prompt)).prompt;
  assert.match(brief, /- The ToolTip has no punctuation after "you" \(App\/src\/T-01\.Codeunit\.al:2\)\n {2}Fix hint: Add the missing sentence break\.\n {2}Suggested code: ToolTip = 'Specifies the incidents assigned to you\./);
  assert.doesNotMatch(brief, /No test ran|did not run the build/);
  const logged = run.steps.filter((x) => x.kind === 'review');
  assert.strictEqual(logged.length, 2, 'one more review, and the minor findings of that one are only reported');
  assert.deepStrictEqual([logged[0].minor, logged[0].minorCorrection], [['native:style:cue-tooltip-wording'], 'sent to the integration step']);
  assert.deepStrictEqual([logged[1].minor, logged[1].minorCorrection], [['native:style:another'], 'not made: one correction already made']);
  const fix = run.steps.find((x) => x.kind === 'minor-correction');
  assert.deepStrictEqual([fix.result, fix.files], ['committed', ['App/src/T-01.Codeunit.al']]);
  assert.match(git(root, 'log', '--format=%s', '-1'), /^fix\(demo\): final review recommendations$/);
  assert.match(git(root, 'show', 'HEAD:App/src/T-01.Codeunit.al'), /tooltip corrected/);
  assert.ok(!calls.some((c) => c.role === 'integrator' && /build is red/.test(c.prompt)), 'no fixer for a correction of minor findings');
  // The report file is the last review's, and the ticket results name its verdict.
  assert.match(fs.readFileSync(path.join(dir, 'demo-review-final.json'), 'utf8'), /native:style:another/);
  // Entries that were read are in the log, and the wave says how many tickets ran at once.
  const shared = run.steps.filter((x) => x.kind === 'shared' && !x.by);
  assert.deepStrictEqual(shared.map((x) => [x.ticket, x.entries, x.files]).sort(), [['T-01', 1, [PERMS]], ['T-02', 1, [PERMS]], ['T-03', 1, [PERMS]]]);
  const wave = run.steps.find((x) => x.kind === 'wave');
  assert.ok(wave.parallel <= wave.tickets.length, `parallel ${wave.parallel} for ${wave.tickets.length} tickets`);
});

test('6.0.11: a correction of minor findings never stops a run: it can be turned off, change nothing, fail to build or be skipped for the budget', async () => {
  const minor = (extra = () => null) => script((c) => extra(c) || (c.role === 'spec-reviewer' ? { cost: 0.4, text: APPROVED_WITH([TOOLTIP]) } : null));
  const review = (run) => run.steps.filter((x) => x.kind === 'review');
  // Turned off: one review, and the finding stays in the review file.
  const off = await factory(project().root, minor(), { minor: 'report' });
  assert.strictEqual(off.run.outcome, 'finished', off.run.reason);
  assert.deepStrictEqual(review(off.run).map((x) => x.minorCorrection), ['not made: turned off (minor: report)']);
  assert.ok(!off.calls.some((c) => /left these minor findings/.test(c.prompt)));
  // The integration step changes nothing: no second review.
  const none = await factory(project().root, minor((c) => (c.role === 'integrator' && /left these minor findings/.test(c.prompt) ? { text: 'Left as it is: a design decision.' } : null)));
  assert.strictEqual(none.run.outcome, 'finished', none.run.reason);
  assert.strictEqual(none.run.steps.find((x) => x.kind === 'minor-correction').result, 'no change');
  assert.strictEqual(review(none.run).length, 1);
  // The correction does not build: it is set aside in a stash, no fixer is sent, and the run finishes.
  const { root } = project();
  const check = path.join(root, 'check.js');
  fs.writeFileSync(check, `if (require('fs').existsSync('App/src/Polish.Codeunit.al')) { console.error('App/src/Polish.Codeunit.al(1,1): error AL0104: Syntax error'); process.exit(1); }`);
  const red = await factory(root, minor((c) => (c.role === 'integrator' && /left these minor findings/.test(c.prompt) ? { files: { 'App/src/Polish.Codeunit.al': 'broken' } } : null)), { verify: `node "${check}"` });
  assert.strictEqual(red.run.outcome, 'finished', red.run.reason);
  const aside = red.run.steps.find((x) => x.kind === 'minor-correction');
  assert.deepStrictEqual([aside.result, aside.reason, aside.files], ['set aside', 'the build is red with it', ['App/src/Polish.Codeunit.al']]);
  assert.ok(!fs.existsSync(path.join(root, 'App', 'src', 'Polish.Codeunit.al')));
  assert.match(git(root, 'stash', 'list'), /correction of minor review findings that did not build/);
  assert.ok(!red.calls.some((c) => c.role === 'integrator' && /build is red/.test(c.prompt)));
  assert.strictEqual(review(red.run).length, 1);
  // Not enough budget left for a correction, a review and the rest: reported, not corrected.
  // A review of 2 USD leaves 5.3 of 9.5: less than the three times its cost that the correction asks for.
  const crew = { ...CREW0(), caps: { budgetUsd: 9.5, hours: 2, retries: 2 } };
  const poor = await factory(project().root, script((c) => (c.role === 'spec-reviewer' ? { cost: 2, text: APPROVED_WITH([TOOLTIP]) } : null)), { crew });
  assert.strictEqual(poor.run.outcome, 'finished', poor.run.reason);
  assert.deepStrictEqual(review(poor.run).map((x) => x.minorCorrection), ['not made: not enough of the run budget left']);
});

test('6.0.11: the reporter is given the cost so far, and the runner writes the run total under the report', async () => {
  const { root, dir } = project();
  const s = script((c) => (c.role === 'reporter' ? { cost: 0.1, files: { '.github/plans/demo/demo-complete.md': '# Done\n\nCost: about 2.6 USD.\n\n**Factory cost (written by the runner):** 9.99 USD and 1 s in the run that finished. Source: factory-run.json.\n' } } : null));
  const { run, calls } = await factory(root, s);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  // 0.2 + 0.3 + 3 x 0.5 + 0.2 + 0.4 before the reporter, over 8 role steps (the validator costs nothing here).
  assert.match(calls.find((c) => c.role === 'reporter').prompt, /the runner's own sum so far is 2\.60 USD over 8 role steps\. Give that figure as the cost up to the report and do not add the costs up yourself/);
  const report = fs.readFileSync(path.join(dir, 'demo-complete.md'), 'utf8');
  assert.strictEqual(report.match(/Factory cost \(written by the runner\)/g).length, 1, 'one line, replaced when it is there');
  assert.match(report, /^# Done\n\nCost: about 2\.6 USD\.\n\n\*\*Factory cost \(written by the runner\):\*\* 2\.70 USD and \d+ s in the run that finished\. Source: factory-run\.json\.\n$/);
  assert.strictEqual(run.cost, 2.7);
});

test('the branch carries what ships: not the plans, the audits, or what another host left in the project', async () => {
  const { root } = project();
  // The same project was worked from another host before: its plans are still on disk, untracked.
  fs.mkdirSync(path.join(root, '.claude', 'plans', 'other'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'plans', 'other', 'other.spec.md'), '# Spec\n');
  fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
  const s = script((c) => (c.role === 'integrator' ? { files: { [PERMS]: 'permissionset 50149 "Demo"\n{\n}\n', '.github/workflows/build.yml': 'name: build\n' } } : null));
  const { run } = await factory(root, s);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.deepStrictEqual(git(root, 'ls-files').split('\n'), ['.github/workflows/build.yml', 'App/app.json', PERMS, 'App/src/T-01.Codeunit.al', 'App/src/T-02.Codeunit.al', 'App/src/T-03.Codeunit.al']);
  // The run's own files stay on disk for the next run and for the person who commits them.
  assert.match(git(root, 'status', '--porcelain', '-uall'), /\?\? \.github\/plans\/demo\/factory-run\.json/);
  assert.match(git(root, 'status', '--porcelain', '-uall'), /\?\? \.claude\/plans\/other\/other\.spec\.md/);
});

test('plans versioned by hand: the retro keeps what it writes in its plan folder; code it touched is put back', async () => {
  const { root, dir } = project();
  fs.writeFileSync(path.join(dir, 'retro.md'), '# Retro of an earlier run\n');
  git(root, 'add', '.github/plans/demo/demo.spec.md'); git(root, 'add', '.github/plans/demo/retro.md'); git(root, ...ID, 'commit', '-qm', 'plans');
  const s = script((c) => (c.role === 'retro' ? { files: { '.github/plans/demo/retro.md': '# Retro of this run\n', 'App/app.json': '{}' } } : null));
  const { run } = await factory(root, s);
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.deepStrictEqual(run.steps.at(-1), { ...run.steps.at(-1), kind: 'retro', result: 'written', reverted: ['App/app.json'] });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'retro.md'), 'utf8'), '# Retro of this run\n');
  assert.match(fs.readFileSync(path.join(root, 'App', 'app.json'), 'utf8'), /idRanges/);
  // The tracked plan files were changed by the run and are still not on the branch.
  assert.strictEqual(git(root, 'log', '--format=%s', '--', '.github/plans').trim(), 'plans');
});

test('crew: a role resolves the agent of the host that runs it; a host with no entry runs a plain prompt', async () => {
  const as = async (name) => {
    const { root } = project();
    const calls = [];
    const host = { ...fake.create({ script: script(), calls }), name };
    const run = await F.runFactory({ project: root, req: 'demo', host });
    assert.strictEqual(run.outcome, 'finished', run.reason);
    return Object.fromEntries(calls.map((c) => [c.role, c.agent]));
  };
  assert.deepStrictEqual(await as('copilot'), { researcher: 'aldc:al-researcher', cutter: null, implementer: 'aldc:al-implementer', integrator: 'aldc:al-implementer', 'spec-reviewer': 'aldc:al-reviewer', validator: 'aldc:al-reviewer', reporter: null, retro: null });
  assert.strictEqual((await as('claude')).implementer, 'aldc:al-implementer');
  assert.ok(Object.values(await as('other')).every((a) => a === null));
});

// ── Copilot CLI host (phase 1). The records below have the shape Copilot CLI 1.0.124 printed offline. ──
const jsonl = (...recs) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
const COPILOT_OK = (text, session = 's-1') => jsonl(
  { type: 'session.start', data: { sessionId: session, copilotVersion: '1.0.124' } },
  { type: 'assistant.message', data: { content: '', toolRequests: [{ name: 'create' }] } },
  { type: 'tool.execution_complete', data: { success: true } },
  { type: 'assistant.message_delta', ephemeral: true, data: { deltaContent: 'ignored' } },
  { type: 'assistant.message', data: { content: text, toolRequests: [] } },
  { type: 'result', sessionId: session, exitCode: 0, usage: { premiumRequests: 0 } });

/** A delegating session: the agent's records carry its agentId, the session's own do not. */
const COPILOT_DELEGATED = (text, agent, session = 's-1') => jsonl(
  { type: 'session.start', data: { sessionId: session, copilotVersion: '1.0.124' } },
  { type: 'subagent.started', agentId: 'a-1', data: { agentName: agent } },
  { type: 'assistant.message', agentId: 'a-1', data: { content: '', toolRequests: [{ name: 'create' }] } },
  { type: 'assistant.message', agentId: 'a-1', data: { content: text, toolRequests: [] } },
  { type: 'subagent.completed', agentId: 'a-1', data: { agentName: agent } },
  { type: 'assistant.message', data: { content: 'delegated', toolRequests: [] } },
  { type: 'result', sessionId: session, exitCode: 0, usage: { premiumRequests: 0 } });
const BRIEF = /--- brief ---\n([\s\S]*)\n--- end of brief ---/;

/** A fake `copilot`: records the call, writes the usage file it was asked for, prints `stdout`. */
function fakeCopilot(seen, { stdout = '', stderr = '', code = 0, usage = null, hang = false } = {}) {
  const { EventEmitter } = require('node:events');
  return (bin, args, opts) => {
    seen.push({ bin, args, opts });
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => setImmediate(() => { child.stdout.emit('data', jsonl({ type: 'abort', data: { reason: 'user_initiated' } }, { type: 'result', sessionId: 's-k', exitCode: 143 })); child.emit('close', null, 'SIGTERM'); });
    if (hang) return child;
    setImmediate(() => {
      const file = args[args.indexOf('--usage-output-file') + 1];
      if (usage) fs.writeFileSync(file, JSON.stringify(usage));
      child.stdout.emit('data', stdout); if (stderr) child.stderr.emit('data', stderr);
      child.emit('close', code);
    });
    return child;
  };
}

test('copilot host: a role with an agent is delegated to it, and the answer is the agent\'s own', async () => {
  const seen = [];
  const H = require('../tools/factory/hosts/copilot');
  const call = { role: 'implementer', agent: 'aldc:al-implementer', prompt: 'build T-01\nwith care', cwd: os.tmpdir(), project: os.tmpdir() };
  const host = H.create({ spawn: fakeCopilot(seen, { stdout: COPILOT_DELEGATED('## T-01 Implementation Summary', 'aldc:al-implementer') }) });
  assert.strictEqual(host.describe().mode, 'delegate');
  const res = await host.run(call);
  assert.ok(!seen[0].args.includes('--agent'), 'the agent is not the session');
  assert.match(seen[0].args[1], /^Use the task tool once: start the agent `aldc:al-implementer` \(agent_type\) in sync mode,/);
  assert.strictEqual(seen[0].args[1].match(BRIEF)[1], call.prompt, 'the brief is the role prompt, verbatim');
  assert.deepStrictEqual({ ok: res.ok, text: res.text, error: res.error }, { ok: true, text: '## T-01 Implementation Summary', error: undefined });
  // A configured model is named for the agent too: --model alone reaches only the delegating session.
  await H.create({ spawn: fakeCopilot(seen, { stdout: COPILOT_DELEGATED('x', 'aldc:al-implementer') }), model: 'some-model' }).run(call);
  assert.match(seen[1].args[1], /in sync mode with model `some-model`,/);
  // A session that answers without delegating has not run the role, whatever it says.
  const lazy = await H.create({ spawn: fakeCopilot(seen, { stdout: COPILOT_OK('I did it myself') }) }).run(call);
  assert.deepStrictEqual({ ok: lazy.ok, exit: lazy.exit, text: lazy.text }, { ok: false, exit: 0, text: '' });
  assert.match(lazy.error, /ended without delegating to aldc:al-implementer/);
  // Another agent's answer is not this role's.
  const other = await H.create({ spawn: fakeCopilot(seen, { stdout: COPILOT_DELEGATED('explored', 'explore') }) }).run(call);
  assert.strictEqual(other.ok, false);
  // A role with no agent is a plain prompt in either mode.
  const plain = await H.create({ spawn: fakeCopilot(seen, { stdout: COPILOT_OK('Report written.') }) }).run({ ...call, agent: null });
  assert.deepStrictEqual({ prompt: seen.at(-1).args[1], ok: plain.ok, text: plain.text }, { prompt: call.prompt, ok: true, text: 'Report written.' });
});

test('copilot host, mode agent: one copilot -p per role with the agent, the credit cap, the plugin, the deny rules and the plan folder', async () => {
  const seen = [];
  const H = require('../tools/factory/hosts/copilot');
  const host = H.create({ spawn: fakeCopilot(seen, { stdout: 'a banner line\n' + COPILOT_OK('## T-01 Implementation Summary\n\n### Shared File Entries\n- none\n'), usage: { totalNanoAiu: 87_500_000_000, aiCreditsStatus: 'available' } }), pluginDirs: ['/p/aldc'], bin: 'copilot-x', mode: 'agent' });
  assert.strictEqual(host.name, 'copilot');
  const wt = path.join(os.tmpdir(), 'repo', '.aldc', 'worktrees', 'x'), repo = path.join(os.tmpdir(), 'repo');
  const res = await host.run({ role: 'implementer', agent: 'aldc:al-implementer', prompt: 'build T-01', cwd: wt, project: repo, budget: 3, timeoutMs: 5000 });
  const a = seen[0].args;
  assert.strictEqual(seen[0].bin, 'copilot-x');
  assert.deepStrictEqual(a.slice(0, 7), ['-p', 'build T-01', '--output-format', 'json', '--allow-all', '--no-ask-user', '--no-auto-update']);
  assert.ok(a.includes('--deny-tool=shell(git push)') && a.includes('--deny-tool=shell(git merge)'));
  assert.deepStrictEqual(a.slice(a.indexOf('--agent'), a.indexOf('--agent') + 2), ['--agent', 'aldc:al-implementer']);
  assert.deepStrictEqual(a.slice(a.indexOf('--max-ai-credits'), a.indexOf('--max-ai-credits') + 2), ['--max-ai-credits', '300']);   // 3 USD
  assert.deepStrictEqual(a.slice(a.indexOf('--plugin-dir'), a.indexOf('--plugin-dir') + 2), ['--plugin-dir', '/p/aldc']);
  assert.deepStrictEqual(a.slice(a.indexOf('--add-dir'), a.indexOf('--add-dir') + 2), ['--add-dir', repo]);
  assert.ok(!a.includes('--model'), 'no model is forced unless one is configured');
  assert.strictEqual(seen[0].opts.cwd, wt);
  assert.strictEqual(seen[0].opts.env.ALDC_GATES, 'pre-approved');
  // The answer is the last assistant message with text; the cost is the usage file's credits in USD.
  assert.deepStrictEqual({ ok: res.ok, exit: res.exit, cost: res.cost, session: res.session, error: res.error }, { ok: true, exit: 0, cost: 0.875, session: 's-1', error: undefined });
  assert.match(res.text, /^## T-01 Implementation Summary/);
  assert.ok(!fs.existsSync(a[a.indexOf('--usage-output-file') + 1]), 'the usage file is removed');
  // The main checkout needs no --add-dir; no agent is a plain prompt; a small budget gets the CLI's floor.
  await host.run({ role: 'reporter', agent: null, prompt: 'report', cwd: repo, project: repo, budget: 0.1 });
  assert.ok(!seen[1].args.includes('--agent') && !seen[1].args.includes('--add-dir'));
  assert.strictEqual(seen[1].args[seen[1].args.indexOf('--max-ai-credits') + 1], '30');
  const m = H.create({ spawn: fakeCopilot(seen, { stdout: COPILOT_OK('x') }), model: 'some-model', deny: [] });
  await m.run({ role: 'reporter', agent: null, prompt: 'report', cwd: repo, project: repo });
  assert.deepStrictEqual(seen[2].args.slice(seen[2].args.indexOf('--model'), seen[2].args.indexOf('--model') + 2), ['--model', 'some-model']);
  assert.ok(!seen[2].args.some((x) => x.startsWith('--deny-tool')) && !seen[2].args.includes('--max-ai-credits'));
});

test('copilot host: a failed, empty, killed or missing run is not ok, says why, and costs what the usage file says', async () => {
  const H = require('../tools/factory/hosts/copilot');
  const call = { role: 'implementer', agent: 'aldc:al-implementer', prompt: 'p', cwd: os.tmpdir(), project: os.tmpdir() };
  // An agent the CLI does not know: exit 1, the reason on stderr, no answer.
  let r = await H.create({ spawn: fakeCopilot([], { code: 1, stderr: 'No such agent: aldc:al-implementer\n', stdout: jsonl({ type: 'session.start', data: { sessionId: 's-2' } }, { type: 'result', sessionId: 's-2', exitCode: 1 }) }) }).run(call);
  assert.deepStrictEqual({ ok: r.ok, exit: r.exit, text: r.text, session: r.session, cost: r.cost }, { ok: false, exit: 1, text: '', session: 's-2', cost: 0 });
  assert.match(r.error, /No such agent/);
  // An empty final answer: the CLI exits 1 with a session.error record.
  r = await H.create({ spawn: fakeCopilot([], { code: 1, stdout: jsonl({ type: 'assistant.message', data: { content: '' } }, { type: 'session.error', data: { errorCode: 'empty_turn', message: 'No response was returned.' } }, { type: 'result', sessionId: 's-3', exitCode: 1 }), usage: { totalNanoAiu: 2e9 } }) }).run(call);
  assert.deepStrictEqual({ ok: r.ok, exit: r.exit, cost: r.cost }, { ok: false, exit: 1, cost: 0.02 });
  assert.match(r.error, /No response was returned/);
  // The factory's timeout: the run is killed and reports 143.
  r = await H.create({ spawn: fakeCopilot([], { hang: true }) }).run({ ...call, timeoutMs: 20 });
  assert.deepStrictEqual({ ok: r.ok, exit: r.exit }, { ok: false, exit: 143 });
  // No copilot on this machine.
  const { EventEmitter } = require('node:events');
  r = await H.create({ bin: 'nope', spawn: () => { const c = new EventEmitter(); setImmediate(() => c.emit('error', new Error('spawn nope ENOENT'))); return c; } }).run(call);
  assert.deepStrictEqual({ ok: r.ok, exit: r.exit }, { ok: false, exit: 127 });
  assert.match(r.error, /nope: spawn nope ENOENT/);
  // An offline or BYOK run reports no credits: the cost is 0, not a guess.
  assert.strictEqual(H.cost({ totalNanoAiu: 0, aiCreditsStatus: 'unavailable' }, 0.01), 0);
  assert.strictEqual(H.cost(null, 0.01), 0);
});

test('copilot host: a launcher script runs with Node, and on Windows the npm shim is resolved to the package launcher', async () => {
  const H = require('../tools/factory/hosts/copilot');
  const node = process.execPath;
  // Anywhere: a script is run with this Node; a name or a binary is started as it is.
  assert.deepStrictEqual(H.launcher('/opt/copilot/npm-loader.js'), { command: node, prefix: ['/opt/copilot/npm-loader.js'] });
  assert.deepStrictEqual(H.launcher('copilot', { platform: 'linux' }), { command: 'copilot', prefix: [] });
  // Windows, as npm -g leaves it: <prefix>/copilot.cmd and <prefix>/node_modules/@github/copilot with its bin.
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-launcher-'));
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const npm = tmp(), native = tmp(), other = tmp();
  const pkg = path.join(npm, 'node_modules', '@github', 'copilot');
  write(path.join(npm, 'copilot.cmd'), '@ECHO off\r\n');
  write(path.join(pkg, 'package.json'), JSON.stringify({ name: '@github/copilot', bin: { copilot: 'npm-loader.js' } }));
  write(path.join(pkg, 'npm-loader.js'), '// launcher\n');
  const win = (...dirs) => ({ platform: 'win32', env: { PATH: dirs.join(';') }, node });
  assert.deepStrictEqual(H.launcher('copilot', win(other, npm)), { command: node, prefix: [path.join(pkg, 'npm-loader.js')] });
  assert.deepStrictEqual(H.launcher(path.join(npm, 'copilot.cmd'), win()), { command: node, prefix: [path.join(pkg, 'npm-loader.js')] }, 'a path to the shim');
  // An .exe on the PATH (winget, or the standalone install) is what a spawn finds by itself.
  write(path.join(native, 'copilot.exe'), '');
  assert.deepStrictEqual(H.launcher('copilot', win(npm, native)), { command: 'copilot', prefix: [] });
  assert.deepStrictEqual(H.launcher(path.join(native, 'copilot.exe'), win(npm)), { command: path.join(native, 'copilot.exe'), prefix: [] });
  // A .cmd that is not the CLI's npm shim, or nothing at all: left as it is, and the spawn error says what to set.
  write(path.join(other, 'copilot.cmd'), '@ECHO off\r\n');
  assert.deepStrictEqual(H.launcher('copilot', win(other)), { command: 'copilot', prefix: [] });
  assert.deepStrictEqual(H.launcher('copilot', win()), { command: 'copilot', prefix: [] });
  // The run starts what the launcher says, with the script before the CLI's own arguments.
  const seen = [];
  const host = H.create({ bin: 'copilot', launcher: win(npm), spawn: fakeCopilot(seen, { stdout: COPILOT_OK('done') }) });
  const r = await host.run({ role: 'cutter', agent: null, prompt: 'p', cwd: os.tmpdir(), project: os.tmpdir() });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(seen[0].bin, node);
  assert.deepStrictEqual(seen[0].args.slice(0, 3), [path.join(pkg, 'npm-loader.js'), '-p', 'p']);
});

test('copilot host: the factory runs end to end through it', async () => {
  const { root, dir } = project();
  const H = require('../tools/factory/hosts/copilot');
  const play = script();
  // Each fake copilot call does what the fake host's script says for that role, then prints the CLI's records.
  const roleOf = (prompt) => (/^Research for requirement/.test(prompt) ? 'researcher' : /tickets workflow/.test(prompt) ? 'cutter' : /^You build one ticket/.test(prompt) ? 'implementer' : /^Integration step/.test(prompt) ? 'integrator' : /Validation-Report/.test(prompt) ? 'validator' : /Review-Report/.test(prompt) ? 'spec-reviewer' : /retro/i.test(prompt) && !/final report/i.test(prompt) ? 'retro' : 'reporter');
  const seen = [];
  const { EventEmitter } = require('node:events');
  const spawn = (bin, args, opts) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    const agent = (args[1].match(/^Use the task tool once: start the agent `([^`]+)`/) || [])[1] || null;
    const prompt = agent ? args[1].match(BRIEF)[1] : args[1], role = roleOf(prompt), ticket = (prompt.match(/^id: (T-\d+)/m) || [])[1];
    seen.push({ role, agent, cwd: opts.cwd });
    Promise.resolve(play({ role, prompt, cwd: opts.cwd, ticket })).then((out) => {
      for (const [rel, text] of Object.entries(out.files || {})) { const f = path.resolve(opts.cwd, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
      fs.writeFileSync(args[args.indexOf('--usage-output-file') + 1], JSON.stringify({ totalNanoAiu: (out.cost || 0) * 100 * 1e9 }));
      child.stdout.emit('data', agent ? COPILOT_DELEGATED(out.text || 'done', agent) : COPILOT_OK(out.text || 'done')); child.emit('close', 0);
    });
    return child;
  };
  const run = await F.runFactory({ project: root, req: 'demo', host: H.create({ spawn }) });
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.strictEqual(run.host, 'copilot');
  assert.deepStrictEqual([...new Set(seen.map((c) => c.role))], ['researcher', 'cutter', 'implementer', 'integrator', 'spec-reviewer', 'validator', 'reporter', 'retro']);
  assert.ok(seen.filter((c) => c.role === 'implementer').every((c) => c.agent === 'aldc:al-implementer' && /[\\/]\.aldc[\\/]worktrees[\\/]/.test(c.cwd)));
  assert.deepStrictEqual(T.summary(root, 'demo').done, ['T-01', 'T-02', 'T-03']);
  assert.strictEqual(run.cost, 2.7, 'the credits each call reported add up to the run cost');
  assert.ok(fs.existsSync(path.join(dir, 'demo-complete.md')));
});
