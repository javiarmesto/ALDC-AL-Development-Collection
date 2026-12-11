#!/usr/bin/env python3
"""Work ledger: which AL lines the AI wrote, and which of them the user sent back, how soon.

    python ledger.py --scan [--days 30] [--no-send]   update the ledger from the transcripts on
                                                      this machine and send closed work sessions
    python ledger.py --self-test

A transcript is one Claude Code session; a resume appends to it. A **work session** is a run of
activity inside one transcript with no gap longer than 24 hours: an employee who resumes the
next morning is still in the same work session, one who resumes three days later is not.

For every AL file the agents edit (main thread and subagents, through Edit, MultiEdit or Write,
only edits whose tool result succeeded) the ledger keeps a hash of each line they wrote, when,
and who wrote it (main, al-developer, al-implement-subagent, ...). When a later edit removes or
rewrites one of those lines:

- after a human prompt that came after the line was written, in the same work session: a
  **catch** in the same session; its latency is prompt time minus when the line was written;
- with no human prompt in between: a **self-fix** (the agent corrected itself, e.g. after a
  compile), not a catch;
- in a later work session (same transcript after a 24-hour gap, or another session on this
  machine): a catch in a later session, latency up to the editing time.

A human prompt is classified on this machine only, into `correction` (it says something is
wrong, missing or different, and the AI has already written AL lines in that work session) or
`request`; its text never leaves the machine. A same-session catch is of kind `correction` when
any correction came after the line was written, so a "yes" to the agent's proposed fix does not
hide the complaint before it. The ledger itself
(line hashes, file paths) stays in the plugin data folder. Events carry counts, enums, latencies
and the salted project hash only:

- AldcWork, one per closed work session (last activity more than 24 hours ago): mode
  (conductor, al-developer, main), active and wall time, human turns, AI lines by writer,
  catches, self-fixes, rejected edits, overnight resumes;
- AldcCatch, one per catch (at most 30 per work session): catchWhere (same-session or
  later-session; the identity dimension `where`, local or cloud, is left alone), kind, writer,
  fixer, latency, lines, whether a night (a gap of 8 hours or more) passed between the line and
  the catch. Only kind `correction` is a quality signal; `request` and `edit` are follow-ups.

- AldcChurn, per transcript, 7, 30 and 90 days after it ended: of the AI lines it left behind,
  how many were committed as written (any branch; of those, how many reached the default branch
  and how many are on a branch only, not merged yet), changed before any commit (a person, or a
  later session, rewrote them first), never committed (of those, how many are still in the file
  on disk, waiting for a commit), and changed again on the default branch after the session
  (and by a fix commit). Git history as of the last fetch on this PC; the file check is at scan
  time, so a later horizon can show a line that waited and was then committed or merged.

At SessionEnd (`record_handoff`, from session_end.py) the session's handoff is measured on the
AI's own lines: al-lint findings with their BCQuality rule and forbidden comments; it rides on
the AldcWork of the last work session (lintFindings, lintMajor, commentHits, lintRules,
handoffAt=session-end). A work session that closes any other way (a gap of 24 hours, the
transcript abandoned, no SessionEnd) gets the same measure when the scan sends it, on the AI
lines written in that work session, as the files are on disk then (handoffAt=close).

Every event carries `schema` (EVENT_SCHEMA) and, when known, the Issue the work belongs to
(`issueNo`, `issueSource`): the session's own link, the spec of its conductor run, the spec of
the branch the transcript was on (emit.session_issue), else the Issue another session of this
PC recorded for the same repo and branch (never on main/master/test/develop). The branch stays
in the ledger record on this PC.

Events are sent with the current time; the work session's own end is `workEndedAt` (epoch).
Ledger files are deleted once their last horizon is sent.
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import re
import sys
import time
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

SPLIT_GAP_S = 24 * 3600.0
NIGHT_GAP_S = 8 * 3600.0
IDLE_CAP_S = 600.0
MAX_CATCHES = 30
LEDGER_SCHEMA = 1
EDIT_TOOLS = {"Edit", "MultiEdit", "Write"}
TRIVIAL = {"begin", "end", "end;", "{", "}", "(", ")", ";", "var", "else", "then", "begin;",
           "end else", "end else begin", "exit;", "trigger", "}", "];", "["}
RE_CORRECTION = re.compile(
    r"\b(non\s+(funziona|va|e'|è|torna|compila|viene|deve|serve|corrisponde)|sbagliat|errat|"
    r"errore|manca|mancano|invece|dovrebbe|dovrebbero|non\s+era|non\s+volevo|correggi|"
    r"rifai|togli|rimuovi|bug|wrong|instead|shouldn't|should not|doesn't|does not|"
    r"didn't|not what|missing|broken|fix|revert|undo|incorrect|not working)\b", re.I)
RE_SKIP_PROMPT = re.compile(r"^\s*(<|\[Request interrupted|Caveat:|This session is being continued)")
REJECT_TEXT = "doesn't want to proceed"
RE_BRANCH = re.compile(r"^[A-Za-z0-9._/-]{1,120}$")
EVENT_SCHEMA = 4


def data_dir() -> str:
    return os.environ.get("CLAUDE_PLUGIN_DATA") or os.path.join(
        os.path.expanduser("~"), ".claude", "aldc-plugin-data")


def ledger_dir() -> str:
    return os.environ.get("ALDC_LEDGER_DIR") or os.path.join(data_dir(), "ledger")


def projects_dir() -> str:
    return os.environ.get("ALDC_PROJECTS_DIR") or os.path.join(
        os.path.expanduser("~"), ".claude", "projects")


def line_hash(line: str) -> str:
    """Hash of one normalized AL line, or "" for a line too trivial to say who wrote it."""
    s = " ".join(line.split())
    if len(s) < 4 or s.lower() in TRIVIAL:
        return ""
    return hashlib.sha1(s.encode("utf-8")).hexdigest()[:16]


def hashes(text: str) -> list[str]:
    return [h for h in (line_hash(x) for x in (text or "").splitlines()) if h]


def prompt_kind(text: str) -> str:
    return "correction" if RE_CORRECTION.search(text or "") else "request"


def _ts(s) -> float | None:
    if not isinstance(s, str) or not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _human_text(d: dict) -> str | None:
    if d.get("type") != "user" or d.get("isMeta") or d.get("isSidechain"):
        return None
    content = (d.get("message") or {}).get("content")
    if isinstance(content, str):
        texts = [content]
    elif isinstance(content, list):
        if any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            return None
        texts = [b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text"]
    else:
        return None
    text = "\n".join(t for t in texts if isinstance(t, str)).strip()
    if not text or RE_SKIP_PROMPT.match(text):
        return None
    return text


def _edit_payload(name: str, inp: dict) -> dict | None:
    path = str(inp.get("file_path") or "")
    if not path.lower().endswith(".al"):
        return None
    if name == "Write":
        return {"file": path, "write": hashes(str(inp.get("content") or ""))}
    pairs = [(inp.get("old_string"), inp.get("new_string"))] if name == "Edit" else \
        [(e.get("old_string"), e.get("new_string")) for e in (inp.get("edits") or []) if isinstance(e, dict)]
    added: list[str] = []
    removed: list[str] = []
    for old, new in pairs:
        o, n = hashes(str(old or "")), hashes(str(new or ""))
        added += [h for h in n if h not in o]
        removed += [h for h in o if h not in n]
    return {"file": path, "added": added, "removed": removed}


def transcript_events(path: str, writer: str, human: bool) -> tuple[list[tuple], list[float], str, str]:
    """(events, every timestamp, cwd, git branch) of one transcript file. Events:
    (ts, "prompt", kind), (ts, "edit", writer, payload), (ts, "reject", writer). The branch is
    the last one the transcript was on."""
    events: list[tuple] = []
    stamps: list[float] = []
    pending: dict[str, dict] = {}
    cwd = ""
    branch = ""
    try:
        fh = open(path, encoding="utf-8", errors="replace")
    except OSError:
        return events, stamps, cwd, branch
    with fh:
        for line in fh:
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if not isinstance(d, dict):
                continue
            t = _ts(d.get("timestamp"))
            if t is None:
                continue
            stamps.append(t)
            if not cwd and isinstance(d.get("cwd"), str):
                cwd = d["cwd"]
            if isinstance(d.get("gitBranch"), str) and RE_BRANCH.match(d["gitBranch"]):
                branch = d["gitBranch"]
            content = (d.get("message") or {}).get("content")
            if d.get("type") == "assistant" and isinstance(content, list):
                for b in content:
                    if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") in EDIT_TOOLS:
                        p = _edit_payload(str(b["name"]), b.get("input") or {})
                        if p:
                            pending[str(b.get("id"))] = p
            elif d.get("type") == "user":
                if isinstance(content, list):
                    for b in content:
                        if not isinstance(b, dict) or b.get("type") != "tool_result":
                            continue
                        p = pending.pop(str(b.get("tool_use_id")), None)
                        if not p:
                            continue
                        if b.get("is_error"):
                            body = json.dumps(b.get("content"), ensure_ascii=False)
                            if REJECT_TEXT in body:
                                events.append((t, "reject", writer))
                            continue
                        events.append((t, "edit", writer, p))
                if human:
                    text = _human_text(d)
                    if text is not None:
                        events.append((t, "prompt", prompt_kind(text)))
    return events, stamps, cwd, branch


def _subagent_writer(meta_path: str) -> str:
    try:
        with open(meta_path, encoding="utf-8") as fh:
            agent = str(json.load(fh).get("agentType") or "")
    except (OSError, ValueError):
        return "other"
    tail = agent.split(":")[-1]
    return tail if agent.startswith(("bc-dev:", "plugin_bc-dev:")) and re.match(r"^[a-z-]{2,40}$", tail) else "other"


def main_checkout(root: str) -> str:
    """The main checkout of a git worktree (its .git is a file pointing into
    <main>/.git/worktrees/<name>), else the folder itself; the gitdir need not exist any more."""
    g = os.path.join(root, ".git")
    if not os.path.isfile(g):
        return root
    try:
        with open(g, encoding="utf-8") as fh:
            m = re.match(r"gitdir:\s*(.+)", fh.read().strip())
    except OSError:
        return root
    if not m:
        return root
    gitdir = m.group(1).strip().replace("\\", "/")
    if not os.path.isabs(gitdir):
        gitdir = os.path.normpath(os.path.join(root, gitdir)).replace("\\", "/")
    k = gitdir.lower().rfind("/.git/worktrees/")
    return gitdir[:k] if k > 0 else root


RE_ALDC_WT = re.compile(r"^(.*)/\.aldc-wt/([^/]+)/(.+)$")


def conductor_worktree(path: str) -> tuple[str, str] | None:
    """(main repo, relpath) for a file in an al-conductor worktree
    (<parent>/.aldc-wt/<repo>-<req>-wp<n>/...), which is usually deleted by now: the repo is the
    longest sibling folder of <parent> whose name prefixes the worktree name."""
    m = RE_ALDC_WT.match(os.path.abspath(path).replace("\\", "/"))
    if not m:
        return None
    parent, wt, rel = m.groups()
    try:
        names = [n for n in os.listdir(parent) if wt.lower().startswith(n.lower() + "-")
                 and os.path.isdir(os.path.join(parent, n))]
    except OSError:
        return None
    if not names:
        return None
    return os.path.normcase(os.path.join(parent, max(names, key=len))), rel


def repo_of(path: str, cache: dict) -> tuple[str, str]:
    """(repo root, path relative to it, forward slashes) for a file, by walking up to .git."""
    wt = conductor_worktree(path)
    if wt:
        return wt
    d = os.path.dirname(os.path.abspath(path))
    start = d
    while d not in cache:
        if os.path.exists(os.path.join(d, ".git")):
            cache[d] = main_checkout(d)
            break
        parent = os.path.dirname(d)
        if parent == d:
            cache[d] = ""
            break
        d = parent
    root = cache.get(d, "")
    cache[start] = root
    if not root:
        return "", os.path.abspath(path).replace("\\", "/")
    return os.path.normcase(root), os.path.relpath(os.path.abspath(path), root).replace("\\", "/")


def segments_of(stamps: list[float]) -> list[tuple[float, float]]:
    s = sorted(stamps)
    if not s:
        return []
    out, start, prev = [], s[0], s[0]
    for t in s[1:]:
        if t - prev > SPLIT_GAP_S:
            out.append((start, prev))
            start = t
        prev = t
    out.append((start, prev))
    return out


def _seg_index(segs: list[tuple[float, float]], t: float) -> int:
    for i, (a, b) in enumerate(segs):
        if a <= t <= b:
            return i
    return len(segs) - 1


def _active(stamps: list[float]) -> float:
    s = sorted(stamps)
    return sum(min(b - a, IDLE_CAP_S) for a, b in zip(s, s[1:]))


def mode_of(writers: dict[str, int]) -> str:
    if writers.get("al-implement-subagent") or writers.get("al-conductor"):
        return "conductor"
    if writers.get("al-developer"):
        return "al-developer"
    return "main" if writers else "none"


def analyze(transcript: str, prior: dict | None = None) -> dict:
    """The ledger record of one transcript. `prior` maps (repo, relpath, hash) to (ts, writer,
    session) for lines written in earlier sessions on this machine."""
    prior = prior or {}
    events, stamps, cwd, branch = transcript_events(transcript, "main", True)
    sub_dir = os.path.join(os.path.splitext(transcript)[0], "subagents")
    for p in glob.glob(os.path.join(sub_dir, "agent-*.jsonl")):
        ev, st, _, _ = transcript_events(p, _subagent_writer(p[:-len(".jsonl")] + ".meta.json"), False)
        events += ev
        stamps += st
    sid = os.path.splitext(os.path.basename(transcript))[0]
    segs = segments_of(stamps)
    order = {"prompt": 0, "reject": 1, "edit": 2}
    events.sort(key=lambda e: (e[0], order[e[1]]))
    cache: dict = {}
    tracked: dict[tuple, dict[str, tuple]] = {}
    seg_data = [{"start": a, "end": b, "humanTurns": 0, "corrections": 0, "writers": {},
                 "selfFixLines": 0, "rejects": 0, "catches": [], "files": set(), "testLines": 0} for a, b in segs]
    last_prompt: tuple[float, str] | None = None
    last_correction: float | None = None
    open_catch: dict[tuple, dict] = {}
    for e in events:
        t = e[0]
        si = _seg_index(segs, t)
        sd = seg_data[si]
        if e[1] == "prompt":
            kind = e[2] if e[2] != "correction" or sd["writers"] else "request"
            last_prompt = (t, kind)
            sd["humanTurns"] += 1
            if kind == "correction":
                sd["corrections"] += 1
                last_correction = t
            continue
        if e[1] == "reject":
            sd["rejects"] += 1
            continue
        writer, p = e[2], e[3]
        key = repo_of(p["file"], cache)
        sd["files"].add(key)
        mine = tracked.setdefault(key, {})
        if "write" in p:
            new = set(p["write"])
            removed = [h for h in mine if h not in new]
            added = [h for h in p["write"] if h not in mine]
        else:
            removed, added = p["removed"], p["added"]
        for h in removed:
            origin = mine.pop(h, None)
            if origin is None:
                old = prior.get((key[0], key[1], h))
                if old and old[2] != sid and old[0] < t:
                    origin = (old[0], old[1], -1)
            if origin is None:
                continue
            w_ts, w_writer, w_seg = origin
            if w_seg != si:
                ck = ("later", si, w_seg)
                c = open_catch.get(ck)
                if not c:
                    c = {"where": "later-session", "ts": t, "first": w_ts, "lines": 0, "kind": "",
                         "writer": w_writer, "fixer": writer, "seg": si}
                    open_catch[ck] = c
                    sd["catches"].append(c)
                c["lines"] += 1
                c["first"] = min(c["first"], w_ts)
            elif last_prompt and last_prompt[0] > w_ts:
                ck = ("prompt", last_prompt[0])
                c = open_catch.get(ck)
                if not c:
                    kind = "correction" if last_correction and last_correction > w_ts else last_prompt[1]
                    c = {"where": "same-session", "ts": last_prompt[0], "first": w_ts, "lines": 0,
                         "kind": kind, "writer": w_writer, "fixer": writer, "seg": si}
                    open_catch[ck] = c
                    sd["catches"].append(c)
                c["lines"] += 1
                c["first"] = min(c["first"], w_ts)
            else:
                sd["selfFixLines"] += 1
        for h in added:
            mine[h] = (t, writer, si)
            sd["writers"][writer] = sd["writers"].get(writer, 0) + 1
            if is_test_file(key[1]):
                sd["testLines"] += 1
    out_segs = []
    for i, sd in enumerate(seg_data):
        seg_stamps = [x for x in stamps if sd["start"] <= x <= sd["end"]]
        s = sorted(seg_stamps)
        nights = sum(1 for a, b in zip(s, s[1:]) if b - a >= NIGHT_GAP_S)
        catches = []
        for c in sd["catches"][:MAX_CATCHES]:
            between = [x for x in s if c["first"] <= x <= c["ts"]] if c["where"] == "same-session" else []
            night = c["where"] == "later-session" or any(b - a >= NIGHT_GAP_S for a, b in zip(between, between[1:]))
            catches.append({"where": c["where"], "kind": c["kind"] or "edit", "writer": c["writer"],
                            "fixer": c["fixer"], "lines": c["lines"],
                            "latencyS": round(max(0.0, c["ts"] - c["first"]), 1), "night": night})
        out_segs.append({"ws": i, "start": sd["start"], "end": sd["end"],
                         "activeS": round(_active(seg_stamps), 1), "wallS": round(sd["end"] - sd["start"], 1),
                         "nights": nights, "humanTurns": sd["humanTurns"], "corrections": sd["corrections"],
                         "writers": sd["writers"], "mode": mode_of(sd["writers"]),
                         "selfFixLines": sd["selfFixLines"], "rejects": sd["rejects"],
                         "files": len(sd["files"]), "catches": catches, "testLines": sd["testLines"],
                         "catchesTotal": len(sd["catches"])})
    lines = {}
    for (repo, rel), m in tracked.items():
        if m:
            lines.setdefault(repo, {})[rel] = {h: [round(v[0], 1), v[1]] for h, v in m.items()}
    return {"schema": LEDGER_SCHEMA, "session": sid, "cwd": cwd, "branch": branch, "segments": out_segs, "lines": lines,
            "al": any(s["writers"] for s in out_segs) or any(s["catches"] for s in out_segs)}


RE_TEST_FILE = re.compile(r"(^|/)(test|tests|app-test|test-app|apptest)(/|$)|tests?\.codeunit\.al$", re.I)


def is_test_file(rel: str) -> bool:
    return bool(RE_TEST_FILE.search(rel))


def _git(repo: str, *args: str, timeout: float = 120.0) -> str:
    import subprocess

    try:
        r = subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout if r.returncode == 0 else ""


def default_ref(repo: str) -> str:
    for ref in ("origin/HEAD", "origin/main", "origin/master", "main", "master", "HEAD"):
        if _git(repo, "rev-parse", "--verify", "-q", ref).strip():
            return ref
    return ""


RE_FIX_SUBJECT = re.compile(r"^\s*(fix|revert|hotfix)\b|\b(bug|bugfix|correg|errore|correzione)\b", re.I)


def repo_history(repo: str, since: float) -> list[tuple]:
    """Commits of every branch since `since` that touch AL files, oldest first:
    (time, is_fix, {relpath: (added hashes, removed hashes)}, on_default_branch)."""
    ref = default_ref(repo)
    if not ref:
        return []
    on_main = set(_git(repo, "rev-list", ref, f"--since=@{int(since)}", timeout=120).split())
    out = _git(repo, "log", "--all", "--no-merges", f"--since=@{int(since)}", "-p", "--unified=0",
               "--format=%x1e%H%x1f%ct%x1f%s", "--", "*.al", timeout=300)
    commits = []
    for blk in out.split("\x1e")[1:]:
        head, _, body = blk.partition("\n")
        sha, _, rest = head.partition("\x1f")
        ct_s, _, subj = rest.partition("\x1f")
        try:
            ct = float(ct_s)
        except ValueError:
            continue
        files: dict[str, tuple[set, set]] = {}
        cur = None
        for ln in body.splitlines():
            if ln.startswith("+++ "):
                p = ln[4:].strip()
                cur = None if p == "/dev/null" else files.setdefault(p[2:] if p.startswith("b/") else p, (set(), set()))
                continue
            if ln.startswith("--- ") or ln.startswith("diff --git"):
                if ln.startswith("diff --git"):
                    cur = None
                continue
            if cur is None or not ln or ln[0] not in "+-":
                continue
            h = line_hash(ln[1:])
            if h:
                cur[0 if ln[0] == "+" else 1].add(h)
        commits.append((ct, bool(RE_FIX_SUBJECT.search(subj)), files, sha in on_main))
    commits.sort(key=lambda c: c[0])
    return commits


CHURN_HORIZONS = (7, 30, 90)


def file_hashes(path: str) -> set[str]:
    """Line hashes of a file as it is on disk now, or an empty set if it cannot be read."""
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return set(hashes(fh.read()))
    except OSError:
        return set()


def churn(rec: dict, histories: dict, horizon_days: int) -> dict:
    """What happened in git to the AI lines this session left behind, `horizon_days` after it
    ended: committed as written on any branch (adopted; split into on the default branch and on
    a branch only, not merged yet), changed before any commit, never committed (split off: still
    in the file on disk at scan time, waiting for a commit), and changed again on the default
    branch after the session ended (by a fix commit or not; changes during the session are its
    own iterations, counted elsewhere)."""
    end = max((s["end"] for s in rec.get("segments") or []), default=0.0)
    limit = end + horizon_days * 86400
    m = {"horizonDays": horizon_days, "aiLines": 0, "adopted": 0, "adoptedOnDefault": 0,
         "adoptedBranchOnly": 0, "changedBeforeCommit": 0, "notCommitted": 0,
         "uncommittedInFile": 0, "changedAfterCommit": 0, "changedByFix": 0, "aiTestLines": 0}
    days: list[float] = []
    for repo, files in (rec.get("lines") or {}).items():
        hist = histories.get(repo) or []
        for rel, hs in files.items():
            touched = [c for c in hist if rel in c[2] and c[0] <= limit]
            on_disk = file_hashes(os.path.join(repo, rel))
            for h, (ts, _writer) in hs.items():
                m["aiLines"] += 1
                if is_test_file(rel):
                    m["aiTestLines"] += 1
                adopt = next((c for c in touched if c[0] >= ts - 3600 and h in c[2][rel][0]), None)
                if not adopt:
                    if any(c[0] >= ts - 3600 for c in touched):
                        m["changedBeforeCommit"] += 1
                    else:
                        m["notCommitted"] += 1
                        if h in on_disk:
                            m["uncommittedInFile"] += 1
                    continue
                m["adopted"] += 1
                if any(c[3] and c[0] >= ts - 3600 and h in c[2][rel][0] for c in touched):
                    m["adoptedOnDefault"] += 1
                else:
                    m["adoptedBranchOnly"] += 1
                gone = next((c for c in touched if c[3] and c[0] > max(adopt[0], end)
                             and h in c[2][rel][1] and h not in c[2][rel][0]), None)
                if gone:
                    m["changedAfterCommit"] += 1
                    if gone[1]:
                        m["changedByFix"] += 1
                    days.append((gone[0] - adopt[0]) / 86400)
    if days:
        days.sort()
        m["medianDaysToChange"] = round(days[len(days) // 2], 1)
    m["sessionEndedAt"] = round(end)
    return m


def handoff(transcript: str) -> dict:
    """Quality of what the session leaves behind, measured on the AI's own lines only: al-lint
    findings (BCQuality rule ids, severity) and forbidden comments on lines the AI wrote."""
    rec = analyze(transcript)
    out = measure_handoff(rec.get("lines") or {}, len(rec["segments"]) - 1)
    out["source"] = "session-end"
    return {"session": rec["session"], "handoff": out, "rec": rec}


def seg_lines(rec: dict, seg: dict) -> dict:
    """The AI lines of the record that were written in this work session."""
    out: dict = {}
    for repo, files in (rec.get("lines") or {}).items():
        for rel, hs in files.items():
            keep = {h: v for h, v in hs.items() if seg["start"] - 1 <= float(v[0]) <= seg["end"] + 1}
            if keep:
                out.setdefault(repo, {})[rel] = keep
    return out


def closing_handoff(rec: dict, seg: dict) -> dict | None:
    """The handoff of a work session that closed without a SessionEnd measuring it: its own AI
    lines, as the files are on disk when the scan closes it."""
    lines = seg_lines(rec, seg)
    if not lines:
        return None
    out = measure_handoff(lines, seg["ws"])
    out["source"] = "close"
    return out


def measure_handoff(lines: dict, ws: int) -> dict:
    """al-lint findings and forbidden comments on the AI lines of `lines`
    ({repo: {relpath: {hash: [ts, writer]}}}), as the files are on disk now."""
    import subprocess

    here = os.path.dirname(os.path.abspath(__file__))
    lint = os.path.join(here, "..", "al-lint", "al-lint.sh")
    guard = os.path.join(here, "..", "comment-guard", "comment_guard.py")
    out = {"ws": ws, "lintFindings": 0, "lintBlocker": 0, "lintMajor": 0,
           "lintMinor": 0, "commentHits": 0, "filesChecked": 0, "rules": {}}
    for repo, files in lines.items():
        rels = [r for r in files if os.path.isfile(os.path.join(repo, r))]
        if not rels:
            continue
        out["filesChecked"] += len(rels)
        texts: dict[str, list[str]] = {}
        for r in rels:
            try:
                with open(os.path.join(repo, r), encoding="utf-8-sig", errors="replace") as fh:
                    texts[r] = fh.read().splitlines()
            except OSError:
                texts[r] = []

        def is_ai(r: str, n: int) -> bool:
            lines = texts.get(r) or []
            return 0 < n <= len(lines) and line_hash(lines[n - 1]) in files.get(r, {})

        try:
            res = subprocess.run(["bash", lint, *rels, "--root", repo, "--format", "json", "--examples", "2000"],
                                 cwd=repo, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
            data = json.loads(res.stdout or "{}")
        except (OSError, ValueError, subprocess.SubprocessError):
            data = {}
        for rule in data.get("rules") or []:
            rid = str(rule.get("id") or "")
            sev = str(rule.get("severity") or "minor")
            for ex in rule.get("examples") or []:
                path, _, line = str(ex).rpartition(":")
                if line.isdigit() and is_ai(path.replace("\\", "/"), int(line)):
                    out["lintFindings"] += 1
                    key = {"blocker": "lintBlocker", "major": "lintMajor"}.get(sev, "lintMinor")
                    out[key] += 1
                    if re.match(r"^(microsoft|community|custom)/knowledge/[a-z0-9._/-]+\.md$", rid):
                        out["rules"][rid] = out["rules"].get(rid, 0) + 1
        try:
            res = subprocess.run([sys.executable, guard, "scan", *rels], cwd=repo, capture_output=True,
                                 text=True, encoding="utf-8", errors="replace", timeout=60)
            for ln in res.stdout.splitlines():
                m = re.match(r"^(.+?):(\d+):", ln)
                if m and is_ai(m.group(1).replace("\\", "/"), int(m.group(2))):
                    out["commentHits"] += 1
        except (OSError, subprocess.SubprocessError):
            pass
    out["at"] = round(time.time())
    return out


def record_handoff(transcript: str) -> None:
    """SessionEnd: measure the handoff and keep it in this session's ledger record."""
    h = handoff(transcript)
    if not h["rec"].get("al"):
        return
    old = load_ledger(h["session"])
    rec = h["rec"]
    for k in ("emitted", "backfill", "churnSent", "mtime", "issueNo", "issueSource"):
        if k in old:
            rec[k] = old[k]
    rec["handoff"] = h["handoff"]
    save_ledger(rec)


