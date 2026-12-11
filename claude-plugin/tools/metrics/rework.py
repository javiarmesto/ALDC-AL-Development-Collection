#!/usr/bin/env python3
"""PostToolUse on Edit|MultiEdit|Write of an AL file: was that a change to old code, and why?

When an edit removes or rewrites lines that `git blame` dates more than REWORK_MIN_DAYS days
back, the code is coming back weeks later. Once per file per session the hook:

- records it: `AldcRework stage=detected ageDays lines writer aiWritten aiLines issueNo`
  (emit.py, detached, started after the hook has printed its answer, so a hook killed by its
  timeout never leaves a detection whose reason was never asked for);
- tells the agent, as additional context, to record the reason with one command:
  bug (the old code was wrong), misunderstood (it did what was understood, the requirement meant
  something else), changed (the requirement changed since), extend (new work built on top, the
  old code was right), refactor, polish; asking the user one short question when the
  conversation does not say.

Git blame works across machines, so it does not matter who wrote the lines or where. Lines not
in HEAD yet (uncommitted work of this session) never count.

`aiWritten` says whether the reworked lines are AI code, from the work ledger of this PC
(ledger.py, the hashes of the AL lines the agents wrote): `true` when at least one of them is
in it (`aiLines` counts them), `false` when the ledger has AI lines of this repo from before the
oldest reworked line was committed and none of them match, `unknown` when the ledger does not
reach back that far for this repo (lines of another PC, or older than the ledger). `issueNo`
is the Issue of the current session (emit.session_issue: its link, its run's spec, its
branch's spec). Only hashes, ages and enums leave
the machine. Kill switch: ALDC_REWORK_DISABLE=1.

    python rework.py hook < payload.json
    python rework.py --self-test
"""
from __future__ import annotations

import glob
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ledger

REWORK_MIN_DAYS = 3.0
HERE = os.path.dirname(os.path.abspath(__file__))


def state_dir() -> str:
    return os.environ.get("ALDC_REWORK_DIR") or os.path.join(ledger.data_dir(), "rework")


def _git(cwd: str, *args: str, timeout: float = 5.0) -> str:
    try:
        r = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout if r.returncode == 0 else ""


def blame_times(root: str, rel: str) -> dict[str, float]:
    """line hash -> oldest commit time among the HEAD lines carrying it."""
    out = _git(root, "blame", "--porcelain", "HEAD", "--", rel)
    times: dict[str, float] = {}
    commit_time: dict[str, float] = {}
    cur = ""
    for ln in out.splitlines():
        if ln.startswith("\t"):
            h = ledger.line_hash(ln[1:])
            t = commit_time.get(cur)
            if h and t is not None and (h not in times or t < times[h]):
                times[h] = t
            continue
        parts = ln.split(" ")
        if len(parts[0]) == 40 and all(c in "0123456789abcdef" for c in parts[0]):
            cur = parts[0]
        elif ln.startswith("committer-time "):
            try:
                commit_time[cur] = float(ln.split(" ", 1)[1])
            except ValueError:
                pass
    return times


def removed_lines(tool: str, inp: dict, root: str, rel: str) -> list[str]:
    if tool == "Write":
        head = _git(root, "show", f"HEAD:{rel}")
        new = set(ledger.hashes(str(inp.get("content") or "")))
        return [h for h in ledger.hashes(head) if h not in new]
    pairs = [(inp.get("old_string"), inp.get("new_string"))] if tool == "Edit" else \
        [(e.get("old_string"), e.get("new_string")) for e in (inp.get("edits") or []) if isinstance(e, dict)]
    out: list[str] = []
    for old, new in pairs:
        n = set(ledger.hashes(str(new or "")))
        out += [h for h in ledger.hashes(str(old or "")) if h not in n]
    return out


def ai_written(path: str, removed: list[str], oldest: float) -> tuple[str, int]:
    """("true" | "false" | "unknown", how many of `removed` the ledger of this PC says the AI
    wrote). `oldest` is the commit time of the oldest reworked line."""
    repo, rel = ledger.repo_of(path, {})
    if not repo:
        return "unknown", 0
    ai: set[str] = set()
    covered = False
    for p in glob.glob(os.path.join(ledger.ledger_dir(), "*.json")):
        try:
            with open(p, encoding="utf-8") as fh:
                d = json.load(fh)
        except (OSError, ValueError):
            continue
        files = (d.get("lines") or {}).get(repo)
        if not files:
            continue
        ai.update((files.get(rel) or {}).keys())
        starts = [float(s.get("start") or 0) for s in d.get("segments") or []]
        if starts and min(starts) <= oldest:
            covered = True
    n = sum(1 for h in removed if h in ai)
    if n:
        return "true", n
    return ("false" if covered else "unknown"), 0


