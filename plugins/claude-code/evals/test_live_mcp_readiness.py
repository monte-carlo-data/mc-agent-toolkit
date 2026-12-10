"""Offline tests for waiting on MCP servers before the agent starts.

Run: uv run python -m unittest test_live_mcp_readiness
"""
import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import run_live_evals
from constants import EVALS_DIR
from models import CaseResult, EvalCase
from run_live_evals import (
    AgentRunner,
    EvalRunner,
    McpNotConnectedError,
    mcp_servers_ready,
    wait_for_mcp_servers,
)

SERVER = "monte-carlo"


def status(**servers: str) -> dict:
    return {"mcpServers": [{"name": n, "status": s} for n, s in servers.items()]}


def mc(state: str) -> dict:
    return status(**{SERVER: state})


class McpServersReady(unittest.TestCase):
    def test_connected_is_ready(self):
        self.assertTrue(mcp_servers_ready(mc("connected"), [SERVER]))

    def test_pending_is_not_ready(self):
        self.assertFalse(mcp_servers_ready(mc("pending"), [SERVER]))

    def test_missing_server_is_not_ready_yet(self):
        self.assertFalse(mcp_servers_ready(status(), [SERVER]))

    def test_unexpected_servers_are_ignored(self):
        st = status(**{SERVER: "connected", "other": "pending"})
        self.assertTrue(mcp_servers_ready(st, [SERVER]))

    def test_every_expected_server_must_connect(self):
        st = status(**{SERVER: "connected", "other": "pending"})
        self.assertFalse(mcp_servers_ready(st, [SERVER, "other"]))

    def test_failed_raises_with_error(self):
        st = {"mcpServers": [{"name": SERVER, "status": "failed", "error": "HTTP 401"}]}
        with self.assertRaisesRegex(McpNotConnectedError, "failed: HTTP 401"):
            mcp_servers_ready(st, [SERVER])

    def test_needs_auth_raises(self):
        with self.assertRaisesRegex(McpNotConnectedError, "needs-auth"):
            mcp_servers_ready(mc("needs-auth"), [SERVER])

    def test_disabled_raises(self):
        with self.assertRaisesRegex(McpNotConnectedError, "disabled"):
            mcp_servers_ready(mc("disabled"), [SERVER])


def poller(*states: dict):
    """A fake get_status that returns `states` in order, then repeats the last one."""
    calls = []

    async def get_status():
        calls.append(1)
        return states[min(len(calls), len(states)) - 1]

    return get_status, calls


class WaitForMcpServers(unittest.TestCase):
    def test_waits_until_connected(self):
        get_status, calls = poller(mc("pending"), status(), mc("connected"))
        asyncio.run(wait_for_mcp_servers(get_status, [SERVER], timeout=5, interval=0))
        self.assertEqual(len(calls), 3)

    def test_times_out_while_pending(self):
        get_status, _ = poller(mc("pending"))
        with self.assertRaisesRegex(McpNotConnectedError, "monte-carlo=pending"):
            asyncio.run(wait_for_mcp_servers(get_status, [SERVER], timeout=0, interval=0))

    def test_times_out_while_missing(self):
        get_status, _ = poller(status())
        with self.assertRaisesRegex(McpNotConnectedError, "monte-carlo=missing"):
            asyncio.run(wait_for_mcp_servers(get_status, [SERVER], timeout=0, interval=0))

    def test_fails_fast_on_failed(self):
        get_status, calls = poller(mc("pending"), mc("failed"))
        with self.assertRaisesRegex(McpNotConnectedError, "failed"):
            asyncio.run(wait_for_mcp_servers(get_status, [SERVER], timeout=5, interval=0))
        self.assertEqual(len(calls), 2)

    def test_status_request_that_hangs_raises(self):
        async def hangs():
            await asyncio.sleep(5)

        with mock.patch.object(run_live_evals, "MCP_STATUS_CALL_MIN_SECONDS", 0.01):
            with self.assertRaisesRegex(McpNotConnectedError, "did not answer"):
                asyncio.run(wait_for_mcp_servers(hangs, [SERVER], timeout=0, interval=0))

    def test_status_request_error_raises(self):
        async def broken():
            raise Exception("Control request timeout: mcp_status")

        with self.assertRaisesRegex(McpNotConnectedError, "status request failed"):
            asyncio.run(wait_for_mcp_servers(broken, [SERVER], timeout=5, interval=0))

    def test_no_servers_skips_polling(self):
        get_status, calls = poller(mc("pending"))
        asyncio.run(wait_for_mcp_servers(get_status, [], timeout=0, interval=0))
        self.assertEqual(calls, [])


