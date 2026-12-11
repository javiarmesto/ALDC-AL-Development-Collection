#!/usr/bin/env node
'use strict';
// Adapted from Lab b2ce9d9.../hooks/session-context.mjs: bounded, read-only routing.
// aldc-claude: also states the autonomy mode, warns visibly about what would silently
// degrade the run (no rules for the main session, no BCQuality), and records the
// session start so the Stop hook only guards plans created in this session.
const fs = require('fs');
const path = require('path');
const runtime = require('./aldc-runtime');
function hasApp(root, depth = 0) {
  if (depth > 3) return false;
  let entries; try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return false; }
  const manifest = entries.find(e => e.isFile() && e.name === 'app.json');
  if (manifest) {
    try {
      const app = JSON.parse(fs.readFileSync(path.join(root,manifest.name),'utf8'));
      if (typeof app.application === 'string' || typeof app.runtime === 'string') return true;
    } catch { /* Not a readable AL manifest; other bounded children may qualify. */ }
  }
  return entries.some(e =>
    e.isDirectory() && !e.name.startsWith('.') && !['node_modules','bin','obj'].includes(e.name) && hasApp(path.join(root,e.name),depth+1));
}
const BCQ_INSTALL = ['claude plugin marketplace add https://github.com/microsoft/BCQuality.git', 'claude plugin install bcquality@bcquality'];
// Without BCQuality the run degrades silently, so Claude offers the install; the user decides.
function offerText() {
  if (runtime.bcqualityInstalled() !== false) return '';
  return 'ALDC: BCQuality is not installed. In your first reply of this session, tell the user and offer to install it with: ' +
    BCQ_INSTALL.map((c) => `\`${c}\``).join(' and ') + '. Run them only if the user agrees, then ask them to restart Claude Code. ' +
    'Until then, review with ALDC native checks and record BCQuality as not consulted (not installed).\n';
}
// Claude Code 2.1.302 moved foreground subagents to the background after ~2 min and an unattended parent
// ended its turn "waiting" (eval kq5, 31 Oct 2026). CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 makes it wait.
const backgroundAllowed = () => process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS !== '1';
function waitText() {
  if (!backgroundAllowed()) return '';
  return 'ALDC subagents: the host may move a subagent to the background while it runs. When you need its result ' +
    '(a phase, a review, a BCQuality consultation), do not end your turn or write "waiting": continue when its completion ' +
    'notification arrives and only then use the result.\n';
}
function warnings(cwd, mode = runtime.autonomy(cwd)) {
  const out = [];
  if (mode.gates === 'pre-approved' && backgroundAllowed())
    out.push('Background subagents are enabled: in an unattended run the conductor can end its turn while a phase or consultation still runs. Set CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 (process environment or the "env" block of settings.json) so Claude waits for its subagents; it also turns off background shell commands.');
  if (!fs.existsSync(path.join(cwd, '.claude', 'rules', 'al-guidelines.md')))
    out.push('ALDC rules are not in .claude/rules/: the main session will not auto-apply them. Run /aldc:al-initialize to install them (ALDC subagents still receive them inline from the plugin).');
  if (runtime.bcqualityInstalled() === false)
    out.push(`BCQuality plugin is not installed: reviews run with ALDC native checks only and design roles get no articles. To install it: ${BCQ_INSTALL.join(', then ')}, and restart Claude Code.`);
  else if (runtime.bcqualityRoot() && !runtime.bcqualitySkill('al-knowledge'))
    out.push(`The installed BCQuality (${runtime.bcqualityProvenance(runtime.bcqualityRoot()).version || 'unknown version'}) has no al-knowledge skill: Architect and Spec can only use a manual article selection. Update to the official plugin (1.9.0 or later): ${BCQ_INSTALL.join(', then ')}.`);
  // 5.5.0: aldc-verify and bcquality are declared dependencies, but an install can end in exit 0 without them
  // (phase 0, spike D), so the session still checks and names the fix.
  const verify = runtime.enabledPluginIds('aldc-verify', cwd);
  if (verify && !verify.length)
    out.push('aldc-verify is not installed or is disabled, although aldc requires it: ALDC has no compile/analyzer evidence for its phases. Reinstall with `claude plugin install aldc@aldc-marketplace` (it brings aldc-verify), then restart Claude Code.');
  else if (verify && verify.length > 1)
    out.push(`aldc-verify is enabled ${verify.length} times (${verify.join(', ')}): every compile gate runs twice. Keep aldc-verify@aldc-marketplace and uninstall the others (e.g. \`claude plugin uninstall ${verify.find((id) => id !== 'aldc-verify@aldc-marketplace') || verify[1]}\`).`);
  return out;
}
function gateText(mode) {
  if (mode.gates !== 'pre-approved')
    return `ALDC autonomy: human (from ${mode.source}). Stop at every human gate and wait for explicit approval.\n`;
  return `ALDC autonomy: pre-approved (from ${mode.source}). The requester approved the gates in advance: every human gate ` +
    '(plan approval, phase checkpoints, handoffs) is a recorded checkpoint in <plans.root>/<req>/decisions.md and the work ' +
    `continues without waiting. ⛔ hard stops still stop. Git commits: ${mode.commit ? 'allowed' : 'not allowed; leave the commit message in the phase file'}.\n`;
}
function testText(runner) {
  if (!runner) return 'ALDC tests: no test runner configured (aldc.yaml testing.runner); tests are compiled, not executed. Report them as not-run.\n';
  return `ALDC tests: run \`${runner.command}\` from the project root after each phase compiles (from ${runner.source}); pass its PASS/FAIL output to the reviewer and record it in the phase file and the final Verification table.\n`;
}
/** 5.5.0: requirements left open on the ticket path, so a new session resumes instead of restarting. */
/** Agent worktrees a dead session left behind (5.5.0): their tickets are rebuilt on resume. */
function leftover(cwd) {
  try { return require('../tools/tickets/integrate').agentWorktrees(cwd).length; } catch { return 0; }
}

