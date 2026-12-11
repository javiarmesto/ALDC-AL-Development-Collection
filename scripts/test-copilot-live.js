'use strict';
// The ALDC factory, end to end, through the REAL Copilot CLI running offline against a stub model
// provider (COPILOT_OFFLINE + COPILOT_PROVIDER_BASE_URL). No model and no GitHub sign-in: the stub
// plays each role by asking the CLI to run shell commands, so what is tested is the CLI itself
// (flags, plugin and agent loading, tool loop in worktrees, records, exit codes), not a model.
//
// Opt-in, not part of npm test: it needs the CLI.
//   npm i -g @github/copilot        (or anywhere; checked with 1.0.124)
//   ALDC_COPILOT_BIN=$(command -v copilot) node --test scripts/test-copilot-live.js
// What it cannot show: AI credits (an offline run reports none) and --max-ai-credits at the cap.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const repo = path.join(__dirname, '..');
const F = require('../tools/factory/factory'), H = require('../tools/factory/hosts/copilot'), T = require('../tools/tickets/tickets');
const BIN = process.env.ALDC_COPILOT_BIN;
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' }).stdout.trim();

const RANGES = { 'T-01': 50100, 'T-02': 50110 }, PERMS = 'App/src/Demo.PermissionSet.al', plans = '.github/plans/demo';
const ticket = (id) => `---\nid: ${id}\ntitle: Feature ${id}\ndepends_on: []\nmode: afk\nobject_ids: [${RANGES[id]}-${RANGES[id] + 9}]\nacceptance: [AC-0${id.slice(-1)}]\nbcq: []\nshared_files: [${PERMS}]\nstatus: ready\n---\n\n## Scope\nOne codeunit.\n\n## Acceptance\n- AC-0${id.slice(-1)}\n`;
const roleOf = (p) => (/Research for requirement/.test(p) ? 'researcher' : /tickets workflow/.test(p) ? 'cutter' : /You build one ticket/.test(p) ? 'implementer' : /Integration step/.test(p) ? 'integrator' : /Validation-Report/.test(p) ? 'validator' : /Review-Report/.test(p) ? 'spec-reviewer' : /final report/i.test(p) ? 'reporter' : 'retro');
/** What each role does: files (relative to the session cwd, or absolute) and the final answer. */
function play(role, prompt, root) {
  const abs = (rel) => path.join(root, rel);
  const id = (prompt.match(/^id: (T-\d+)/m) || [])[1];
  switch (role) {
    case 'researcher': return { text: 'Findings. Standard Flow: none.' };
    case 'cutter': return { files: { [abs(`${plans}/tickets/criteria.md`)]: '# Criteria\n\n- AC-01: one\n- AC-02: two\n', [abs(`${plans}/tickets/T-01.md`)]: ticket('T-01'), [abs(`${plans}/tickets/T-02.md`)]: ticket('T-02') }, text: 'Cut written.' };
    case 'implementer': return { files: { [`App/src/${id}.Codeunit.al`]: `codeunit ${RANGES[id]} "Feature ${id}"\n{\n}\n` }, text: `## ${id} Implementation Summary\n\n### Shared File Entries\n- ${PERMS}: codeunit "Feature ${id}" = X\n\n### Issues / Notes\n- none\n` };
    case 'integrator': return { files: { [PERMS]: 'permissionset 50149 "Demo"\n{\n    Permissions = codeunit "Feature T-01" = X, codeunit "Feature T-02" = X;\n}\n' }, text: 'Entries applied.' };
    case 'spec-reviewer': return { text: 'Done.\n\n### Review-Report (JSON)\n\n```json\n{"review":{"verdict":"APPROVED","security":{}},"findings":[]}\n```\n' };
    case 'validator': return { text: 'Checked.\n\n### Validation-Report (JSON)\n\n```json\n{"requirements":[{"req":"REQ-01","verdict":"covered"}],"uncaptured":[],"summary":{}}\n```\n' };
    case 'reporter': return { files: { [abs(`${plans}/demo-complete.md`)]: '# Done\n' }, text: 'Report written.' };
    default: return { files: { [abs(`${plans}/retro.md`)]: '# Retro\n\n- Proposal: none.\n' }, text: 'Retro written.' };
  }
}


