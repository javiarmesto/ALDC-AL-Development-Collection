'use strict';
// The ALDC factory, end to end, through the REAL Copilot CLI running offline against a stub model
// provider (COPILOT_OFFLINE + COPILOT_PROVIDER_BASE_URL). No model and no GitHub sign-in: the stub
// plays each role by asking the CLI to run shell commands, so what is tested is the CLI itself
// (flags, plugin and agent loading, tool loop in worktrees, records, exit codes), not a model.
//
// Opt-in, not part of npm test: it needs the CLI.
//   npm i -g @github/copilot        (or anywhere; checked with 1.0.124)
//   ALDC_COPILOT_BIN=$(command -v copilot) node --test scripts/test-copilot-live.js
// The second test runs the plugin's own hooks on that CLI; the last one, with ALDC_VERIFY_PLUGIN_DIR, the compile gate.
// What it cannot show: AI credits (an offline run reports none) and --max-ai-credits at the cap.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn, spawnSync } = require('child_process');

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


for (const mode of ['delegate', 'agent']) test(`the factory finishes through the real Copilot CLI with the ALDC plugin and its agents (mode ${mode})`, { skip: BIN ? false : 'set ALDC_COPILOT_BIN to a copilot executable', timeout: 600e3 }, async () => {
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
      const prompt = users.at(-1) || '', done = json.messages.some((m) => m.role === 'tool');
      // A delegating session (mode delegate) only hands the brief to the agent; the agent's own session plays the role.
      const to = json.tools.some((x) => x.function.name === 'task') && (prompt.match(/Use the task tool once: start the agent `([^`]+)`/) || [])[1];
      const role = to ? 'delegating' : roleOf(prompt);
      const out = to ? { text: 'delegated' } : play(role, prompt, root);
      const files = Object.entries(out.files || {});
      const call = to && !done ? [{ index: 0, id: `call_${seen.length}`, type: 'function', function: { name: 'task', arguments: JSON.stringify({ agent_type: to, name: 'role', description: 'Run the role', mode: 'sync', prompt: prompt.match(/--- brief ---\n([\s\S]*)\n--- end of brief ---/)[1] }) } }]
        : !done && files.length ? [{ index: 0, id: `call_${seen.length}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ description: 'write files',
        command: files.map(([f, text]) => `mkdir -p "${path.dirname(f) || '.'}" && printf %s "${Buffer.from(text).toString('base64')}" | base64 -d > "${f}"`).join(' && ') }) } }] : [];
      seen.push({ role, tools: json.tools.map((t) => t.function.name), system: json.messages[0].content.length, agentPrompt: /# AL (Implementer|Researcher|Reviewer)/.exec(JSON.stringify(json.messages[0].content))?.[1] || null, briefed: /ALDC autonomy: pre-approved\. Do not wait for approval/.test(prompt), toolCall: !!call.length });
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
  try { run = await F.runFactory({ project: root, req: 'demo', host: H.create({ bin: BIN, mode, model: 'stub-model', pluginDirs: [path.join(repo, 'claude-plugin')] }) }); }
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
  // The agents get the plugin's AL symbol tools (listed under the names this CLI gives them), and the reviewer stays read-only.
  const tools = (role) => seen.find((s) => s.role === role).tools;
  for (const role of ['researcher', 'implementer', 'spec-reviewer']) assert.strictEqual(tools(role).filter((t) => /^al-symbols-mcp-/.test(t)).length, 6, role);
  // Only a delegation is briefed by the plugin (AL rules, autonomy); the agent as the session is not.
  assert.strictEqual(seen.find((s) => s.role === 'implementer').briefed, mode === 'delegate');
  assert.strictEqual(seen.some((s) => s.role === 'delegating'), mode === 'delegate');
  assert.deepStrictEqual(tools('spec-reviewer').filter((t) => /^(create|edit|bash|task)$/.test(t)), []);
});