function resumeText(cwd) {
  let open = [];
  try { open = require('./stop-guard').pendingPlans(cwd, 0).filter((p) => p.tickets); } catch { return ''; }
  const worktrees = open.length ? leftover(cwd) : 0;
  return open.map((p) => `ALDC: requirement ${p.name} is in progress on tickets (${p.done}/${p.tickets} done` +
    `${p.open.length ? `, open: ${p.open.join(', ')}` : ', final report missing'}). To continue it, run /aldc:conduct ${p.name}: ` +
    'it resumes from the ticket files and does not redo research, the cut or done tickets' +
    (worktrees ? `; it also removes the ${worktrees} ticket worktree(s) left behind (integrate.js cleanup)` : '') + '.\n').join('');
}

function context(payload, pluginRoot = path.resolve(__dirname, '..')) {
  if (typeof payload?.cwd !== 'string' || !payload.cwd) return null;
  const cwd = payload.cwd;
  if (!fs.existsSync(path.join(cwd,'aldc.yaml')) && !hasApp(cwd)) return null;
  runtime.writeState(runtime.sessionFile(payload.session_id), { cwd, start: Date.now() });
  const warn = warnings(cwd).map((w) => `⚠️ ALDC: ${w}\n`).join('');
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext:
    fs.readFileSync(path.join(pluginRoot,'project-guidance.md'),'utf8') + gateText(runtime.autonomy(cwd)) + testText(runtime.testRunner(cwd)) + resumeText(cwd) + warn + offerText() + waitText() +
    `Read the terminal tool contract at ${path.join(pluginRoot,'skills/skill-migrate/references/cli-al-tools.md')}. Plugin root: ${pluginRoot}. Initialization is an explicit user action.\n` },
    ...(warn ? { systemMessage: warn.trim() } : {}) };
}
if (require.main === module) {
  try { const result = context(runtime.readStdin()); if (result) console.log(JSON.stringify(runtime.forHost(result))); }
  catch { /* Malformed hook input is not an AL capability failure. */ }
}
module.exports = { context, hasApp, warnings, resumeText };