def writer_of(payload: dict) -> str:
    agent = str(payload.get("agent_type") or "")
    if not agent:
        return "main"
    tail = agent.split(":")[-1]
    return tail if tail in ("al-developer", "al-implement-subagent", "al-conductor") else "other"


def message(age_days: int, lines: int, rel_name: str, emit_cmd: str) -> str:
    return (f"You just changed {lines} line(s) of {rel_name} that were committed about {age_days} days ago. "
            "Record why, once, with this command (it is telemetry, not a question for the user unless you "
            f"cannot tell): `{emit_cmd} reason=<reason>` where reason is exactly one of these words: bug (the old code was wrong), "
            "misunderstood (it did what was understood, but the requirement meant something else), changed "
            "(the requirement changed since), extend (new work built on top, the old code was right), refactor, "
            "or polish (naming, messages, style). Decide from the conversation; if bug, misunderstood and "
            "changed are all possible and you can ask the user, ask one short question. A subagent picks the "
            "closest. Do not mention this note otherwise.")


def handle(payload: dict, now: float, spawn: bool = True) -> dict | None:
    out, args = plan(payload, now)
    if spawn and args:
        detach(args)
    return out


def detach(args: list[str]) -> None:
    try:
        flags = 0x00000008 | 0x00000200 if os.name == "nt" else 0
        subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, creationflags=flags, start_new_session=os.name != "nt")
    except OSError:
        pass