test('the factory finishes through the real Copilot CLI with the ALDC plugin and its agents', { skip: BIN ? false : 'set ALDC_COPILOT_BIN to a copilot executable', timeout: 600e3 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-')));
  git(root, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'App/src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'App/app.json'), JSON.stringify({ name: 'Demo', idRanges: [{ from: 50100, to: 50149 }] }));
  fs.writeFileSync(path.join(root, 'App/src/.keep'), '');
  git(root, 'add', 'App'); git(root, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-qm', 'base');
  fs.mkdirSync(path.join(root, plans), { recursive: true });
  fs.writeFileSync(path.join(root, plans, 'demo.spec.md'), '# Spec\nTwo independent features.\n');

  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"object":"list","data":[]}'); }
      const json = JSON.parse(body);
      const users = json.messages.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
      const prompt = users.at(-1) || '', role = roleOf(prompt), done = json.messages.some((m) => m.role === 'tool');
      const out = play(role, prompt, root);
      const files = Object.entries(out.files || {});
      const call = !done && files.length ? [{ index: 0, id: `call_${seen.length}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ description: 'write files',
        command: files.map(([f, text]) => `mkdir -p "${path.dirname(f) || '.'}" && printf %s "${Buffer.from(text).toString('base64')}" | base64 -d > "${f}"`).join(' && ') }) } }] : [];
      seen.push({ role, tools: json.tools.map((t) => t.function.name), system: json.messages[0].content.length, agentPrompt: /# AL (Implementer|Researcher|Reviewer)/.exec(JSON.stringify(json.messages[0].content))?.[1] || null, toolCall: !!call.length });
      const id = `chatcmpl-${seen.length}`, created = Math.floor(Date.now() / 1000);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const chunk = (delta, fr = null) => ({ id, object: 'chat.completion.chunk', created, model: json.model, choices: [{ index: 0, delta, finish_reason: fr }] });
      if (call.length) { send(chunk({ role: 'assistant', content: null, tool_calls: call })); send(chunk({}, 'tool_calls')); }
      else { send(chunk({ role: 'assistant', content: out.text })); send(chunk({}, 'stop')); }
      send({ id, object: 'chat.completion.chunk', created, model: json.model, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 } });
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, COPILOT_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-copilot-home-')), COPILOT_AUTO_UPDATE: 'false', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' });

  const saved = { ...process.env };
  let run;
  try { run = await F.runFactory({ project: root, req: 'demo', host: H.create({ bin: BIN, model: 'stub-model', pluginDirs: [path.join(repo, 'claude-plugin')] }) }); }
  finally { server.close(); for (const k of ['COPILOT_OFFLINE', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_HOME', 'COPILOT_AUTO_UPDATE']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; } }
  assert.strictEqual(run.outcome, 'finished', run.reason);
  const roles = run.steps.filter((s) => s.kind === 'role');
  assert.ok(roles.every((s) => s.ok && s.exit === 0 && s.session), JSON.stringify(roles.filter((s) => !s.ok)));
  assert.deepStrictEqual(roles.map((s) => `${s.role}:${s.agent}`), ['researcher:aldc:al-researcher', 'cutter:null', 'implementer:aldc:al-implementer', 'implementer:aldc:al-implementer', 'integrator:aldc:al-implementer', 'spec-reviewer:aldc:al-reviewer', 'validator:aldc:al-reviewer', 'reporter:null', 'retro:null']);
  // The CLI loaded the plugin's agents: their own prompt reached the model.
  const prompts = Object.fromEntries(seen.map((s) => [s.role, s.agentPrompt]));
  assert.deepStrictEqual([prompts.researcher, prompts.implementer, prompts['spec-reviewer'], prompts.cutter], ['Researcher', 'Implementer', 'Reviewer', null]);
  // Each implementer wrote in its own worktree and the runner did the git work.
  assert.deepStrictEqual(T.summary(root, 'demo').done, ['T-01', 'T-02']);
  assert.strictEqual(git(root, 'branch', '--show-current'), 'aldc/demo');
  assert.deepStrictEqual(git(root, 'ls-files').split('\n'), ['App/app.json', 'App/src/.keep', PERMS, 'App/src/T-01.Codeunit.al', 'App/src/T-02.Codeunit.al']);
  assert.strictEqual(git(root, 'worktree', 'list').split('\n').length, 1);
  // Known gap, recorded so that closing it is noticed: with an agent selected the CLI does not offer
  // the plugin's AL symbol tools, because the agents list them under their Claude Code names.
  const mcp = (role) => seen.find((s) => s.role === role).tools.filter((t) => /al-symbols/.test(t)).length;
  assert.ok(mcp('cutter') > 0, 'a plain prompt gets the AL symbol tools');
  assert.strictEqual(mcp('implementer'), 0, 'an ALDC agent now gets the AL symbol tools: update this test and the changelog');
});
