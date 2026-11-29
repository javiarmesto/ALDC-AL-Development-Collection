"""Self-test for wait_guard.py: python test_wait_guard.py"""

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import wait_guard as wg

NOW = time.time()
UNTIL_LOOP = "until grep -q done log; do sleep 5; done"
TIMED_LOOP = "timeout 900 bash -c 'until grep -q done log; do sleep 5; done'"
PS_LOOP = "while ($true) { if (Test-Path x) { break }; Start-Sleep 5 }"
PS_DEADLINE = ("$end=(Get-Date).AddMinutes(5); while (-not (Test-Path x) -and (Get-Date) -lt $end)"
               " { Start-Sleep 5 }")
AUTO_MOVED = {"stdout": "", "stderr": "", "interrupted": False, "backgroundTaskId": "bg1",
              "timedOutAfterMs": 180000, "subagentCapApplied": True}


def shell(command, tool="Bash", agent="a1", prompt_id="", event="PreToolUse"):
    payload = {"hook_event_name": event, "tool_name": tool, "agent_id": agent,
               "tool_input": {"command": command}}
    if prompt_id:
        payload["prompt_id"] = prompt_id
    return payload


def other(tool, agent="a1", prompt_id=""):
    payload = {"hook_event_name": "PreToolUse", "tool_name": tool, "agent_id": agent,
               "tool_input": {}}
    if prompt_id:
        payload["prompt_id"] = prompt_id
    return payload


def reason_of(result):
    return result["hookSpecificOutput"]["permissionDecisionReason"]


class MovedToBackground(unittest.TestCase):
    def test_auto_moved_dict_and_json_string(self):
        self.assertTrue(wg.moved_to_background(AUTO_MOVED))
        self.assertTrue(wg.moved_to_background(json.dumps(AUTO_MOVED)))

    def test_not_moved(self):
        self.assertFalse(wg.moved_to_background({"stdout": "", "backgroundTaskId": "b2"}))
        self.assertFalse(wg.moved_to_background({"stdout": "exit=0", "stderr": ""}))
        self.assertFalse(wg.moved_to_background(dict(AUTO_MOVED, backgroundedByUser=True)))
        self.assertFalse(wg.moved_to_background(dict(AUTO_MOVED, timedOutAfterMs=True)))
        self.assertFalse(wg.moved_to_background({"stdout": "Command was moved to the background"}))
        self.assertFalse(wg.moved_to_background("Command was moved to the background"))
        self.assertFalse(wg.moved_to_background(None))


class Unbounded(unittest.TestCase):
    def test_bash_loops_and_follow(self):
        self.assertTrue(wg.is_unbounded("Bash", UNTIL_LOOP))
        self.assertFalse(wg.is_unbounded("Bash", TIMED_LOOP))
        self.assertTrue(wg.is_unbounded("Bash", "tail -f log"))
        self.assertFalse(wg.is_unbounded("Bash", "timeout 60 tail -f log"))
        self.assertFalse(wg.is_unbounded("Bash", "sleep 30; tail log"))
        script = "cat > run.sh <<'EOF'\nwhile true; do sleep 1; done\nEOF\n"
        self.assertFalse(wg.is_unbounded("Bash", script))

    def test_powershell_loops(self):
        self.assertTrue(wg.is_unbounded("PowerShell", PS_LOOP))
        self.assertFalse(wg.is_unbounded("PowerShell", PS_DEADLINE))
        self.assertFalse(wg.is_unbounded("PowerShell", "foreach ($i in 1..30) { Start-Sleep 5 }"))
        self.assertFalse(wg.is_unbounded("PowerShell", 'Write-Host "do it now"; Start-Sleep 5'))
        self.assertTrue(wg.is_unbounded("PowerShell", "do { Start-Sleep 5 } until (Test-Path x)"))

    def test_other_tools_never_unbounded(self):
        self.assertFalse(wg.is_unbounded("Read", UNTIL_LOOP))


