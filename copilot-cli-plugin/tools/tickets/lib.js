'use strict';
// ALDC ticket tools: shared configuration, with no host dependencies (Node 20+, no npm packages).
// The same files ship on every surface (Claude Code plugin, Codex, Copilot CLI) and in this
// repository, so nothing here may assume a host.
//
// plans.root: the project's aldc.yaml, else the aldc.yaml of the surface that ships these files
// (the nearest one above this folder: .claude/plans, .agents/plans or .github/plans), else
// .github/plans.
//
// work.dir: ALDC's working folder inside the project. Ticket worktrees (<work.dir>/worktrees) and
// the compile gate's state live under it, and nothing in it is ever integrated into a requirement
// branch. ALDC_WORK_DIR, else aldc.yaml (project, then surface), else .aldc. The Claude Code
// surface ships .claude, where that host keeps its own agent worktrees.
//
// unshipped: what an integration never takes into a requirement branch. ALDC's own folders (work.dir,
// plans.root, audits.root) and the folders agent hosts keep in a project, whichever host runs: a
// project worked from two hosts must not get one host's state committed by the other.
const fs = require('fs');
const path = require('path');

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

/** Value of `<block>:` → `<key>:` in a simple two-level YAML file (comments and quotes stripped). */
function yamlValue(text, block, key) {
  if (!text) return null;
  let inBlock = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) inBlock = new RegExp(`^${block}:\\s*(#.*)?$`).test(line);
    else if (inBlock) {
      const m = line.match(new RegExp(`^\\s+${key}:\\s*("([^"]*)"|'([^']*)'|([^#\\s]+))`));
      if (m) return m[2] ?? m[3] ?? m[4];
    }
  }
  return null;
}

/** The aldc.yaml of the surface that ships these tools: the nearest one above this folder. */
function surfaceYaml(from = __dirname) {
  let dir = from;
  for (let i = 0; i < 5; i++) {
    const file = path.join(dir, 'aldc.yaml');
    if (fs.existsSync(file)) return file;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** First value of block.key: project aldc.yaml, then the surface aldc.yaml. */
function setting(project, block, key) {
  const own = yamlValue(read(path.join(project || '.', 'aldc.yaml')), block, key);
  if (own != null) return { value: own, source: 'project aldc.yaml' };
  const surface = surfaceYaml();
  const shipped = surface ? yamlValue(read(surface), block, key) : null;
  return shipped != null ? { value: shipped, source: 'surface aldc.yaml' } : null;
}

function plansRoot(project) {
  const s = setting(project, 'plans', 'root');
  return path.resolve(project, s ? s.value : '.github/plans');
}

/** How many ticket implementers may run at once: ALDC_PARALLEL > aldc.yaml tickets.parallel > 3. */
function parallel(project) {
  const valid = (v) => /^\d+$/.test(String(v || '').trim()) && +v >= 1;
  const env = (process.env.ALDC_PARALLEL || '').trim();
  if (valid(env)) return { parallel: +env, source: 'ALDC_PARALLEL' };
  const s = setting(project, 'tickets', 'parallel');
  if (s && valid(s.value)) return { parallel: +s.value, source: s.source };
  return { parallel: 3, source: 'default' };
}

/** ALDC's working folder, relative to the project with forward slashes: { dir, source }.
 * ALDC_WORK_DIR > aldc.yaml work.dir > .aldc. A value that is not a folder inside the project
 * (absolute, with .., the project itself or .git) is skipped: everything under it is left out
 * of every integration, so a wrong value must not widen that. */
function workDir(project) {
  const clean = (v) => String(v || '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  const valid = (v) => { const d = clean(v); return !!d && !path.isAbsolute(d) && !/^[a-z]:/i.test(d) && !d.split('/').some((p) => !p || p === '.' || p === '..') && d.split('/')[0].toLowerCase() !== '.git'; };
  const env = process.env.ALDC_WORK_DIR;
  if (valid(env)) return { dir: clean(env), source: 'ALDC_WORK_DIR' };
  const s = setting(project, 'work', 'dir');
  if (s && valid(s.value)) return { dir: clean(s.value), source: s.source };
  return { dir: '.aldc', source: 'default' };
}

const HOST_DIRS = ['.claude', '.agents', '.aldc'];

/** Project-relative folders (forward slashes) that are never integrated, outermost only. */
function unshipped(project) {
  const root = path.resolve(project || '.');
  const rel = (abs) => { const r = path.relative(root, abs).split(path.sep).join('/'); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : null; };
  const audits = setting(project, 'audits', 'root');
  const all = [...new Set([workDir(project).dir, rel(plansRoot(project)), rel(path.resolve(root, audits ? audits.value : '.github/audits')), ...HOST_DIRS].filter(Boolean))];
  return all.filter((d) => !all.some((o) => o !== d && d.startsWith(o + '/')));
}

module.exports = { read, yamlValue, surfaceYaml, setting, plansRoot, parallel, workDir, unshipped };
