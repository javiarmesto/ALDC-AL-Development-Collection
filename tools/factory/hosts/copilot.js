'use strict';
// ALDC factory host adapter: GitHub Copilot CLI. One role call = one `copilot -p` subsession.
//
// What this was checked against: Copilot CLI 1.0.124 run offline (COPILOT_OFFLINE with a local
// stub model provider). That covers the flags below, loading the ALDC plugin with --plugin-dir,
// its agents (delegated to, or selected with --agent), its hooks, the tool loop in a ticket
// worktree, the JSONL records, the usage file and the exit codes. It was NOT run against GitHub's own models, so two things come
// from the documentation only: what --max-ai-credits does when the cap is reached, and the
// credits in the usage file (an offline run reports none).
//
// The subsession runs in the role's cwd (the ticket's worktree for an implementer) with
// ALDC_GATES=pre-approved, so the plugin's hooks apply in it.
//
// Options (create) or environment:
//   model       ALDC_FACTORY_MODEL         passed as --model; unset = the agent's own or the CLI default
//   pluginDirs  ALDC_FACTORY_PLUGIN_DIRS   path-delimited list passed as --plugin-dir
//   bin         ALDC_FACTORY_COPILOT       the copilot executable (default: copilot), or the CLI package's
//                                          launcher script (a .js file), which is run with this Node
//   deny        ALDC_FACTORY_DENY          comma-separated --deny-tool patterns
//   usdPerCredit                           price of one AI credit (default 0.01 USD)
//   mode        ALDC_FACTORY_AGENT_MODE    "delegate" (default) or "agent"
// By default a role with an agent is delegated to it with the task tool ("delegate"), as on Claude
// Code: the plugin briefs a delegation (AL rules, autonomy, Standard Flow, BCQuality selection) and
// its write gates act on the agent's tool calls. The role's answer is the agent's own last message,
// read from its records, so it does not depend on the session repeating it; a session that never
// delegated is a failed call. "agent" makes the agent the session instead (--agent): one model
// thread less, the write gates and the session context still apply, the brief does not.
// Permissions: --allow-all, because the factory runs unattended. The runner does all the git work,
// so pushes and merges are denied by default; deny rules still apply under --allow-all.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DENY = ['shell(git push)', 'shell(git merge)'];
const MIN_CREDITS = 30;   // the CLI's own floor for --max-ai-credits

/**
 * What to start for `bin`. A script (.js, .mjs, .cjs) runs with this Node. On Windows a spawn with no
 * shell starts only an .exe, and an npm install of the CLI leaves a `copilot.cmd` shim on the PATH;
 * a .cmd cannot be given a prompt with line breaks. So there, for a bare name: an .exe on the PATH is
 * left to the system; with none, the launcher script of the package next to the .cmd shim (the `bin`
 * of its package.json) runs with this Node. A path to such a .cmd is resolved the same way.
 * Checked with a simulated layout; not run on Windows.
 */
function launcher(bin, { platform = process.platform, env = process.env, node = process.execPath } = {}) {
  if (/\.[cm]?js$/i.test(bin)) return { command: node, prefix: [bin] };
  const asIs = { command: bin, prefix: [] };
  if (platform !== 'win32') return asIs;
  const shim = /\.cmd$/i.test(bin), bare = !/[\\/]/.test(bin) && !path.extname(bin);
  if (!shim && !bare) return asIs;
  const name = path.basename(bin).replace(/\.cmd$/i, '');
  const dirs = shim ? [path.dirname(bin)] : String(env.PATH || env.Path || '').split(';').filter(Boolean);
  if (bare && dirs.some((d) => fs.existsSync(path.join(d, name + '.exe')))) return asIs;
  for (const d of dirs.filter((x) => fs.existsSync(path.join(x, name + '.cmd')))) {
    const pkg = path.join(d, 'node_modules', '@github', 'copilot');
    try {
      const b = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).bin;
      const script = path.join(pkg, typeof b === 'string' ? b : b[name] || Object.values(b)[0]);
      if (fs.existsSync(script)) return { command: node, prefix: [script] };
    } catch { /* not the CLI's npm shim: try the next one */ }
  }
  return asIs;
}

