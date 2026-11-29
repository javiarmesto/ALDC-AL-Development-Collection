#!/usr/bin/env python3
"""DSC wait guard: agents wait for long commands in silence, and every wait has a time limit.

A subagent that waits costs a full turn per check. The guard turns two habits into rules:

- A command the harness moved to the background wakes its agent when it finishes, so the agent
  must end its turn instead of polling (the agent's wait is armed for 30 minutes).
- A shell loop that waits for a condition needs a time limit, or it can hang forever.

An armed agent is disarmed only by real work: a file edit, a subagent call, or a shell command
that is neither a wait call nor a peek (a peek only runs read-only programs such as tail or cat,
the way an agent reads the result after it is woken). Every other passive tool leaves it armed.

Usage:
    wait_guard.py hook        PreToolUse and PostToolUse hook: reads the tool call JSON on stdin
                              and prints a decision (deny, or quiet context) when one applies.

Kill switch: DSC_WAIT_GUARD_DISABLE=1 (checked by the bash wrappers). State folder:
DSC_WAIT_GUARD_DIR, default ~/.claude/aldc-plugin-data/wait-guard.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import time

ARM_WINDOW_SECONDS = 30 * 60
SHELL_TOOLS = ("Bash", "PowerShell")
MONITOR_TOOL = "Monitor"
PASSIVE_TOOLS = frozenset({
    "Read", "Grep", "Glob", "LS", "ToolSearch", "TaskOutput", "BashOutput", "TaskGet",
    "TaskList", "TodoWrite", "Skill", "ScheduleWakeup", "ListAgents", "ReadNotifications",
})
PEEK_PROGRAMS = frozenset({
    "tail", "cat", "head", "grep", "wc", "ls", "ps", "pgrep", "jobs", "echo", "stat", "date",
    "get-content", "select-string", "get-item", "get-childitem", "get-process", "test-path",
    "write-output", "gc", "dir", "type", "findstr",
})
QUIET_CONTEXT = (
    "This command is still running in the background. Do not poll it: no Monitor, no sleep, "
    "no re-reading its output file. The tool result above says how its result reaches you. "
    "If it says you will be notified when it completes, end your turn now: no tool call, at "
    "most one short line of text, and do not write your final report yet. If it says the "
    "command is terminated when you give your final response, or that you must wait before "
    "you reply, wait once with one foreground command that has a time limit: "
    "timeout 540 bash -c 'until <done check>; do sleep 10; done' (tool timeout 600000)."
)
ARMED_REASON = (
    "A command of yours is running in the background, so this check is a wasted turn. If its "
    "tool result said you will be notified when it completes, end your turn now with no tool "
    "call. Only if it said the command is terminated at your final response, or that you must "
    "wait before you reply, wait once with a time limit: "
    "timeout 540 bash -c 'until <done check>; do sleep 10; done' (tool timeout 600000)."
)
UNBOUNDED_REASON = (
    "This wait has no time limit and would hang forever if the condition never comes. Give it "
    "one: timeout 900 bash -c '<your loop>'. A timeout then tells you it is stuck."
)
PS_UNBOUNDED_REASON = (
    "This wait has no time limit and would hang forever if the condition never comes. Give it "
    "a deadline: $end = (Get-Date).AddMinutes(15); while (-not (<done check>) -and "
    "(Get-Date) -lt $end) { Start-Sleep -Seconds 10 }. A wait that ends at its deadline tells "
    "you it is stuck."
)

_HEREDOC_RE = re.compile(r"(?<!<)<<(-?)\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\2")
_HERE_OPEN_RE = re.compile(r"@(['\"])\s*$")
_SLEEP_RE = re.compile(
    r"(?<![\w-])(?:sleep|Start-Sleep)(?![\w-])", re.IGNORECASE
)
_WAIT_RE = re.compile(r"(?:^|[;&|(\n`{])\s*wait(?=[\s;&|)`]|$)")
_LOOP_RE = re.compile(r"(?<![\w-])(?:until|while)(?![\w-])")
_TAIL_F_RE = re.compile(r"(?<![\w-])tail\b[^;&|\n]*?(?:\s-[A-Za-z]*f[A-Za-z]*\b|--follow\b)")
_TIMEOUT_RE = re.compile(r"(?<![\w-])timeout\s+[\d.]+[smhd]?(?![\w-])")
_FOR_RE = re.compile(r"(?<![\w-])for(?![\w-])")
_PS_LOOP_RE = re.compile(r"(?<![\w-])(?:while\s*\(|do\s*\{)", re.IGNORECASE)
_PS_FOR_RE = re.compile(r"(?<![\w-])(?:for|foreach)(?![\w-])", re.IGNORECASE)
_PS_BOUND_RE = re.compile(
    r"Get-Date|Stopwatch|AddSeconds|AddMinutes|AddHours|\d+\s*\.\.\s*\d+|-Timeout\b|\+\+|\+=",
    re.IGNORECASE,
)


def strip_heredocs(text: str) -> str:
    """``text`` without the bodies of its here-documents and here-strings."""
    kept: list[str] = []
    terminator: str | None = None
    strip_tabs = False
    closer = ""
    for line in text.split("\n"):
        if terminator is not None:
            probe = line.lstrip("\t") if strip_tabs else line
            if probe.strip() == terminator:
                terminator = None
            continue
        if closer:
            if line.strip().startswith(closer):
                closer = ""
            continue
        kept.append(line)
        match = _HEREDOC_RE.search(line)
        if match:
            terminator = match.group(3)
            strip_tabs = match.group(1) == "-"
            continue
        opener = _HERE_OPEN_RE.search(line)
        if opener:
            closer = opener.group(1) + "@"
    return "\n".join(kept)


def maybe_wait(command: str) -> bool:
    """Cheap pre-check: does the (heredoc-free) command contain any wait word at all."""
    body = strip_heredocs(command)
    return bool(
        _SLEEP_RE.search(body)
        or _WAIT_RE.search(body)
        or _LOOP_RE.search(body)
        or _TAIL_F_RE.search(body)
    )


def is_unbounded(tool: str, command: str) -> bool:
    """A wait loop, or tail -f, that no timeout bounds."""
    body = strip_heredocs(command)
    if tool == "Bash":
        loop = _LOOP_RE.search(body)
        if loop and _SLEEP_RE.search(body, loop.start()):
            start = loop.start()
        else:
            follow = _TAIL_F_RE.search(body)
            if follow is None:
                return False
            start = follow.start()
        return _TIMEOUT_RE.search(body, 0, start) is None
    if tool == "PowerShell":
        loop = _PS_LOOP_RE.search(body)
        return bool(
            loop
            and _SLEEP_RE.search(body, loop.start())
            and not _PS_FOR_RE.search(body)
            and not _PS_BOUND_RE.search(body)
        )
    return False


def is_bounded_wait(tool: str, command: str) -> bool:
    """A wait that carries its own time limit."""
    body = strip_heredocs(command)
    if tool == "Bash":
        found = _FOR_RE.search(body)
        if found and _SLEEP_RE.search(body, found.start()):
            return True
        loop = _LOOP_RE.search(body)
        if loop and _SLEEP_RE.search(body, loop.start()):
            return _TIMEOUT_RE.search(body, 0, loop.start()) is not None
        return False
    if tool == "PowerShell":
        starts = [m.start() for m in (_PS_LOOP_RE.search(body), _PS_FOR_RE.search(body)) if m]
        if not starts:
            return False
        if not _SLEEP_RE.search(body, min(starts)):
            return False
        return bool(_PS_FOR_RE.search(body) or _PS_BOUND_RE.search(body))
    return False


def programs(command: str) -> list[str]:
    """Best-effort names of the programs a shell command runs; [] when unknown."""
    body = strip_heredocs(command)
    if "$(" in body or "`" in body:
        return []
    body = re.sub(r"\d*>&\d*|&>>?|\d*>>?\s*\S+|<\s*\S+", " ", body)
    names: list[str] = []
    for piece in re.split(r"\n|;|&|\|", body):
        piece = piece.strip()
        if piece[:1] in ("(", "{"):
            piece = piece[1:].strip()
        words = piece.split()
        while words and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]):
            words.pop(0)
        if not words:
            continue
        name = words[0].strip("'\"")
        name = re.split(r"[/\\]", name)[-1]
        if name.lower().endswith(".exe"):
            name = name[:-4]
        name = name.lower()
        if name:
            names.append(name)
    return names


def is_peek(names: list[str] | None) -> bool:
    """Every program a shell command runs is a read-only peek program."""
    if not names:
        return False
    return all(name in PEEK_PROGRAMS for name in names)


def moved_to_background(tool_response: object) -> bool:
    """The PostToolUse response says the harness moved the command to the background."""
    data = tool_response
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except ValueError:
            return False
    if not isinstance(data, dict):
        return False
    timed_out = data.get("timedOutAfterMs")
    return (
        bool(data.get("backgroundTaskId"))
        and data.get("backgroundedByUser") is not True
        and isinstance(timed_out, (int, float))
        and not isinstance(timed_out, bool)
    )


def agent_key(payload: dict) -> str | None:
    """The state key of the calling agent, or None when the payload names none."""
    raw = payload.get("agent_id") or payload.get("session_id")
    if not raw:
        return None
    return re.sub(r"[^A-Za-z0-9_-]", "_", str(raw))


def _state_path(state_dir: str, key: str) -> str:
    return os.path.join(state_dir, key + ".json")


def arm(state_dir: str, key: str, now: float, prompt_id: str) -> None:
    """Arm the agent *key* at *now* for the current user prompt."""
    try:
        os.makedirs(state_dir, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=state_dir, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump({"armed_at": now, "prompt_id": prompt_id or ""}, handle)
            os.replace(tmp, _state_path(state_dir, key))
        except BaseException:
            try:
                os.remove(tmp)
            except OSError:
                pass
            raise
    except (OSError, ValueError):
        pass


def disarm(state_dir: str, key: str) -> None:
    """Remove the armed state of the agent *key*."""
    try:
        os.remove(_state_path(state_dir, key))
    except OSError:
        pass


def is_armed(state_dir: str, key: str, now: float, prompt_id: str) -> bool:
    """Whether the agent *key* is armed. An expired or unreadable state is removed."""
    path = _state_path(state_dir, key)
    try:
        with open(path, encoding="utf-8") as handle:
            entry = json.load(handle)
        armed_at = entry["armed_at"]
        stored = entry.get("prompt_id") or ""
        if isinstance(armed_at, bool) or not isinstance(armed_at, (int, float)):
            raise ValueError("armed_at is not a number")
        armed = now - armed_at < ARM_WINDOW_SECONDS
        if stored and prompt_id and stored != prompt_id:
            armed = False
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        armed = False
    if not armed and os.path.exists(path):
        disarm(state_dir, key)
    return armed


def sweep(state_dir: str, now: float) -> None:
    """Delete the state files older than the arm window."""
    try:
        names = os.listdir(state_dir)
    except OSError:
        return
    for name in names:
        if not name.endswith(".json"):
            continue
        path = os.path.join(state_dir, name)
        try:
            if now - os.path.getmtime(path) > ARM_WINDOW_SECONDS:
                os.remove(path)
        except OSError:
            pass


def deny(reasons: list[str]) -> dict:
    return {"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": " ".join(reasons),
    }}


def handle(payload: dict, state_dir: str, now: float) -> dict | None:
    """The JSON object the hook prints for one tool event, or None for silence."""
    key = agent_key(payload)
    if not key:
        return None
    event = payload.get("hook_event_name")
    tool = payload.get("tool_name")
    tool_input = payload.get("tool_input") or {}
    if not isinstance(tool_input, dict):
        tool_input = {}
    prompt_id = payload.get("prompt_id") or ""
    sweep(state_dir, now)

    if event == "PostToolUse":
        if (
            tool in SHELL_TOOLS
            and tool_input.get("run_in_background") is not True
            and moved_to_background(payload.get("tool_response"))
        ):
            arm(state_dir, key, now, prompt_id)
            return {"hookSpecificOutput": {
                "hookEventName": "PostToolUse",
                "additionalContext": QUIET_CONTEXT,
            }}
        return None

    if event != "PreToolUse":
        return None

    armed = is_armed(state_dir, key, now, prompt_id)
    if tool == MONITOR_TOOL:
        return deny([ARMED_REASON]) if armed else None
    if tool in SHELL_TOOLS:
        command = tool_input.get("command")
        if not isinstance(command, str):
            return None
        if not maybe_wait(command):
            if armed and not is_peek(programs(command)):
                disarm(state_dir, key)
            return None
        reasons: list[str] = []
        if armed and not is_bounded_wait(tool, command):
            reasons.append(ARMED_REASON)
        if is_unbounded(tool, command):
            reasons.append(UNBOUNDED_REASON if tool == "Bash" else PS_UNBOUNDED_REASON)
        return deny(reasons) if reasons else None
    if tool in PASSIVE_TOOLS:
        return None
    if armed:
        disarm(state_dir, key)
    return None


def main() -> int:
    if sys.argv[1:] != ["hook"]:
        sys.stderr.write("usage: python wait_guard.py hook\n")
        return 2
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        payload = json.loads(sys.stdin.buffer.read().decode("utf-8", errors="replace"))
    except ValueError:
        return 0
    if not isinstance(payload, dict):
        return 0
    state_dir = os.environ.get("DSC_WAIT_GUARD_DIR") or os.path.expanduser(
        os.path.join("~", ".claude", "aldc-plugin-data", "wait-guard"))
    try:
        result = handle(payload, state_dir, time.time())
    except Exception:
        return 0
    if result is not None:
        print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