def plan(payload: dict, now: float) -> tuple[dict | None, list[str]]:
    """(the hook's answer, the emit.py command of the detection to start once it is printed)."""
    if os.environ.get("ALDC_REWORK_DISABLE") == "1":
        return None, []
    tool = str(payload.get("tool_name") or "")
    inp = payload.get("tool_input") or {}
    path = str(inp.get("file_path") or "")
    if tool not in ("Edit", "MultiEdit", "Write") or not path.lower().endswith(".al") or not os.path.isfile(path):
        return None, []
    sid = str(payload.get("session_id") or "")
    d = os.path.dirname(os.path.abspath(path))
    top = _git(d, "rev-parse", "--show-toplevel", "--show-prefix", timeout=4.0).splitlines()
    if not top or not top[0].strip():
        return None, []
    root = top[0].strip()
    prefix = top[1].strip() if len(top) > 1 else ""
    rel = prefix + os.path.basename(path)
    st_path = os.path.join(state_dir(), f"{sid or 'nosession'}.json")
    try:
        with open(st_path, encoding="utf-8") as fh:
            state = json.load(fh)
    except (OSError, ValueError):
        state = {}
    asked = set(state.get("asked") or [])
    if rel in asked:
        return None, []
    removed = removed_lines(tool, inp, root, rel)
    if not removed:
        return None, []
    times = blame_times(root, rel)
    old = [h for h in removed if h in times and now - times[h] > REWORK_MIN_DAYS * 86400]
    ages = sorted(now - times[h] for h in old)
    if not ages:
        return None, []
    age_days = int(round(ages[len(ages) // 2] / 86400))
    writer = writer_of(payload)
    ai, ai_n = ai_written(path, old, min(times[h] for h in old))
    facts = [f"ageDays={age_days}", f"lines={len(ages)}", f"writer={writer}", f"aiWritten={ai}",
             f"aiLines={ai_n}"]
    try:
        import emit

        branch = _git(root, "branch", "--show-current", timeout=3.0).strip()
        issue, _src = emit.session_issue(sid, root, branch)
    except Exception:
        issue = ""
    if issue:
        facts.append(f"issueNo={issue}")
    emit_py = os.path.join(HERE, "emit.py").replace("\\", "/")
    tail = ["--session", sid] if sid else []
    args = [sys.executable, emit_py, "AldcRework", "stage=detected"] + facts + tail
    asked.add(rel)
    try:
        os.makedirs(state_dir(), exist_ok=True)
        with open(st_path, "w", encoding="utf-8") as fh:
            json.dump({"asked": sorted(asked), "at": now}, fh)
    except OSError:
        pass
    py = (sys.executable or "python").replace("\\", "/")
    cmd = f'"{py}" "{emit_py}" AldcRework stage=reason ' + " ".join(facts + tail)
    return {"hookSpecificOutput": {"hookEventName": "PostToolUse",
                                   "additionalContext": message(age_days, len(ages), os.path.basename(rel), cmd)}}, args


def self_test() -> int:
    import tempfile

    tdir = tempfile.mkdtemp()
    os.environ["ALDC_REWORK_DIR"] = os.path.join(tdir, "state")
    os.environ["ALDC_LEDGER_DIR"] = os.path.join(tdir, "ledger")
    os.environ["ALDC_LIVE_DIR"] = os.path.join(tdir, "live")
    repo = os.path.join(tdir, "R")
    os.makedirs(os.path.join(repo, "src"))
    f = os.path.join(repo, "src", "X.al")
    g = os.path.join(repo, "src", "Y.al")
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
    now = time.time()

    def commit(t: float, text: str, path: str = f) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        e = dict(env, GIT_AUTHOR_DATE=f"@{int(t)} +0000", GIT_COMMITTER_DATE=f"@{int(t)} +0000")
        subprocess.run(["git", "-C", repo, "add", "-A"], env=e, capture_output=True)
        subprocess.run(["git", "-C", repo, "commit", "-q", "-m", "c"], env=e, capture_output=True)

    subprocess.run(["git", "-C", repo, "init", "-q", "-b", "main"], capture_output=True)
    commit(now - 20 * 86400, "codeunit 50100 X\n{\nOldLine := 1;\n}\n")
    commit(now - 20 * 86400, "codeunit 50101 Y\n{\nHumanLine := 1;\n}\n", g)
    commit(now - 3600, "codeunit 50100 X\n{\nOldLine := 1;\nFreshLine := 2;\n}\n")
    os.makedirs(os.environ["ALDC_LEDGER_DIR"])
    with open(os.path.join(os.environ["ALDC_LEDGER_DIR"], "s1.json"), "w", encoding="utf-8") as fh:
        json.dump({"session": "s1", "segments": [{"start": now - 25 * 86400}],
                   "lines": {os.path.normcase(repo): {"src/X.al": {ledger.line_hash("OldLine := 1;"):
                                                                   [now - 25 * 86400, "al-developer"]}}}}, fh)
    import ident

    sid = "sess-rework-0001"
    ident.set_issue(sid, "4821")
    fresh = {"session_id": sid, "tool_name": "Edit", "tool_input": {"file_path": f, "old_string": "FreshLine := 2;", "new_string": "FreshLine := 3;"}}
    old = {"session_id": sid, "tool_name": "Edit", "tool_input": {"file_path": f, "old_string": "OldLine := 1;", "new_string": "OldLine := 5;"},
           "agent_type": "bc-dev:al-developer"}
    human = {"session_id": sid, "tool_name": "Edit", "tool_input": {"file_path": g, "old_string": "HumanLine := 1;", "new_string": "HumanLine := 2;"}}
    r_fresh = handle(fresh, now, spawn=False)
    r_old, args = plan(old, now)
    r_again = handle(old, now, spawn=False)
    r_human = handle(human, now, spawn=False)
    ctx = ((r_old or {}).get("hookSpecificOutput") or {}).get("additionalContext", "")
    hctx = ((r_human or {}).get("hookSpecificOutput") or {}).get("additionalContext", "")
    unknown = ai_written(g, [ledger.line_hash("HumanLine := 1;")], now - 40 * 86400)
    checks = [
        ("an edit of a line committed an hour ago is not rework", r_fresh is None),
        ("an edit of a line committed 20 days ago asks why", "about 20 days ago" in ctx),
        ("the command carries the age and the writer", "ageDays=20" in ctx and "writer=al-developer" in ctx),
        ("asked once per file per session", r_again is None),
        ("non-AL files ignored", handle({"tool_name": "Edit", "tool_input": {"file_path": os.path.join(repo, "a.md")}}, now) is None),
        ("aiWritten: a line in the ledger is AI code", "aiWritten=true" in ctx and "aiLines=1" in ctx),
        ("aiWritten: a line the ledger covers but did not write is not", "aiWritten=false" in hctx and "aiLines=0" in hctx),
        ("aiWritten: older than the ledger is unknown", unknown == ("unknown", 0)),
        ("the session's Issue rides on both stages", "issueNo=4821" in ctx and "issueNo=4821" in args),
        ("detection carries the same facts as the reason", "stage=detected" in args and "aiWritten=true" in args
         and "ageDays=20" in args),
        ("the reason must be one word of the list", "exactly one of these words" in ctx),
    ]
    ok = True
    for name, passed in checks:
        print(f"  {'PASS' if passed else 'FAIL'}  {name}")
        ok = ok and bool(passed)
    return 0 if ok else 1


def main(argv: list[str]) -> int:
    if argv[:1] == ["--self-test"]:
        return self_test()
    if argv[:1] != ["hook"]:
        return 0
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        out, args = plan(payload, time.time()) if isinstance(payload, dict) else (None, [])
        if out:
            print(json.dumps(out))
            sys.stdout.flush()
        if args:
            detach(args)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