/** The JSONL records of a `copilot -p --output-format json` run; lines that are not JSON are skipped. */
function records(stdout) {
  return String(stdout || '').split(/\r?\n/).filter((l) => l.trim().startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/**
 * What a run returned: its final answer, its session, its own exit code and its errors.
 * With `agent`, the answer is that delegated agent's: its records carry the agentId of its subagent.completed.
 * `answers` keeps every message of that agent, in order: its summary is not always its last one.
 */
function summary(recs, agent = null) {
  const result = recs.filter((r) => r.type === 'result').at(-1) || null;
  const ran = agent ? recs.filter((r) => r.type === 'subagent.completed' && r.data?.agentName === agent).map((r) => r.agentId) : [];
  const answers = recs.filter((r) => r.type === 'assistant.message' && typeof r.data?.content === 'string' && r.data.content.trim() && (!agent || ran.includes(r.agentId)));
  const errors = recs.filter((r) => r.type === 'session.error').map((r) => r.data?.message || r.data?.errorCode).filter(Boolean);
  return { text: answers.at(-1)?.data.content || '', answers: answers.map((a) => a.data.content), session: result?.sessionId || recs.find((r) => r.type === 'session.start')?.data?.sessionId || null, exitCode: result?.exitCode ?? null, errors, delegated: ran.length > 0 };
}

/** USD of a usage file (--usage-output-file): AI credits at usdPerCredit. 1 AI unit = 1e9 nano units. */
function cost(usage, usdPerCredit) {
  const nano = Number(usage?.totalNanoAiu);
  return Number.isFinite(nano) && nano > 0 ? +(nano / 1e9 * usdPerCredit).toFixed(4) : 0;
}

function create(options = {}) {
  const model = options.model || process.env.ALDC_FACTORY_MODEL || null;
  const pluginDirs = options.pluginDirs || (process.env.ALDC_FACTORY_PLUGIN_DIRS || '').split(path.delimiter).filter(Boolean);
  const bin = options.bin || process.env.ALDC_FACTORY_COPILOT || 'copilot';
  const deny = options.deny || (process.env.ALDC_FACTORY_DENY ? process.env.ALDC_FACTORY_DENY.split(',').map((s) => s.trim()).filter(Boolean) : DENY);
  const usdPerCredit = options.usdPerCredit || 0.01;
  const spawnImpl = options.spawn || spawn;
  const start = launcher(bin, options.launcher);
  const mode = options.mode || process.env.ALDC_FACTORY_AGENT_MODE || 'delegate';
  const delegates = (call) => !!call.agent && mode === 'delegate';
  const delegated = (call) => [
    'Use the task tool once: start the agent `' + call.agent + '` (agent_type) in sync mode' + (model ? ' with model `' + model + '`' : '') + ', give it the brief between the markers, verbatim, as its prompt, and wait for it.',
    'Do not do its work yourself. When it returns, answer `delegated` and nothing else: its own answer is read from the session records.',
    '', '--- brief ---', call.prompt, '--- end of brief ---',
  ].join('\n');
  let n = 0;

  function argsFor(call, usageFile) {
    const args = ['-p', delegates(call) ? delegated(call) : call.prompt, '--output-format', 'json', '--allow-all', '--no-ask-user', '--no-auto-update'];
    for (const d of deny) args.push(`--deny-tool=${d}`);
    if (model) args.push('--model', model);
    if (call.agent && !delegates(call)) args.push('--agent', call.agent);
    // The cap is in AI credits and is a soft one: the run ends at the cap, not before it.
    if (call.budget) args.push('--max-ai-credits', String(Math.max(MIN_CREDITS, Math.round(call.budget / usdPerCredit))));
    for (const d of pluginDirs) args.push('--plugin-dir', d);
    // The plan folder lives in the main checkout; a worktree subsession must be able to read it.
    if (call.project && path.resolve(call.cwd) !== path.resolve(call.project)) args.push('--add-dir', path.resolve(call.project));
    if (usageFile) args.push('--usage-output-file', usageFile);
    return args;
  }

  return {
    name: 'copilot',
    describe: () => ({ name: 'copilot', model: model || 'default', mode, subsessions: 'copilot -p', pluginDirs, deny }),
    argsFor,
    run(call) {
      return new Promise((resolve) => {
        const started = Date.now();
        const usageFile = path.join(os.tmpdir(), `aldc-copilot-usage-${process.pid}-${++n}-${started}.json`);
        const env = { ...process.env, ALDC_GATES: 'pre-approved' };
        const child = spawnImpl(start.command, [...start.prefix, ...argsFor(call, usageFile)], { cwd: call.cwd, env, windowsHide: true });
        let stdout = '', stderr = '';
        child.stdout?.on('data', (d) => { stdout += d; });
        child.stderr?.on('data', (d) => { stderr += d; });
        const timer = call.timeoutMs ? setTimeout(() => child.kill('SIGTERM'), call.timeoutMs) : null;
        const usage = () => { try { return JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch { return null; } finally { fs.rmSync(usageFile, { force: true }); } };
        child.on('error', (e) => { if (timer) clearTimeout(timer); usage(); resolve({ ok: false, exit: 127, cost: 0, seconds: (Date.now() - started) / 1000, text: '', session: null, error: `${bin}: ${e.message}` + (process.platform === 'win32' ? '. On Windows, set ALDC_FACTORY_COPILOT to copilot.exe or to the launcher script (.js) of the @github/copilot package' : '') }); });
        child.on('close', (code) => {
          if (timer) clearTimeout(timer);
          const s = summary(records(stdout), delegates(call) ? call.agent : null);
          // A kill leaves no exit code: take the one the run recorded (143 for SIGTERM), else 1.
          const exit = code ?? s.exitCode ?? 1;
          // A session that did the work itself, or none, instead of delegating has not run the role.
          const undelegated = exit === 0 && delegates(call) && !s.delegated;
          if (undelegated) s.errors.push(`the session ended without delegating to ${call.agent}`);
          resolve({
            ok: exit === 0 && !undelegated,
            exit,
            cost: cost(usage(), usdPerCredit),
            seconds: (Date.now() - started) / 1000,
            text: s.text,
            answers: s.answers,
            session: s.session,
            error: exit === 0 && !undelegated ? undefined : [...s.errors, stderr.slice(-2000)].filter(Boolean).join('\n'),
          });
        });
      });
    },
  };
}

module.exports = { create, records, summary, cost, launcher };