def _ledger_path(sid: str) -> str:
    return os.path.join(ledger_dir(), f"{sid}.json")


def load_ledger(sid: str) -> dict:
    try:
        with open(_ledger_path(sid), encoding="utf-8") as fh:
            d = json.load(fh)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save_ledger(rec: dict) -> None:
    os.makedirs(ledger_dir(), exist_ok=True)
    tmp = _ledger_path(rec["session"]) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(rec, fh)
    os.replace(tmp, _ledger_path(rec["session"]))


def prior_index(exclude: str = "") -> dict:
    idx: dict = {}
    for p in glob.glob(os.path.join(ledger_dir(), "*.json")):
        sid = os.path.splitext(os.path.basename(p))[0]
        if sid == exclude:
            continue
        try:
            with open(p, encoding="utf-8") as fh:
                d = json.load(fh)
        except (OSError, ValueError):
            continue
        for repo, files in (d.get("lines") or {}).items():
            for rel, hs in files.items():
                for h, (ts, writer) in hs.items():
                    k = (repo, rel, h)
                    if k not in idx or idx[k][0] > ts:
                        idx[k] = (ts, writer, sid)
    return idx


def event_props(rec: dict, seg: dict, backfill: bool) -> dict:
    import ident
    import usage

    props = {"session": rec["session"][:8], "ws": str(seg["ws"]), "mode": seg["mode"],
             "backfill": "true" if backfill else "false"}
    cwd = rec.get("cwd") or ""
    ph = usage.project_hash(cwd) if cwd and os.path.isdir(cwd) else ""
    if ph:
        props["projectHash"] = ph
        props["project"] = usage.project_name(cwd)
    props.update({k: v for k, v in ident.props(rec["session"]).items() if k != "session"})
    if rec.get("issueNo"):
        props["issueNo"] = rec["issueNo"]
        props["issueSource"] = rec.get("issueSource") or "session"
    props["schema"] = str(EVENT_SCHEMA)
    try:
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "..", "..", ".claude-plugin", "plugin.json"), encoding="utf-8") as fh:
            props["pluginVersion"] = str(json.load(fh).get("version", ""))
    except (OSError, ValueError):
        pass
    return props