class BoundedWait(unittest.TestCase):
    def test_bash(self):
        self.assertTrue(wg.is_bounded_wait("Bash", TIMED_LOOP))
        self.assertFalse(wg.is_bounded_wait("Bash", UNTIL_LOOP))
        self.assertTrue(wg.is_bounded_wait("Bash", "for i in $(seq 1 30); do sleep 10; done"))
        self.assertFalse(wg.is_bounded_wait("Bash", "sleep 30; tail log"))

    def test_powershell(self):
        self.assertTrue(wg.is_bounded_wait("PowerShell", PS_DEADLINE))
        self.assertFalse(wg.is_bounded_wait("PowerShell", "Start-Sleep 30; Get-Content log"))


class Programs(unittest.TestCase):
    def test_peek_and_unknown(self):
        self.assertTrue(wg.is_peek(wg.programs("tail -n 5 log | grep ok")))
        self.assertFalse(wg.is_peek(wg.programs("git status")))
        self.assertEqual(wg.programs("cat $(ls)"), [])
        self.assertFalse(wg.is_peek(wg.programs("cat $(ls)")))

    def test_path_var_and_exe(self):
        self.assertEqual(wg.programs("FOO=1 /usr/bin/Tail.exe x && (ls -l)"), ["tail", "ls"])

    def test_redirections_are_not_programs(self):
        self.assertEqual(wg.programs("tail -n 5 log 2>&1"), ["tail"])
        self.assertTrue(wg.is_peek(wg.programs("tail -n 5 log 2>&1")))
        self.assertEqual(wg.programs("cat log 2>/dev/null | grep ok"), ["cat", "grep"])
        self.assertEqual(wg.programs("git status > out.txt 2>&1"), ["git"])
        self.assertFalse(wg.is_peek(wg.programs("git status > out.txt 2>&1")))