/** One CLI run against a stub provider that answers from script(request). */
async function cli(cwd, args, script) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"object":"list","data":[]}'); }
      const json = JSON.parse(body); requests.push(json);
      const out = script(json), id = `chatcmpl-${requests.length}`, created = Math.floor(Date.now() / 1000);
      const call = out.tool ? [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: out.tool, arguments: JSON.stringify(out.args) } }] : [];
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
  const env = { ...process.env, COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, COPILOT_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-copilot-home-')), COPILOT_AUTO_UPDATE: 'false', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
  const r = await new Promise((ok) => { const c = spawn(BIN, ['-p', 'Build it', '--model', 'stub-model', '--allow-all', '--no-ask-user', '--no-auto-update', '--plugin-dir', path.join(repo, 'claude-plugin'), ...args], { cwd, env, stdio: 'ignore' }); c.on('close', ok); });
  server.close();
  const said = (text) => requests.some((q) => JSON.stringify(q.messages).includes(text));
  return { exit: r, requests, said };
}

test('the plugin hooks act on the real Copilot CLI: session context, Flow Scout, the subscriber gate and the brief', { skip: BIN ? false : 'set ALDC_COPILOT_BIN to a copilot executable', timeout: 300e3 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-hooks-')));
  git(root, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'App/src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'App/app.json'), '{"name":"Demo"}');
  fs.writeFileSync(path.join(root, 'aldc.yaml'), 'autonomy:\n  gates: "pre-approved"\n');
  const file = path.join(root, 'App/src/T1.Codeunit.al');
  const al = (comment) => `codeunit 50100 "T1"\n{\n${comment}    [EventSubscriber(ObjectType::Codeunit, Codeunit::"Sales-Post", 'OnAfterPostSalesDoc', '', false, false)]\n    local procedure OnAfter()\n    begin\n    end;\n}\n`;
  const steps = (list) => (json) => { const n = json.messages.filter((m) => m.role === 'tool').length; return n < list.length ? list[n] : { text: 'done' }; };

  // An implementer subscribes to a publisher it never looked at, writes it again without a comment, then adds the comment.
  const gates = await cli(root, ['--agent', 'aldc:al-implementer'], steps([
    { tool: 'create', args: { path: file, file_text: al('') } },
    { tool: 'create', args: { path: file, file_text: al('') } },
    { tool: 'edit', args: { path: file, old_str: al(''), new_str: al('    // After posting: the amounts are final.\n') } }]));
  assert.strictEqual(gates.exit, 0);
  assert.ok(gates.said('Initialization is an explicit user action'), 'the session context reaches the model');
  assert.ok(gates.said('Denied by preToolUse hook: ALDC BC Flow Scout'), 'Flow Scout denies the first write');
  assert.ok(gates.said('has [EventSubscriber] without a one-line comment'), 'the subscriber gate blocks the uncommented write');
  assert.match(fs.readFileSync(file, 'utf8'), /After posting/);

  // Looking the publisher up through the symbols server counts: the write goes through.
  fs.rmSync(file);
  const looked = await cli(root, [], steps([
    { tool: 'al-symbols-mcp-al_search_object_members', args: { objectName: 'Sales-Post', memberType: 'procedures', pattern: 'On*' } },
    { tool: 'create', args: { path: file, file_text: al('    // After posting: the amounts are final.\n') } }]));
  assert.ok(!looked.said('BC Flow Scout') && fs.existsSync(file), 'no denial after a symbols lookup');

  // A plain session delegates: the subagent's prompt carries the brief and its tools the AL symbols.
  const sub = (json) => !json.tools.some((x) => x.function.name === 'task');
  const brief = await cli(root, [], (json) => (sub(json) ? { text: 'built' } : json.messages.some((m) => m.role === 'tool') ? { text: 'done' }
    : { tool: 'task', args: { agent_type: 'aldc:al-implementer', description: 'Build T-01', prompt: 'Build T-01', name: 'impl', mode: 'sync' } }));
  const child = brief.requests.find(sub);
  assert.ok(child, 'the delegation ran');
  assert.match(JSON.stringify(child.messages.filter((m) => m.role === 'user')), /ALDC autonomy: pre-approved/);
  assert.strictEqual(child.tools.filter((t) => /^al-symbols-mcp-/.test(t.function.name)).length, 6);
});

// The compile gate lives in another plugin, aldc-verify (0.4.3 or later for this CLI), which the CLI does not
// load as a dependency: it is passed as a second plugin directory.
//   ALDC_VERIFY_PLUGIN_DIR=<a checkout of aldc-verify-plugin>
// The compiler is a stand-in that fails on a marker, so this shows the gate's loop, not alc.
const VERIFY = process.env.ALDC_VERIFY_PLUGIN_DIR;
for (const mode of ['delegate', 'agent']) test(`the factory finishes on the real Copilot CLI with the compile gate stopping AL that does not compile (mode ${mode})`, { skip: BIN && VERIFY ? (process.platform === 'win32' ? 'the stand-in compiler is a script with a shebang' : false) : 'set ALDC_COPILOT_BIN and ALDC_VERIFY_PLUGIN_DIR', timeout: 600e3 }, async () => {
  const alcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alc-')), alc = path.join(alcDir, 'alc'), log = path.join(alcDir, 'calls.log');
  fs.writeFileSync(alc, `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const arg = (n) => (process.argv.find((a) => a.startsWith('/' + n + ':')) || '').slice(n.length + 2);
let errors = 0;
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!e.name.startsWith('.')) walk(p); } else if (e.name.endsWith('.al') && fs.readFileSync(p, 'utf8').includes('BROKEN')) { errors++; console.log(p + "(5,9): error AL0118: The name 'BROKEN' does not exist in the current context"); } } })(arg('project'));
fs.appendFileSync(${JSON.stringify(log)}, (errors ? 'red ' : 'green ') + arg('project') + '\\n');
if (!errors) fs.writeFileSync(path.join(arg('outfolder'), 'Fixture_Demo_1.0.0.0.app'), 'app');
process.exit(errors ? 1 : 0);
`);
  fs.chmodSync(alc, 0o755);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-gate-')));
  git(root, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'App/src'), { recursive: true }); fs.mkdirSync(path.join(root, 'App/.alpackages'));
  fs.writeFileSync(path.join(root, 'App/.alpackages/Microsoft_System_27.0.0.0.app'), 'symbols');
  fs.writeFileSync(path.join(root, '.gitignore'), '.alpackages/\n');
  fs.writeFileSync(path.join(root, 'App/app.json'), JSON.stringify({ id: '11111111-2222-3333-4444-555555555555', name: 'Demo', publisher: 'Fixture', version: '1.0.0.0', application: '27.0.0.0', dependencies: [], idRanges: [{ from: 50100, to: 50149 }] }));
  fs.writeFileSync(path.join(root, 'App/src/.keep'), '');
  git(root, 'add', '.gitignore', 'App/app.json', 'App/src'); git(root, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-qm', 'base');
  fs.mkdirSync(path.join(root, plans), { recursive: true });
  fs.writeFileSync(path.join(root, plans, 'demo.spec.md'), '# Spec\nTwo independent features.\n');

  const AL = (id, body) => `codeunit ${RANGES[id]} "Feature ${id}"\n{\n    procedure Run()\n    begin\n${body}    end;\n}\n`;
  const known = (p) => /Research for requirement|tickets workflow|You build one ticket|Integration step|Validation-Report|Review-Report|final report/i.test(p);
  const told = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"object":"list","data":[]}'); }
      const json = JSON.parse(body), text = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
      const users = json.messages.filter((m) => m.role === 'user').map(text), results = json.messages.filter((m) => m.role === 'tool').length;
      // A blocked stop adds a user message, so the role is read from the brief, not from the last message.
      const brief = users.find((u) => /Use the task tool once: start the agent `/.test(u) || known(u)) || users.at(-1) || '';
      const to = json.tools.some((x) => x.function.name === 'task') && (brief.match(/Use the task tool once: start the agent `([^`]+)`/) || [])[1];
      const role = roleOf(brief), id = (brief.match(/^id: (T-\d+)/m) || [])[1], errors = users.some((u) => u.includes('AL0118'));
      let out = to ? { text: 'delegated' } : play(role, brief, root), again = false;
      if (!to && role === 'implementer' && id === 'T-01') {
        // First AL that does not compile; the fix only once the gate's errors have reached this session.
        if (results === 0) out = { ...out, files: { [`App/src/${id}.Codeunit.al`]: AL(id, '        BROKEN;\n') } };
        else if (results === 1 && errors) { out = { ...out, files: { [`App/src/${id}.Codeunit.al`]: AL(id, '') } }; again = true; told.push(users.at(-1)); }
      }
      const files = Object.entries(out.files || {});
      const call = to && results === 0 ? [{ index: 0, id: 'call_t', type: 'function', function: { name: 'task', arguments: JSON.stringify({ agent_type: to, name: 'role', description: 'Run the role', mode: 'sync', prompt: brief.match(/--- brief ---\n([\s\S]*)\n--- end of brief ---/)[1] }) } }]
        : !to && files.length && (results === 0 || again) ? [{ index: 0, id: `call_${results}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ description: 'write files',
          command: files.map(([f, t]) => `mkdir -p "${path.dirname(f) || '.'}" && printf %s "${Buffer.from(t).toString('base64')}" | base64 -d > "${f}"`).join(' && ') }) } }] : [];
      const cid = `chatcmpl-${Date.now()}`, created = Math.floor(Date.now() / 1000);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const chunk = (delta, fr = null) => ({ id: cid, object: 'chat.completion.chunk', created, model: json.model, choices: [{ index: 0, delta, finish_reason: fr }] });
      if (call.length) { send(chunk({ role: 'assistant', content: null, tool_calls: call })); send(chunk({}, 'tool_calls')); }
      else { send(chunk({ role: 'assistant', content: out.text })); send(chunk({}, 'stop')); }
      send({ id: cid, object: 'chat.completion.chunk', created, model: json.model, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 } });
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const saved = { ...process.env };
  // ALDC_WORK_DIR is left unset: the worktrees are under .aldc and the gate still writes its state under .claude.
  const env = { COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, COPILOT_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'aldc-copilot-home-')), COPILOT_AUTO_UPDATE: 'false', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', ALDC_VERIFY_ALC: alc, ALDC_VERIFY_LANG: 'en' };
  Object.assign(process.env, env);
  let run;
  try { run = await F.runFactory({ project: root, req: 'demo', host: H.create({ bin: BIN, mode, model: 'stub-model', pluginDirs: [path.join(repo, 'claude-plugin'), VERIFY] }) }); }
  finally { server.close(); for (const k of Object.keys(env)) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; } }
  assert.strictEqual(run.outcome, 'finished', run.reason);
  assert.deepStrictEqual(T.summary(root, 'demo').done, ['T-01', 'T-02']);
  // The gate stopped T-01, its errors reached the implementer, and the fix compiled.
  assert.strictEqual(told.length, 1);
  assert.match(told[0], /aldc-verify: the AL compilation fails[\s\S]*AL0118/);
  assert.ok(!fs.readFileSync(path.join(root, 'App/src/T-01.Codeunit.al'), 'utf8').includes('BROKEN'));
  const gate = (id) => JSON.parse(fs.readFileSync(path.join(root, plans, 'tickets', `${id}.integration.json`), 'utf8')).gate;
  const statuses = (id) => gate(id).history.map((h) => h.status);
  assert.strictEqual(gate('T-01').lastGreen, true);
  assert.strictEqual(statuses('T-01')[0], 'blocked'); assert.strictEqual(statuses('T-01').at(-1), 'green');
  assert.deepStrictEqual(statuses('T-02'), ['green']);
  // Each ticket was compiled in its own worktree, and the integrated branch in the main checkout.
  const compiles = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(compiles.some((l) => l.startsWith('red ') && /factory-T-01-1/.test(l)) && compiles.some((l) => l.startsWith('green ') && /factory-T-01-1/.test(l)), compiles.join('; '));
  assert.ok(compiles.includes(`green ${path.join(root, 'App')}`), compiles.join('; '));
  assert.ok(!git(root, 'ls-files').split('\n').some((f) => /^\.(claude|aldc)\//.test(f)), 'no gate state on the branch');
});