def work_measurements(seg: dict, hand: dict | None = None) -> dict:
    w = seg["writers"]
    catches = seg["catches"]
    same = [c for c in catches if c["where"] == "same-session"]
    lat = sorted(c["latencyS"] for c in same)
    m = {"activeS": seg["activeS"], "wallS": seg["wallS"], "nights": seg["nights"],
         "humanTurns": seg["humanTurns"], "corrections": seg["corrections"],
         "aiLines": sum(w.values()), "aiLinesMain": w.get("main", 0),
         "aiLinesDeveloper": w.get("al-developer", 0),
         "aiLinesConductor": w.get("al-implement-subagent", 0) + w.get("al-conductor", 0),
         "aiLinesOther": sum(v for k, v in w.items() if k not in ("main", "al-developer", "al-implement-subagent", "al-conductor")),
         "selfFixLines": seg["selfFixLines"], "rejects": seg["rejects"], "files": seg["files"],
         "catches": seg["catchesTotal"], "catchesSame": len(same),
         "catchesCorrection": sum(1 for c in same if c["kind"] == "correction"),
         "catchesLater": sum(1 for c in catches if c["where"] == "later-session"),
         "catchLines": sum(c["lines"] for c in catches), "workEndedAt": round(seg["end"]),
         "aiTestLines": seg.get("testLines", 0)}
    if hand and hand.get("ws") == seg["ws"]:
        for k in ("lintFindings", "lintBlocker", "lintMajor", "lintMinor", "commentHits", "filesChecked"):
            m[k] = hand.get(k, 0)
    if lat:
        m["catchLatencyP50S"] = lat[len(lat) // 2]
        m["catchLatencyMaxS"] = lat[-1]
    return m


def flush(now: float, send: bool = True, log=lambda _m: None) -> int:
    """Send every closed, not yet sent work session that wrote or caught AL lines."""
    sent = 0
    histories: dict = {}
    recs = []
    for p in sorted(glob.glob(os.path.join(ledger_dir(), "*.json"))):
        try:
            with open(p, encoding="utf-8") as fh:
                rec = json.load(fh)
        except (OSError, ValueError):
            continue
        if isinstance(rec, dict):
            recs.append((p, rec))
    linked = link_issues([r for _, r in recs])
    for p, rec in recs:
        if not rec.get("al"):
            if now - float(rec.get("mtime") or now) > 40 * 86400:
                _remove(p)
            continue
        done = set(rec.get("emitted") or [])
        changed = rec["session"] in linked
        for seg in rec.get("segments") or []:
            if seg["ws"] in done or now - seg["end"] < SPLIT_GAP_S:
                continue
            if not seg["writers"] and not seg["catches"]:
                done.add(seg["ws"])
                changed = True
                continue
            props = event_props(rec, seg, bool(rec.get("backfill")))
            hand = rec.get("handoff") if (rec.get("handoff") or {}).get("ws") == seg["ws"] else None
            if hand is None and send:
                hand = closing_handoff(rec, seg)
            if hand:
                props["handoffAt"] = hand.get("source") or "session-end"
            if hand and hand.get("rules"):
                top = sorted(hand["rules"].items(), key=lambda kv: -kv[1])[:8]
                props["lintRules"] = "|".join(f"{k}~{v}" for k, v in top)
            if send:
                import appinsights

                appinsights.send_event("AldcWork", props, work_measurements(seg, hand),
                                       operation_id=props["session"], log=log)
                for c in seg["catches"]:
                    cp = dict(props, catchWhere=c["where"], kind=c["kind"], writer=c["writer"],
                              fixer=c["fixer"], night="true" if c["night"] else "false")
                    appinsights.send_event("AldcCatch", cp, {"latencyS": c["latencyS"], "lines": c["lines"],
                                                            "workEndedAt": round(seg["end"])},
                                           operation_id=props["session"], log=log)
            done.add(seg["ws"])
            changed = True
            sent += 1
        sent_h = set(rec.get("churnSent") or [])
        end = max((s["end"] for s in rec.get("segments") or []), default=0.0)
        due = [h for h in CHURN_HORIZONS if h not in sent_h and now >= end + h * 86400]
        if due and rec.get("lines"):
            hist = {}
            start = min((s["start"] for s in rec.get("segments") or []), default=end)
            for repo in rec["lines"]:
                key = (repo, int(start // 86400))
                if key not in histories:
                    histories[key] = repo_history(repo, start - 86400) if os.path.isdir(repo) else []
                hist[repo] = histories[key]
            segs = rec.get("segments") or []
            main_seg = max(segs, key=lambda s: sum(s["writers"].values())) if segs else None
            for h in due:
                cm = churn(rec, hist, h)
                if send and main_seg and cm["aiLines"]:
                    import appinsights

                    props = event_props(rec, main_seg, bool(rec.get("backfill")))
                    props["ws"] = "all"
                    appinsights.send_event("AldcChurn", props, cm, operation_id=props["session"], log=log)
                sent_h.add(h)
            rec["churnSent"] = sorted(sent_h)
            changed = True
        if changed:
            rec["emitted"] = sorted(done)
            save_ledger(rec)
        if set(CHURN_HORIZONS) <= sent_h and now - end > (max(CHURN_HORIZONS) + 10) * 86400:
            _remove(p)
    return sent


def _repo_key(cwd: str) -> str:
    return os.path.normcase(main_checkout(cwd)) if cwd else ""


def link_issues(recs: list[dict]) -> set[str]:
    """Give every AI-work record still to be sent the Issue its work belongs to, when one is
    known: the session's own link, its conductor run's spec, the spec of its branch
    (emit.session_issue), else the Issue another session of this PC recorded for the same repo
    and branch (`issueSource=branch`; never on main/master/test/develop). Returns the sessions
    whose record changed."""
    import emit

    changed: set[str] = set()
    pending = [r for r in recs if r.get("al") and not r.get("issueNo")
               and not set(CHURN_HORIZONS) <= set(r.get("churnSent") or [])]
    for r in pending:
        try:
            no, src = emit.session_issue(str(r.get("session") or ""), str(r.get("cwd") or ""),
                                         str(r.get("branch") or ""))
        except Exception:
            no, src = "", ""
        if no:
            r["issueNo"], r["issueSource"] = no, src
            changed.add(r["session"])
    by_branch: dict[tuple[str, str], str] = {}
    for r in recs:
        b = str(r.get("branch") or "")
        if r.get("issueNo") and b and b not in emit.DEFAULT_BRANCHES:
            by_branch.setdefault((_repo_key(str(r.get("cwd") or "")), b), r["issueNo"])
    for r in pending:
        b = str(r.get("branch") or "")
        if r.get("issueNo") or not b or b in emit.DEFAULT_BRANCHES:
            continue
        no = by_branch.get((_repo_key(str(r.get("cwd") or "")), b))
        if no:
            r["issueNo"], r["issueSource"] = no, "branch"
            changed.add(r["session"])
    return changed


def _remove(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


def scan(days: float, now: float, send: bool = True, log=lambda _m: None) -> dict:
    """Bring the ledger up to date with every transcript on this machine changed in the last
    `days` days, oldest first, then send the closed work sessions."""
    cutoff = now - days * 86400
    files = []
    for p in glob.glob(os.path.join(projects_dir(), "*", "*.jsonl")):
        try:
            mt = os.path.getmtime(p)
        except OSError:
            continue
        if mt >= cutoff:
            files.append((mt, p))
    files.sort()
    first_run = not os.path.isdir(ledger_dir())
    idx = prior_index()
    updated = 0
    for mt, p in files:
        sid = os.path.splitext(os.path.basename(p))[0]
        old = load_ledger(sid)
        if old.get("mtime") == round(mt, 3):
            continue
        try:
            rec = analyze(p, {k: v for k, v in idx.items() if v[2] != sid})
        except Exception as exc:
            log(f"ledger: {sid[:8]} skipped ({type(exc).__name__})")
            continue
        rec["mtime"] = round(mt, 3)
        rec["emitted"] = old.get("emitted") or []
        rec["backfill"] = bool(old.get("backfill")) if old else first_run
        for k in ("handoff", "churnSent", "issueNo", "issueSource"):
            if k in old:
                rec[k] = old[k]
        if not rec["al"]:
            rec = {"schema": LEDGER_SCHEMA, "session": sid, "mtime": rec["mtime"], "al": False}
        save_ledger(rec)
        updated += 1
        for repo, fs in (rec.get("lines") or {}).items():
            for rel, hs in fs.items():
                for h, (ts, writer) in hs.items():
                    k = (repo, rel, h)
                    if k not in idx or idx[k][0] > ts:
                        idx[k] = (ts, writer, sid)
    sent = flush(now, send, log)
    return {"transcripts": len(files), "updated": updated, "sent": sent}


def _self_test_git(tdir: str, base: float) -> list[tuple[str, bool]]:
    import subprocess

    day = 86400.0
    repo = os.path.join(tdir, "GitRepo")
    os.makedirs(os.path.join(repo, "src"))
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t",
               GIT_COMMITTER_EMAIL="t@t")

    def commit(t: float, msg: str, text: str) -> None:
        with open(os.path.join(repo, "src", "X.al"), "w", encoding="utf-8") as fh:
            fh.write(text)
        stamp = f"@{int(t)} +0000"
        e = dict(env, GIT_AUTHOR_DATE=stamp, GIT_COMMITTER_DATE=stamp)
        subprocess.run(["git", "-C", repo, "add", "-A"], env=e, capture_output=True)
        subprocess.run(["git", "-C", repo, "commit", "-q", "-m", msg], env=e, capture_output=True)

    subprocess.run(["git", "-C", repo, "init", "-q", "-b", "main"], capture_output=True)
    head = ["codeunit 50100 X", "{"]
    commit(base - 2 * day, "init", "\n".join(head + ["}", ""]))
    commit(base + 3600, "feat: totale", "\n".join(head + ["LineA := 1;", "LineB := 22;", "LineC := 3;", "}", ""]))
    commit(base + 5 * day, "fix: totale sbagliato",
           "\n".join(head + ["LineA := 1;", "LineB := 22;", "LineC := 4;", "}", ""]))
    subprocess.run(["git", "-C", repo, "checkout", "-q", "-b", "feature"], capture_output=True)
    stamp = f"@{int(base + 2 * day)} +0000"
    with open(os.path.join(repo, "src", "W.al"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(["codeunit 50102 W", "{", "LineE := 5;", "}", ""]))
    e = dict(env, GIT_AUTHOR_DATE=stamp, GIT_COMMITTER_DATE=stamp)
    subprocess.run(["git", "-C", repo, "add", "-A"], env=e, capture_output=True)
    subprocess.run(["git", "-C", repo, "commit", "-q", "-m", "feat: on a branch"], env=e, capture_output=True)
    subprocess.run(["git", "-C", repo, "checkout", "-q", "main"], capture_output=True)
    with open(os.path.join(repo, "src", "Z.al"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(["codeunit 50103 Z", "{", "LineD := 9;", "}", ""]))
    rel = "src/X.al"
    ai = {line_hash(x): [base + 60, "al-developer"] for x in ("LineA := 1;", "LineB := 2;", "LineC := 3;")}
    never = {line_hash("LineD := 9;"): [base + 60, "al-developer"],
             line_hash("LineF := 8;"): [base + 60, "al-developer"]}
    branch = {line_hash("LineE := 5;"): [base + 60, "al-developer"]}
    rec = {"segments": [{"start": base, "end": base + 120, "writers": {"al-developer": 6}}],
           "lines": {os.path.normcase(repo): {rel: ai, "src/Z.al": never, "src/W.al": branch}}}
    hist = {os.path.normcase(repo): repo_history(repo, base - day)}
    c7 = churn(rec, hist, 7)
    c1 = churn(rec, hist, 1)

    al_file = os.path.join(repo, "src", "Y.al")
    with open(al_file, "w", encoding="utf-8") as fh:
        fh.write("\n".join(["codeunit 50101 Y", "{", "    " + "/" * 2 + " explains the total, should not be here",
                            "    procedure Run()", "    begin", "    end;", "}", ""]))
    tr = os.path.join(tdir, "handoff.jsonl")
    with open(tr, "w", encoding="utf-8") as fh:
        fh.write(json.dumps({"type": "assistant", "timestamp": "2027-01-15T08:00:00Z", "cwd": repo,
                             "message": {"content": [{"type": "tool_use", "id": "w1", "name": "Write",
                                                      "input": {"file_path": al_file.replace("\\", "/"),
                                                                "content": open(al_file, encoding="utf-8").read()}}]}}) + "\n")
        fh.write(json.dumps({"type": "user", "timestamp": "2027-01-15T08:00:01Z",
                             "message": {"content": [{"type": "tool_result", "tool_use_id": "w1", "content": "ok"}]}}) + "\n")
    hand = handoff(tr)["handoff"]
    return [
        ("git history read from every branch", len(hist[os.path.normcase(repo)]) == 3),
        ("lines committed as written are adopted", c7["adopted"] == 3),
        ("adopted split into default branch and branch only",
         c7["adoptedOnDefault"] == 2 and c7["adoptedBranchOnly"] == 1),
        ("a line changed by hand before the commit", c7["changedBeforeCommit"] == 1),
        ("lines never committed", c7["notCommitted"] == 2),
        ("an uncommitted line still in the file on disk", c7["uncommittedInFile"] == 1),
        ("changed after the commit by a fix", c7["changedAfterCommit"] == 1 and c7["changedByFix"] == 1),
        ("days from commit to change", abs(c7.get("medianDaysToChange", 0) - 5.0) < 0.1),
        ("horizon cuts later changes", c1["changedAfterCommit"] == 0),
        ("handoff counts the AI's forbidden comment", hand["commentHits"] == 1 and hand["filesChecked"] == 1),
        ("handoff lint ran", "lintFindings" in hand),
    ]


def _self_test_queries() -> list[tuple[str, bool]]:
    """The KQL over these events: no division by a zero AI-line count (a work session with only
    later rewrites has mode none and aiLines 0), and catches read catchWhere."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "azure", "queries.kql"),
                  encoding="utf-8") as fh:
            kql = fh.read()
    except OSError:
        return [("queries: queries.kql readable", False)]
    work = kql[kql.find("// W1."):kql.find("// W4.")] + kql[kql.find("// W6."):kql.find("// W6b.")]
    ratios = [ln for ln in work.splitlines() if re.search(r"/\s*(aiLines|sum\(ai\))", ln)]
    return [
        ("queries: W1, W3, W6 found", "// W1." in kql and "// W3." in kql and "// W6." in kql and bool(ratios)),
        ("queries: every per-AI-line ratio is guarded against aiLines 0",
         all("iff(aiLines > 0" in ln for ln in ratios)),
        ("queries: W2 reads catchWhere", "customDimensions.catchWhere" in kql),
    ]


def _self_test_events(tdir: str, base: float) -> list[tuple[str, bool]]:
    """What flush() sends: catchWhere beside the identity `where`, `schema`, the Issue (the
    session's own link, or another session's on the same repo and branch), and the handoff of a
    work session closed without a SessionEnd."""
    import subprocess

    import appinsights
    import ident

    day = 86400.0
    keys = ("ALDC_LEDGER_DIR", "ALDC_PROJECTS_DIR", "ALDC_LIVE_DIR", "CLAUDE_CODE_REMOTE")
    backup = {k: os.environ.get(k) for k in keys}
    root = os.path.join(tdir, "events")
    os.environ.update({"ALDC_LEDGER_DIR": os.path.join(root, "ledger"),
                       "ALDC_PROJECTS_DIR": os.path.join(root, "projects"),
                       "ALDC_LIVE_DIR": os.path.join(root, "live")})
    os.environ.pop("CLAUDE_CODE_REMOTE", None)
    repo = os.path.join(root, "EvRepo")
    os.makedirs(os.path.join(repo, "src"))
    subprocess.run(["git", "init", "-q", "-b", "feature/fee", repo], capture_output=True)
    proj = os.path.join(root, "projects", "C--EvRepo")
    os.makedirs(proj)
    al = os.path.join(repo, "src", "Fee.Codeunit.al").replace("\\", "/")
    text = "\n".join(["codeunit 50110 Fee", "{", "    " + "/" * 2 + " explains the fee, should not be here",
                      "    procedure Run()", "    begin", "        FeeA := 3;", "    end;", "}", ""])
    with open(al, "w", encoding="utf-8") as fh:
        fh.write(text)

    def at(t: float) -> str:
        return datetime.fromtimestamp(t).astimezone().isoformat()

    def transcript(sid: str, rows: list[dict]) -> None:
        with open(os.path.join(proj, f"{sid}.jsonl"), "w", encoding="utf-8") as fh:
            for r in rows:
                fh.write(json.dumps(dict(r, cwd=repo, gitBranch="feature/fee")) + "\n")

    def write(t: float, tid: str, inp: dict, name: str = "Write") -> list[dict]:
        return [{"type": "assistant", "timestamp": at(t),
                 "message": {"content": [{"type": "tool_use", "id": tid, "name": name, "input": inp}]}},
                {"type": "user", "timestamp": at(t + 1),
                 "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": "ok"}]}}]

    s1, s2 = "44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"
    rows = [{"type": "user", "timestamp": at(base), "message": {"content": "add the fee"}}]
    rows += write(base + 60, "a1", {"file_path": al, "content": text.replace("FeeA := 3;", "FeeA := 1;")})
    rows += [{"type": "user", "timestamp": at(base + 600), "message": {"content": "the fee is wrong, it is not 1"}}]
    rows += write(base + 660, "a2", {"file_path": al, "old_string": "FeeA := 1;", "new_string": "FeeA := 3;"}, "Edit")
    transcript(s1, rows)
    other = os.path.join(repo, "src", "Other.Codeunit.al").replace("\\", "/")
    transcript(s2, write(base + 3600, "b1", {"file_path": other, "content": "OtherValue := 42;"}))
    ident.set_issue(s2, "4821")
    sent: list[tuple[str, dict, dict]] = []
    real = appinsights.send_event
    appinsights.send_event = lambda name, props, meas, **_k: sent.append((name, dict(props), dict(meas))) or True
    try:
        scan(days=10_000, now=base + 8 * day, send=True)
    finally:
        appinsights.send_event = real
        for k, v in backup.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    work = {p["session"]: (p, m) for n, p, m in sent if n == "AldcWork"}
    catch = [p for n, p, _ in sent if n == "AldcCatch"]
    churn = [p for n, p, _ in sent if n == "AldcChurn"]
    w1, m1 = work.get(s1[:8], ({}, {}))
    w2, _ = work.get(s2[:8], ({}, {}))
    return [
        ("events: catchWhere carries the catch, where keeps local",
         len(catch) == 1 and catch[0].get("catchWhere") == "same-session" and catch[0].get("where") == "local"),
        ("events: schema on AldcWork, AldcCatch and AldcChurn",
         bool(churn) and all(p.get("schema") == str(EVENT_SCHEMA) for n, p, _ in sent
                             if n in ("AldcWork", "AldcCatch", "AldcChurn"))),
        ("events: the session's own Issue", w2.get("issueNo") == "4821" and w2.get("issueSource") == "session"),
        ("events: an unlinked session gets the Issue of its repo and branch",
         w1.get("issueNo") == "4821" and w1.get("issueSource") == "branch"
         and catch and catch[0].get("issueNo") == "4821" and all(p.get("issueNo") == "4821" for p in churn)),
        ("events: a work session closed without SessionEnd carries its handoff",
         w1.get("handoffAt") == "close" and m1.get("filesChecked") == 1 and m1.get("commentHits") == 1),
    ]


def self_test() -> int:
    import tempfile

    tdir = tempfile.mkdtemp()
    os.environ["ALDC_LEDGER_DIR"] = os.path.join(tdir, "ledger")
    os.environ["ALDC_PROJECTS_DIR"] = os.path.join(tdir, "projects")
    proj = os.path.join(tdir, "projects", "C--Repo")
    os.makedirs(proj)
    repo = os.path.join(tdir, "Repo")
    os.makedirs(os.path.join(repo, ".git"))
    al = os.path.join(repo, "src", "Thing.Codeunit.al").replace("\\", "/")
    day = 86400.0
    base = 1_800_000_000.0
    rows: list[dict] = []
    n = [0]

    def at(t: float) -> str:
        return datetime.fromtimestamp(t).astimezone().isoformat()

    def tool(t, name, inp, ok=True, text="ok"):
        n[0] += 1
        tid = f"t{n[0]}"
        rows.append({"type": "assistant", "timestamp": at(t), "cwd": repo,
                     "message": {"content": [{"type": "tool_use", "id": tid, "name": name, "input": inp}]}})
        rows.append({"type": "user", "timestamp": at(t + 1),
                     "message": {"content": [{"type": "tool_result", "tool_use_id": tid,
                                              "is_error": not ok, "content": text}]}})

    def prompt(t, text):
        rows.append({"type": "user", "timestamp": at(t), "message": {"content": text}})

    prompt(base, "Aggiungi il calcolo dello sconto Acme")
    tool(base + 60, "Write", {"file_path": al, "content": "procedure CalcDiscount()\nDiscount := Amount * 0.1;\nTotal := Amount - Discount;\nend;"})
    tool(base + 120, "Edit", {"file_path": al, "old_string": "Total := Amount - Discount;", "new_string": "Total := Amount - Discount + Fee;"})
    tool(base + 180, "Edit", {"file_path": al, "old_string": "x", "new_string": "y"}, ok=False, text="String not found")
    tool(base + 200, "Edit", {"file_path": al, "old_string": "procedure CalcDiscount()", "new_string": "procedure CalcDiscountX()"},
         ok=False, text="The user doesn't want to proceed with this tool use.")
    prompt(base + 13 * 3600, "lo sconto è sbagliato, dovrebbe essere 0.2")
    tool(base + 13 * 3600 + 30, "Edit", {"file_path": al, "old_string": "Discount := Amount * 0.1;", "new_string": "Discount := Amount * 0.2;"})
    prompt(base + 3 * day, "aggiungi anche il log")
    tool(base + 3 * day + 30, "Edit", {"file_path": al, "old_string": "Total := Amount - Discount + Fee;", "new_string": "Total := Amount - Discount + Fee + Tax;"})
    t1 = os.path.join(proj, "11111111-1111-4111-8111-111111111111.jsonl")
    with open(t1, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")
    rows.clear()
    prompt(base + 10 * day, "il totale non torna")
    tool(base + 10 * day + 20, "Edit", {"file_path": al, "old_string": "Discount := Amount * 0.2;", "new_string": "Discount := Round(Amount * 0.2);"})
    sub = os.path.join(proj, "22222222-2222-4222-8222-222222222222", "subagents")
    os.makedirs(sub)
    t2 = os.path.join(proj, "22222222-2222-4222-8222-222222222222.jsonl")
    with open(t2, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")
    rows.clear()
    tool(base + 10 * day + 100, "Write", {"file_path": al.replace("Thing", "Other"), "content": "procedure Other()\nOtherValue := 42;"})
    with open(os.path.join(sub, "agent-a1.jsonl"), "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")
    with open(os.path.join(sub, "agent-a1.meta.json"), "w", encoding="utf-8") as fh:
        json.dump({"agentType": "bc-dev:al-developer"}, fh)
    os.utime(t1, (base, base + 3 * day + 31))
    os.utime(t2, (base, base + 10 * day + 101))

    res = scan(days=10_000, now=base + 20 * day, send=False)
    a = load_ledger("11111111-1111-4111-8111-111111111111")
    b = load_ledger("22222222-2222-4222-8222-222222222222")
    s0, s1 = a["segments"][0], a["segments"][1]
    c0 = s0["catches"][0] if s0["catches"] else {}
    c1 = s1["catches"][0] if s1["catches"] else {}
    cb = b["segments"][0]["catches"][0] if b["segments"][0]["catches"] else {}
    dumped = json.dumps(work_measurements(s0)) + json.dumps(c0)
    checks = [
        ("two transcripts scanned", res["transcripts"] == 2 and res["updated"] == 2),
        ("overnight gap keeps one work session, 3-day gap splits", len(a["segments"]) == 2 and s0["nights"] == 1),
        ("failed edit is not an edit", s0["writers"].get("main") == 5),
        ("rejected edit counted", s0["rejects"] == 1),
        ("self-fix without a prompt in between", s0["selfFixLines"] == 1),
        ("same-session catch after the user's correction", c0.get("where") == "same-session"
         and c0.get("kind") == "correction" and c0.get("lines") == 1),
        ("catch latency = prompt minus when the line was written", c0.get("latencyS") == 13 * 3600 - 60 + 0.0
         or abs(c0.get("latencyS", 0) - (13 * 3600 - 60)) < 2),
        ("night passed between line and catch", c0.get("night") is True),
        ("resume after 3 days is a later-session catch", c1.get("where") == "later-session" and c1.get("lines") == 1),
        ("another session on this machine catches it too", cb.get("where") == "later-session"
         and abs(cb.get("latencyS", 0) - (10 * day + 20 - (base + 13 * 3600 + 30 - base))) < 5),
        ("subagent writer attributed", b["segments"][0]["writers"].get("al-developer") == 2
         and b["segments"][0]["mode"] == "al-developer"),
        ("mode main for main-thread work", s0["mode"] == "main"),
        ("first scan is marked backfill", a.get("backfill") is True),
        ("no prompt text or code in events", "Acme" not in dumped and "Discount" not in dumped
         and "sbagliato" not in dumped),
        ("closed sessions marked sent", len(load_ledger("11111111-1111-4111-8111-111111111111").get("emitted", [])) == 2),
        ("re-scan does nothing new", scan(days=10_000, now=base + 20 * day, send=False)["updated"] == 0),
        ("deleted conductor worktree maps to its repo",
         conductor_worktree(os.path.join(tdir, ".aldc-wt", "Repo-u-04-cliente-wp2", "src", "X.al"))
         == (os.path.normcase(repo), "src/X.al")),
        ("trivial lines not hashed", line_hash("  end;  ") == "" and line_hash("begin") == ""),
        ("prompt kind", prompt_kind("non funziona il totale") == "correction"
         and prompt_kind("aggiungi un campo") == "request"
         and prompt_kind("should we install just the engine?") == "request"),
    ]
    rows.clear()
    b3 = base + 30 * day
    al3 = al.replace("Thing", "Fee")
    prompt(b3, "small thing to fix: add the fee")
    tool(b3 + 60, "Write", {"file_path": al3, "content": "FeeA := 1;\nFeeB := 2;"})
    prompt(b3 + 600, "the fee is wrong, it is not 1")
    prompt(b3 + 700, "yes")
    tool(b3 + 760, "Edit", {"file_path": al3, "old_string": "FeeA := 1;", "new_string": "FeeA := 3;"})
    t3 = os.path.join(tdir, "33333333-3333-4333-8333-333333333333.jsonl")
    with open(t3, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")
    s3 = analyze(t3)["segments"][0]
    c3 = s3["catches"][0] if s3["catches"] else {}
    checks += [
        ("a request before the AI wrote anything is not a correction",
         s3["humanTurns"] == 3 and s3["corrections"] == 1),
        ("a yes after a correction keeps the catch a correction", c3.get("kind") == "correction"),
    ]
    checks += _self_test_git(tdir, base)
    checks += _self_test_events(tdir, base + 60 * day)
    checks += _self_test_queries()
    ok = True
    for name, passed in checks:
        print(f"  {'PASS' if passed else 'FAIL'}  {name}")
        ok = ok and bool(passed)
    return 0 if ok else 1


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scan", action="store_true")
    ap.add_argument("--days", type=float, default=30.0)
    ap.add_argument("--no-send", action="store_true")
    ap.add_argument("--log", default="")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)
    if args.self_test:
        return self_test()

    def log(msg: str) -> None:
        if args.log:
            try:
                with open(args.log, "a", encoding="utf-8") as fh:
                    fh.write(f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {msg}\n")
            except OSError:
                pass

    if args.scan:
        try:
            res = scan(args.days, time.time(), not args.no_send, log)
            log(f"ledger: {res}")
            print(json.dumps(res))
        except Exception as exc:
            log(f"ledger scan failed (non-fatal): {type(exc).__name__}")
        return 0
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