class FakeClient:
    """Stands in for ClaudeSDKClient; records the order of calls."""

    def __init__(self, states: list[dict], events: list[str]) -> None:
        self._get_status, _ = poller(*states)
        self.events = events

    def __call__(self, options):  # used as the class: ClaudeSDKClient(options=...)
        return self

    async def __aenter__(self):
        self.events.append("connect")
        return self

    async def __aexit__(self, *exc):
        self.events.append("disconnect")
        return False

    async def get_mcp_status(self):
        self.events.append("status")
        return await self._get_status()

    async def query(self, prompt):
        self.events.append("query")

    async def receive_response(self):
        return
        yield


class CollectTrace(unittest.TestCase):
    def run_trace(self, *states: dict) -> list[str]:
        events: list[str] = []
        agent = AgentRunner("model", 1, "", {SERVER: {"type": "http"}})
        with mock.patch.object(run_live_evals, "ClaudeSDKClient", FakeClient(list(states), events)), \
                mock.patch.object(run_live_evals, "MCP_STATUS_POLL_SECONDS", 0):
            try:
                asyncio.run(agent._collect_trace("hi", run_live_evals.ClaudeAgentOptions()))
            finally:
                self.events = events
        return events

    def test_prompt_is_sent_only_after_connected(self):
        events = self.run_trace(mc("pending"), mc("connected"))
        self.assertEqual(events, ["connect", "status", "status", "query", "disconnect"])

    def test_failed_server_sends_no_prompt_and_disconnects(self):
        with self.assertRaises(McpNotConnectedError):
            self.run_trace(mc("pending"), mc("failed"))
        self.assertNotIn("query", self.events)
        self.assertEqual(self.events[-1], "disconnect")


def ok_result(case_id: str) -> CaseResult:
    return CaseResult(id=case_id, passed=True, deterministic_passed=True, deterministic_failures=[],
                      judge_score=1.0, judge_reason="", tools_called=[], num_turns=1, cost_usd=0.0)


class RunnerAbort(unittest.TestCase):
    """McpNotConnectedError aborts the run instead of being scored, and keeps finished results."""

    def make_runner(self, behaviour: dict[str, str]) -> EvalRunner:
        runner = EvalRunner.__new__(EvalRunner)
        runner._skill, runner._env, runner._threshold = "skill", "dev", 0.8
        runner._output_dir = Path(self.tmp.name)
        runner._print_result = lambda *a, **k: None

        async def run_and_score(case: EvalCase) -> CaseResult:
            if behaviour[case.id] == "slow":
                await asyncio.sleep(0.2)
            if behaviour[case.id] == "mcp":
                raise McpNotConnectedError("MCP server 'monte-carlo' is failed")
            return ok_result(case.id)

        runner._run_and_score = run_and_score
        return runner

    def setUp(self):
        (EVALS_DIR / "eval_results").mkdir(exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir=EVALS_DIR / "eval_results", prefix="test-")
        self.addCleanup(self.tmp.cleanup)

    @staticmethod
    def cases(*ids: str) -> list[EvalCase]:
        return [EvalCase.from_dict({"id": i, "turns": [{"prompt": "p"}]}) for i in ids]

    def test_sequential_aborts_and_keeps_earlier_results(self):
        runner = self.make_runner({"a": "ok", "b": "mcp", "c": "ok"})
        with self.assertRaises(McpNotConnectedError) as ctx:
            asyncio.run(runner._run_sequential(self.cases("a", "b", "c"), verbose=False))
        self.assertEqual([r.id for r in ctx.exception.results], ["a"])
        self.assertEqual(sorted(p.name for p in Path(self.tmp.name).iterdir()), ["a.json"])

    def test_parallel_records_running_cases_then_aborts(self):
        runner = self.make_runner({"a": "slow", "b": "mcp"})
        with self.assertRaises(McpNotConnectedError) as ctx:
            asyncio.run(runner._run_parallel(self.cases("a", "b"), workers=2, verbose=False))
        self.assertEqual([r.id for r in ctx.exception.results], ["a"])
        self.assertTrue((Path(self.tmp.name) / "a.json").exists())

    def test_other_errors_are_still_scored_as_case_failures(self):
        runner = self.make_runner({"a": "ok"})

        async def boom(case):
            raise RuntimeError("agent crashed")

        runner._run_and_score = boom
        results = asyncio.run(runner._run_sequential(self.cases("a"), verbose=False))
        self.assertFalse(results[0].passed)
        self.assertIn("agent crashed", results[0].deterministic_failures[0])


if __name__ == "__main__":
    unittest.main()
