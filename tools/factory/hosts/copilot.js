'use strict';
// ALDC factory host adapter: GitHub Copilot CLI. One role call = one `copilot -p` subsession.
//
// What this was checked against: Copilot CLI 1.0.124 run offline (COPILOT_OFFLINE with a local
// stub model provider). That covers the flags below, loading the ALDC plugin with --plugin-dir,
// selecting its agents with --agent, the tool loop in a ticket worktree, the JSONL records, the
// usage file and the exit codes. It was NOT run against GitHub's own models, so two things come
// from the documentation only: what --max-ai-credits does when the cap is reached, and the
// credits in the usage file (an offline run reports none).
//
// The subsession runs in the role's cwd (the ticket's worktree for an implementer) with
// ALDC_GATES=pre-approved. A role with an agent runs with --agent: the agent is the session.
//
// Options (create) or environment:
//   model       ALDC_FACTORY_MODEL         passed as --model; unset = the agent's own or the CLI default
//   pluginDirs  ALDC_FACTORY_PLUGIN_DIRS   path-delimited list passed as --plugin-dir
//   bin         ALDC_FACTORY_COPILOT       the copilot executable (default: copilot)
//   deny        ALDC_FACTORY_DENY          comma-separated --deny-tool patterns
//   usdPerCredit                           price of one AI credit (default 0.01 USD)
// Permissions: --allow-all, because the factory runs unattended. The runner does all the git work,
// so pushes and merges are denied by default; deny rules still apply under --allow-all.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DENY = ['shell(git push)', 'shell(git merge)'];
const MIN_CREDITS = 30;   // the CLI's own floor for --max-ai-credits

/** The JSONL records of a `copilot -p --output-format json` run; lines that are not JSON are skipped. */
function records(stdout) {
  return String(stdout || '').split(/\r?\n/).filter((l) => l.trim().startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/** What a run returned: its final answer, its session, its own exit code and its errors. */
function summary(recs) {
  const result = recs.filter((r) => r.type === 'result').at(-1) || null;
  const answers = recs.filter((r) => r.type === 'assistant.message' && typeof r.data?.content === 'string' && r.data.content.trim());
  const errors = recs.filter((r) => r.type === 'session.error').map((r) => r.data?.message || r.data?.errorCode).filter(Boolean);
  return { text: answers.at(-1)?.data.content || '', session: result?.sessionId || recs.find((r) => r.type === 'session.start')?.data?.sessionId || null, exitCode: result?.exitCode ?? null, errors };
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
  let n = 0;

  function argsFor(call, usageFile) {
    const args = ['-p', call.prompt, '--output-format', 'json', '--allow-all', '--no-ask-user', '--no-auto-update'];
    for (const d of deny) args.push(`--deny-tool=${d}`);
    if (model) args.push('--model', model);
    if (call.agent) args.push('--agent', call.agent);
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
    describe: () => ({ name: 'copilot', model: model || 'default', subsessions: 'copilot -p', pluginDirs, deny }),
    argsFor,
    run(call) {
      return new Promise((resolve) => {
        const started = Date.now();
        const usageFile = path.join(os.tmpdir(), `aldc-copilot-usage-${process.pid}-${++n}-${started}.json`);
        const env = { ...process.env, ALDC_GATES: 'pre-approved' };
        const child = spawnImpl(bin, argsFor(call, usageFile), { cwd: call.cwd, env, windowsHide: true });
        let stdout = '', stderr = '';
        child.stdout?.on('data', (d) => { stdout += d; });
        child.stderr?.on('data', (d) => { stderr += d; });
        const timer = call.timeoutMs ? setTimeout(() => child.kill('SIGTERM'), call.timeoutMs) : null;
        const usage = () => { try { return JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch { return null; } finally { fs.rmSync(usageFile, { force: true }); } };
        child.on('error', (e) => { if (timer) clearTimeout(timer); usage(); resolve({ ok: false, exit: 127, cost: 0, seconds: (Date.now() - started) / 1000, text: '', session: null, error: `${bin}: ${e.message}` }); });
        child.on('close', (code) => {
          if (timer) clearTimeout(timer);
          const s = summary(records(stdout));
          // A kill leaves no exit code: take the one the run recorded (143 for SIGTERM), else 1.
          const exit = code ?? s.exitCode ?? 1;
          resolve({
            ok: exit === 0,
            exit,
            cost: cost(usage(), usdPerCredit),
            seconds: (Date.now() - started) / 1000,
            text: s.text,
            session: s.session,
            error: exit === 0 ? undefined : [...s.errors, stderr.slice(-2000)].filter(Boolean).join('\n'),
          });
        });
      });
    },
  };
}

module.exports = { create, records, summary, cost };