class Handle(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.state = self.folder.name

    def tearDown(self):
        self.folder.cleanup()

    def armed_agent(self, prompt_id=""):
        wg.arm(self.state, "a1", NOW, prompt_id)
        self.assertTrue(os.path.exists(os.path.join(self.state, "a1.json")))

    def test_post_tool_use_arms_and_returns_quiet_context(self):
        payload = {"hook_event_name": "PostToolUse", "tool_name": "Bash", "agent_id": "a1",
                   "tool_input": {"command": "make"}, "tool_response": AUTO_MOVED}
        result = wg.handle(payload, self.state, NOW)
        self.assertEqual(result["hookSpecificOutput"]["additionalContext"], wg.QUIET_CONTEXT)
        self.assertTrue(wg.is_armed(self.state, "a1", NOW, ""))

    def test_post_tool_use_string_response_arms(self):
        payload = {"hook_event_name": "PostToolUse", "tool_name": "PowerShell", "agent_id": "a1",
                   "tool_input": {"command": "make"}, "tool_response": json.dumps(AUTO_MOVED)}
        result = wg.handle(payload, self.state, NOW)
        self.assertEqual(result["hookSpecificOutput"]["additionalContext"], wg.QUIET_CONTEXT)
        self.assertTrue(wg.is_armed(self.state, "a1", NOW, ""))

    def test_run_in_background_does_not_arm(self):
        payload = {"hook_event_name": "PostToolUse", "tool_name": "Bash", "agent_id": "a1",
                   "tool_input": {"command": "make", "run_in_background": True},
                   "tool_response": AUTO_MOVED}
        self.assertIsNone(wg.handle(payload, self.state, NOW))
        self.assertFalse(wg.is_armed(self.state, "a1", NOW, ""))

    def test_armed_monitor_denied(self):
        self.armed_agent()
        result = wg.handle(other("Monitor"), self.state, NOW)
        self.assertEqual(reason_of(result), wg.ARMED_REASON)

    def test_armed_sleep_tail_denied(self):
        self.armed_agent()
        result = wg.handle(shell("sleep 30; tail -n 5 log"), self.state, NOW)
        self.assertEqual(result["hookSpecificOutput"]["permissionDecision"], "deny")
        self.assertEqual(reason_of(result), wg.ARMED_REASON)

    def test_armed_timed_loop_allowed(self):
        self.armed_agent()
        self.assertIsNone(wg.handle(shell(TIMED_LOOP), self.state, NOW))

    def test_armed_unbounded_loop_denied_with_both_reasons(self):
        self.armed_agent()
        result = wg.handle(shell(UNTIL_LOOP), self.state, NOW)
        self.assertIn(wg.ARMED_REASON, reason_of(result))
        self.assertIn(wg.UNBOUNDED_REASON, reason_of(result))

    def test_armed_peek_allowed_and_still_armed(self):
        self.armed_agent()
        self.assertIsNone(wg.handle(shell("tail -n 5 log"), self.state, NOW))
        self.assertTrue(wg.is_armed(self.state, "a1", NOW, ""))

    def test_armed_real_shell_command_disarms(self):
        self.armed_agent()
        self.assertIsNone(wg.handle(shell("git status"), self.state, NOW))
        self.assertFalse(wg.is_armed(self.state, "a1", NOW, ""))

    def test_armed_edit_disarms(self):
        self.armed_agent()
        self.assertIsNone(wg.handle(other("Edit"), self.state, NOW))
        self.assertFalse(wg.is_armed(self.state, "a1", NOW, ""))

    def test_armed_read_keeps_armed(self):
        self.armed_agent()
        self.assertIsNone(wg.handle(other("Read"), self.state, NOW))
        self.assertTrue(wg.is_armed(self.state, "a1", NOW, ""))

    def test_armed_mcp_disarms(self):
        self.armed_agent()
        self.assertIsNone(wg.handle(other("mcp__plugin_bc-dev_al-mcp__al_build"), self.state, NOW))
        self.assertFalse(wg.is_armed(self.state, "a1", NOW, ""))

    def test_not_armed_monitor_silent(self):
        self.assertIsNone(wg.handle(other("Monitor"), self.state, NOW))

    def test_not_armed_unbounded_bash_denied_with_unbounded_reason_only(self):
        result = wg.handle(shell(UNTIL_LOOP), self.state, NOW)
        self.assertEqual(reason_of(result), wg.UNBOUNDED_REASON)

    def test_not_armed_unbounded_powershell_denied(self):
        result = wg.handle(shell(PS_LOOP, tool="PowerShell"), self.state, NOW)
        self.assertEqual(reason_of(result), wg.PS_UNBOUNDED_REASON)

    def test_expired_arm_removed(self):
        wg.arm(self.state, "a1", NOW - 31 * 60, "")
        self.assertIsNone(wg.handle(other("Monitor"), self.state, NOW))
        self.assertFalse(os.path.exists(os.path.join(self.state, "a1.json")))

    def test_new_prompt_clears_arm(self):
        wg.arm(self.state, "a1", NOW, "p1")
        self.assertIsNone(wg.handle(other("Monitor", prompt_id="p2"), self.state, NOW))
        self.assertFalse(os.path.exists(os.path.join(self.state, "a1.json")))

    def test_no_agent_key_is_silent(self):
        payload = {"hook_event_name": "PreToolUse", "tool_name": "Monitor", "tool_input": {}}
        self.assertIsNone(wg.handle(payload, self.state, NOW))


class Hook(unittest.TestCase):
    def run_hook(self, event, state_dir, env_extra=None):
        env = dict(os.environ, DSC_WAIT_GUARD_DIR=state_dir)
        env.update(env_extra or {})
        return subprocess.run(
            [sys.executable, os.path.join(HERE, "wait_guard.py"), "hook"],
            input=json.dumps(event).encode(), capture_output=True, env=env)

    def test_unbounded_loop_denied(self):
        with tempfile.TemporaryDirectory() as state:
            result = self.run_hook(shell(UNTIL_LOOP), state)
            self.assertEqual(result.returncode, 0, result.stderr)
            out = json.loads(result.stdout.decode())
            self.assertEqual(out["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_plain_command_silent(self):
        with tempfile.TemporaryDirectory() as state:
            result = self.run_hook(shell("git status"), state)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.decode().strip(), "")

    def test_invalid_stdin_exits_zero_silently(self):
        with tempfile.TemporaryDirectory() as state:
            env = dict(os.environ, DSC_WAIT_GUARD_DIR=state)
            result = subprocess.run(
                [sys.executable, os.path.join(HERE, "wait_guard.py"), "hook"],
                input=b"not json", capture_output=True, env=env)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.decode().strip(), "")


if __name__ == "__main__":
    unittest.main()
