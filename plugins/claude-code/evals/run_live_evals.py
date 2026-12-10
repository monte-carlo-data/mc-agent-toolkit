#!/usr/bin/env python3
# ruff: noqa
"""
Live eval runner for mc-agent-toolkit skills.

Runs skill prompts through the real Claude Code harness via claude-agent-sdk,
then scores results with deterministic checks and an LLM judge.

Usage:
    uv run python run_live_evals.py --skill monitoring-advisor
    uv run python run_live_evals.py --skill monitoring-advisor --env prod
    uv run python run_live_evals.py --skill monitoring-advisor --case live-01-warehouse-discovery --verbose

Exit codes:
    0 — pass rate meets threshold
    1 — pass rate below threshold
    2 — invalid arguments (argparse)
    3 — an MCP server did not connect (bad key, network); the run was aborted
"""

import argparse
import asyncio
import json
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import yaml

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    ResultMessage,
    SystemMessage,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
)

from claude_judge import ask
from constants import EVALS_DIR, get_mcp_server_config, load_combined_skill_content
from models import CaseResult, ConversationTrace, EvalCase, Turn, TurnCriteria


# ---------------------------------------------------------------------------
# Helpers — eval file resolution and peer skill loading
# ---------------------------------------------------------------------------

def _resolve_eval_file(skill: str, env: str) -> Path:
    """Locate the YAML file for this skill and env. Mirrors EvalRunner's logic."""
    env_specific = EVALS_DIR / skill / f"live-evals-{env}.yaml"
    generic = EVALS_DIR / skill / "live-evals.yaml"
    if env_specific.exists():
        return env_specific
    if generic.exists():
        return generic
    print(f"Error: no live-evals YAML found for skill '{skill}' (env={env})")
    sys.exit(1)


def _read_peer_skills(eval_file: Path) -> list[str]:
    """Read top-level peer_skills list from the YAML, or [] if absent."""
    data = yaml.safe_load(eval_file.read_text()) or {}
    peers = data.get("peer_skills") or []
    if not isinstance(peers, list) or not all(isinstance(p, str) for p in peers):
        print(f"Error: peer_skills in {eval_file} must be a list of strings")
        sys.exit(1)
    return peers


def parse_judge_score(raw: str) -> tuple[float, str]:
    """Parse the judge's {"score", "reason"} JSON, tolerating a code fence around it."""
    start, end = raw.find("{"), raw.rfind("}")
    try:
        result = json.loads(raw[start:end + 1]) if start != -1 else {}
        return float(result["score"]), result.get("reason", "")
    except (json.JSONDecodeError, KeyError, ValueError, TypeError):
        return 0.0, f"Judge returned invalid JSON: {raw}"


def _matches(tool: str, called: str) -> bool:
    """Match a YAML tool name against a called tool's short name.

    - `mcp__<server>__get_asset` has short name `get_asset`.
    - A name ending in `_` is a prefix: `create_` matches every create tool.
    - Any other name must match exactly, so `get_asset` does not match `get_asset_lineage`.
    """
    short = called.rsplit("__", 1)[-1]
    return short.startswith(tool) if tool.endswith("_") else short == tool


def _first_index(tool: str, tools_called: list[str]) -> int | None:
    return next((i for i, called in enumerate(tools_called) if _matches(tool, called)), None)


def check_deterministic(criteria: TurnCriteria, trace: ConversationTrace) -> tuple[bool, list[str]]:
    """Run deterministic checks against a trace. Returns (passed, failures).

    Tool names match the called tool's short name exactly; a name ending in `_` is a prefix.
    """
    failures: list[str] = []

    for tool in criteria.must_call:
        if _first_index(tool, trace.tools_called) is None:
            failures.append(f"must_call: {tool} not found in trace")

    for tool in criteria.must_not_call:
        if _first_index(tool, trace.tools_called) is not None:
            failures.append(f"must_not_call: {tool} was called")

    for substring in criteria.output_must_not_contain:
        if substring.lower() in trace.final_text.lower():
            failures.append(f"output_must_not_contain: found '{substring}'")

    for substring in criteria.tool_input_must_not_contain:
        for detail in trace.tool_details:
            if substring.lower() in json.dumps(detail["input"], default=str).lower():
                failures.append(f"tool_input_must_not_contain: '{substring}' in {detail['name']} input")

    for earlier, later_tools in criteria.must_call_before.items():
        earlier_at = _first_index(earlier, trace.tools_called)
        for later in later_tools:
            later_at = _first_index(later, trace.tools_called)
            if later_at is not None and (earlier_at is None or earlier_at > later_at):
                failures.append(f"must_call_before: {later} was called before {earlier}")

    return len(failures) == 0, failures


# ---------------------------------------------------------------------------
# MCP readiness — the agent must not start before its MCP servers connect
# ---------------------------------------------------------------------------

MCP_CONNECT_TIMEOUT_SECONDS = 60.0
MCP_STATUS_POLL_SECONDS = 0.5
# Lower bound for one status request, so the last poll before the deadline still gets an answer.
MCP_STATUS_CALL_MIN_SECONDS = 5.0
MCP_FATAL_STATUSES = {"failed", "needs-auth", "disabled"}
MCP_NOT_CONNECTED_EXIT_CODE = 3


class McpNotConnectedError(Exception):
    """A configured MCP server did not reach `connected` (bad key, network, timeout).

    Aborts the whole run: scoring a case without the server's tools would report a
    broken connection as a skill failure. `results` holds the cases that finished first.
    """

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.results: list[CaseResult] = []


def mcp_servers_ready(status: dict, expected: list[str]) -> bool:
    """Return True once every expected server is `connected`, False while any is pending
    or not yet in the CLI's status report.

    Raises McpNotConnectedError when a server failed, needs auth, or is disabled.
    """
    by_name = {s["name"]: s for s in status.get("mcpServers", [])}
    ready = True
    for name in expected:
        server = by_name.get(name)
        if server is None:
            ready = False
            continue
        state = server.get("status")
        if state in MCP_FATAL_STATUSES:
            detail = f": {server['error']}" if server.get("error") else ""
            if state == "needs-auth":
                detail += (
                    " (the key was rejected; after a rejection the CLI keeps reporting needs-auth"
                    " for this server name for a while, see ~/.claude/mcp-needs-auth-cache.json)"
                )
            raise McpNotConnectedError(f"MCP server '{name}' is {state}{detail}")
        if state != "connected":
            ready = False
    return ready


async def wait_for_mcp_servers(
    get_status, expected: list[str],
    timeout: float | None = None, interval: float | None = None,
) -> None:
    """Poll `get_status()` until every expected server is connected, or raise McpNotConnectedError.

    A status request that fails or does not answer in time also raises McpNotConnectedError.
    """
    if not expected:
        return
    timeout = MCP_CONNECT_TIMEOUT_SECONDS if timeout is None else timeout
    interval = MCP_STATUS_POLL_SECONDS if interval is None else interval
    deadline = time.monotonic() + timeout
    while True:
        call_timeout = max(deadline - time.monotonic(), MCP_STATUS_CALL_MIN_SECONDS)
        try:
            status = await asyncio.wait_for(get_status(), call_timeout)
        except asyncio.TimeoutError:
            raise McpNotConnectedError(
                f"MCP status request did not answer within {call_timeout:.0f}s"
            ) from None
        except Exception as e:
            raise McpNotConnectedError(f"MCP status request failed: {e}") from e
        if mcp_servers_ready(status, expected):
            return
        if time.monotonic() >= deadline:
            states = {s["name"]: s.get("status") for s in status.get("mcpServers", [])}
            raise McpNotConnectedError(
                f"MCP servers not connected after {timeout:.0f}s: "
                + ", ".join(f"{n}={states.get(n, 'missing')}" for n in expected)
            )
        await asyncio.sleep(interval)


# ---------------------------------------------------------------------------
# AgentRunner — wraps claude-agent-sdk, runs prompts, returns traces
# ---------------------------------------------------------------------------

class AgentRunner:
    def __init__(self, model: str, max_turns: int, skill_content: str, mcp_servers: dict) -> None:
        self._model = model
        self._max_turns = max_turns
        self._skill_content = skill_content
        self._mcp_servers = mcp_servers

    async def run(
        self, turns: list[Turn], surface: str = "skill",
    ) -> tuple[ConversationTrace, list[ConversationTrace]]:
        """Run a conversation (1+ turns). Returns (accumulated, per_turn) traces.

        surface="connector" omits the skill content, so the agent only has what the
        MCP server itself provides (tool descriptions, prompts).
        """
        accumulated = ConversationTrace()
        per_turn_traces: list[ConversationTrace] = []
        append = self._skill_content if surface == "skill" else ""

        for i, turn in enumerate(turns):
            options = ClaudeAgentOptions(
                system_prompt={"type": "preset", "preset": "claude_code", "append": append},
                permission_mode="bypassPermissions",
                max_turns=self._max_turns,
                model=self._model,
                mcp_servers=self._mcp_servers,
                # Ignore user/project MCP config so globally-installed servers
                # don't leak into the eval and skew results.
                extra_args={"strict-mcp-config": None},
            )
            if i > 0 and accumulated.session_id:
                options.resume = accumulated.session_id

            turn_trace = self._collect_trace(turn.prompt, options)
            per_turn_traces.append(await turn_trace)

            # Accumulate
            latest = per_turn_traces[-1]
            accumulated.tools_called.extend(latest.tools_called)
            accumulated.tool_details.extend(latest.tool_details)
            accumulated.messages.extend(latest.messages)
            accumulated.stderr.extend(latest.stderr)
            accumulated.final_text = latest.final_text
            accumulated.total_cost_usd += latest.total_cost_usd
            accumulated.num_turns += latest.num_turns
            accumulated.session_id = latest.session_id

        return accumulated, per_turn_traces

    async def _collect_trace(self, prompt: str, options: ClaudeAgentOptions) -> ConversationTrace:
        """Run a single prompt through the agent and collect the trace.

        With MCP_CONNECTION_NONBLOCKING=true (inherited from a Claude Code session), the CLI
        connects HTTP MCP servers in the background, so the prompt is sent only once every
        configured server reports `connected`; otherwise the agent may find no tools.
        """
        trace = ConversationTrace()
        last_assistant_text = ""

        # Capture stderr via callback
        stderr_lines: list[str] = []
        options.stderr = lambda line: stderr_lines.append(line)

        async with ClaudeSDKClient(options=options) as client:
            await wait_for_mcp_servers(client.get_mcp_status, list(self._mcp_servers))
            await client.query(prompt)
            async for message in client.receive_response():
                self._record(message, trace)
                if isinstance(message, AssistantMessage):
                    text = "\n".join(b.text for b in message.content if isinstance(b, TextBlock))
                    if text:
                        last_assistant_text = text

        trace.final_text = last_assistant_text
        trace.stderr = stderr_lines
        return trace

    def _record(self, message, trace: ConversationTrace) -> None:
        """Append one SDK message to the trace."""
        trace.messages.append(self._serialize_message(message))
        if isinstance(message, AssistantMessage):
            for block in message.content:
                if isinstance(block, ToolUseBlock):
                    trace.tools_called.append(block.name)
                    trace.tool_details.append({"name": block.name, "input": block.input})
        elif isinstance(message, ResultMessage):
            trace.session_id = message.session_id
            trace.total_cost_usd = getattr(message, "total_cost_usd", 0.0) or 0.0
            trace.num_turns = getattr(message, "num_turns", 0) or 0

    @staticmethod
    def _serialize_message(message: AssistantMessage | ResultMessage | SystemMessage) -> dict:
        """Convert an SDK message to a JSON-serializable dict."""
        if isinstance(message, AssistantMessage):
            blocks = []
            for block in message.content:
                if isinstance(block, TextBlock):
                    blocks.append({"type": "text", "text": block.text})
                elif isinstance(block, ToolUseBlock):
                    blocks.append({"type": "tool_use", "name": block.name, "input": block.input})
                elif isinstance(block, ToolResultBlock):
                    blocks.append({"type": "tool_result", "tool_use_id": block.tool_use_id, "content": str(block.content)})
                else:
                    blocks.append({"type": type(block).__name__, "raw": str(block)})
            return {"role": "assistant", "content": blocks}
        elif isinstance(message, ResultMessage):
            return {
                "role": "result",
                "session_id": message.session_id,
                "cost_usd": getattr(message, "total_cost_usd", 0.0) or 0.0,
                "num_turns": getattr(message, "num_turns", 0) or 0,
            }
        elif isinstance(message, SystemMessage):
            return {"role": "system", "content": str(getattr(message, "content", ""))}
        return {"role": "unknown", "raw": str(message)}


# ---------------------------------------------------------------------------
# Scorer — deterministic checks + LLM judge
# ---------------------------------------------------------------------------

class Scorer:
    JUDGE_SYSTEM_PROMPT = (
        "You are a strict evaluator scoring an AI agent's performance on a monitoring task.\n\n"
        "You will receive:\n"
        "1. The user prompt that was given to the agent\n"
        "2. The full conversation trace (tool calls and final output)\n"
        "3. A rubric describing what good performance looks like\n\n"
        "Score the agent's response on a scale of 0.0 to 1.0:\n"
        "- 1.0 = perfect, follows rubric completely\n"
        "- 0.7 = acceptable, minor issues\n"
        "- 0.5 = mediocre, significant issues\n"
        "- 0.0 = completely wrong or off-topic\n\n"
        'Respond with ONLY valid JSON: {"score": <float>, "reason": "<brief explanation>"}'
    )

    def __init__(self, judge_model: str, judge_threshold: float = 0.7) -> None:
        self._judge_model = judge_model
        self._judge_threshold = judge_threshold

    async def score_case(
        self, case: EvalCase, accumulated: ConversationTrace, per_turn: list[ConversationTrace],
    ) -> CaseResult:
        """Run all checks and return a structured result."""
        # Per-turn deterministic checks
        turn_failures: list[str] = []
        for i, turn in enumerate(case.turns):
            passed, failures = check_deterministic(turn.criteria, per_turn[i])
            if not passed:
                turn_failures.extend([f"turn-{i+1}: {f}" for f in failures])

        # Case-level deterministic checks
        case_passed, case_failures = check_deterministic(case.criteria, accumulated)
        all_failures = case_failures + turn_failures
        det_passed = case_passed and len(turn_failures) == 0

        # LLM judge
        judge_score = 1.0
        judge_reason = ""
        if case.criteria.judge_rubric:
            judge_score, judge_reason = await self._judge(
                case.turns[-1].prompt, accumulated, case.criteria.judge_rubric,
            )

        passed = det_passed and judge_score >= self._judge_threshold

        return CaseResult(
            id=case.id,
            passed=passed,
            deterministic_passed=det_passed,
            deterministic_failures=all_failures,
            judge_score=judge_score,
            judge_reason=judge_reason,
            tools_called=accumulated.tools_called,
            num_turns=accumulated.num_turns,
            cost_usd=accumulated.total_cost_usd,
            final_text=accumulated.final_text,
            tool_details=accumulated.tool_details,
            messages=accumulated.messages,
            stderr=accumulated.stderr,
        )

    async def _judge(self, prompt: str, trace: ConversationTrace, rubric: str) -> tuple[float, str]:
        """Score a conversation trace with the LLM judge. Returns (score, reason)."""
        trace_summary = f"Tools called: {trace.tools_called}\n\nFinal output:\n{trace.final_text}"

        raw = await ask(
            self.JUDGE_SYSTEM_PROMPT,
            f"## User prompt\n{prompt}\n\n"
            f"## Conversation trace\n{trace_summary}\n\n"
            f"## Rubric\n{rubric}\n\n"
            "Score as JSON:",
            self._judge_model,
        )
        return parse_judge_score(raw)


# ---------------------------------------------------------------------------
# EvalRunner — loads cases, orchestrates agent + scorer, reports results
# ---------------------------------------------------------------------------

class EvalRunner:
    def __init__(
        self, skill: str, env: str, agent: AgentRunner, scorer: Scorer, threshold: float,
    ) -> None:
        self._skill = skill
        self._env = env
        self._agent = agent
        self._scorer = scorer
        self._threshold = threshold
        self._eval_file = self._resolve_eval_file()
        self._output_dir = self._create_output_dir()

    def load_cases(self, case_filter: str | None = None) -> list[EvalCase]:
        """Load eval cases from YAML, optionally filtering to a single case."""
        data = yaml.safe_load(self._eval_file.read_text())
        cases = [EvalCase.from_dict(c) for c in data.get("cases", [])]
        if case_filter:
            cases = [c for c in cases if c.id == case_filter]
            if not cases:
                print(f"Error: Case '{case_filter}' not found in {self._eval_file}")
                sys.exit(1)
        return cases

    async def run(
        self, cases: list[EvalCase], verbose: bool = False, dry_run: bool = False,
        parallel: int = 1,
    ) -> list[CaseResult]:
        """Run all cases and return results. parallel=N runs N cases concurrently."""
        self._print_header(cases, parallel)

        if dry_run:
            self._print_dry_run(cases)
            sys.exit(0)

        print()
        start = time.monotonic()
        try:
            if parallel <= 1:
                results = await self._run_sequential(cases, verbose)
            else:
                results = await self._run_parallel(cases, parallel, verbose)
        except McpNotConnectedError as e:
            print(f"\nAborted after {len(e.results)}/{len(cases)} cases: {e}")
            if e.results:
                print(f"Results of the finished cases: {self._output_dir}")
            raise
        elapsed = time.monotonic() - start

        self._print_summary(results, elapsed)
        return results

    async def _run_sequential(self, cases: list[EvalCase], verbose: bool) -> list[CaseResult]:
        results: list[CaseResult] = []
        for case in cases:
            print(f"  ▶ [{case.id}] started")
            started_at = datetime.now(timezone.utc)
            try:
                result = await self._run_and_score(case)
            except McpNotConnectedError as e:
                e.results = results
                raise
            except Exception as e:
                result = self._error_result(case, e, started_at)
            result_path = self._write_result_file(result)
            results.append(result)
            self._print_result(result, result_path, verbose)
        return results

    async def _run_parallel(self, cases: list[EvalCase], workers: int, verbose: bool) -> list[CaseResult]:
        """Run cases in parallel using a thread pool — each thread gets its own event loop.

        If a case raises McpNotConnectedError, queued cases are cancelled, cases already running
        finish and are recorded, then the error is raised with those results.
        """
        started_times: dict[str, datetime] = {}

        def run_in_thread(case: EvalCase) -> CaseResult:
            started_times[case.id] = datetime.now(timezone.utc)
            print(f"  ▶ [{case.id}] started")
            loop = asyncio.new_event_loop()
            try:
                return loop.run_until_complete(self._run_and_score(case))
            finally:
                loop.close()

        results_by_id: dict[str, CaseResult] = {}
        abort: McpNotConnectedError | None = None
        with ThreadPoolExecutor(max_workers=workers) as pool:
            future_to_case = {pool.submit(run_in_thread, c): c for c in cases}
            for future in as_completed(future_to_case):
                if future.cancelled():
                    continue
                case = future_to_case[future]
                try:
                    result = future.result()
                except McpNotConnectedError as e:
                    if abort is None:
                        abort = e
                        for f in future_to_case:
                            f.cancel()
                    continue
                except Exception as e:
                    result = self._error_result(case, e, started_times.get(case.id, datetime.now(timezone.utc)))
                result_path = self._write_result_file(result)
                results_by_id[case.id] = result
                self._print_result(result, result_path, verbose)

        if abort is not None:
            abort.results = [results_by_id[c.id] for c in cases if c.id in results_by_id]
            raise abort

        # Return in original case order
        return [results_by_id[c.id] for c in cases]

    @staticmethod
    def _error_result(case: EvalCase, error: Exception, started_at: datetime) -> CaseResult:
        finished_at = datetime.now(timezone.utc)
        return CaseResult(
            id=case.id, passed=False, deterministic_passed=False,
            deterministic_failures=[f"agent error: {error}"],
            judge_score=0.0, judge_reason="", tools_called=[],
            num_turns=0, cost_usd=0.0,
            error=traceback.format_exception(error)[-1].strip(),
            stderr=[traceback.format_exc()],
            started_at=started_at, finished_at=finished_at,
            elapsed_seconds=(finished_at - started_at).total_seconds(),
        )

    async def _run_and_score(self, case: EvalCase) -> CaseResult:
        started_at = datetime.now(timezone.utc)
        accumulated, per_turn = await self._agent.run(case.turns, surface=case.surface)
        result = await self._scorer.score_case(case, accumulated, per_turn)
        result.started_at = started_at
        result.finished_at = datetime.now(timezone.utc)
        result.elapsed_seconds = (result.finished_at - result.started_at).total_seconds()
        return result

    def _create_output_dir(self) -> Path:
        ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        output_dir = EVALS_DIR / "eval_results" / f"{self._skill}_{self._env}_{ts}"
        output_dir.mkdir(parents=True, exist_ok=True)
        return output_dir

    def _write_result_file(self, result: CaseResult) -> Path:
        """Write a JSON result file for a single case."""
        output = {
            "id": result.id,
            "passed": result.passed,
            "deterministic_passed": result.deterministic_passed,
            "deterministic_failures": result.deterministic_failures,
            "judge_score": result.judge_score,
            "judge_reason": result.judge_reason,
            "tools_called": result.tools_called,
            "num_turns": result.num_turns,
            "cost_usd": result.cost_usd,
            "final_text": result.final_text,
            "tool_details": result.tool_details,
            "conversation": result.messages,
            "stderr": result.stderr,
            "error": result.error,
            "started_at": result.started_at.isoformat() if result.started_at else None,
            "finished_at": result.finished_at.isoformat() if result.finished_at else None,
            "elapsed_seconds": result.elapsed_seconds,
            "metadata": {
                "skill": self._skill,
                "env": self._env,
            },
        }
        path = self._output_dir / f"{result.id}.json"
        path.write_text(json.dumps(output, indent=2, default=str))
        return path.relative_to(EVALS_DIR)

    def _resolve_eval_file(self) -> Path:
        """Find the eval YAML: env-specific first, then generic fallback."""
        return _resolve_eval_file(self._skill, self._env)

    def _print_header(self, cases: list[EvalCase], parallel: int = 1) -> None:
        print(f"Skill:      {self._skill}")
        print(f"Env:        {self._env}")
        print(f"Eval file:  {self._eval_file}")
        print(f"Output:     {self._output_dir}")
        print(f"Cases:      {len(cases)}")
        print(f"Parallel:   {parallel}")
        print(f"Threshold:  {self._threshold:.0%}")

    def _print_dry_run(self, cases: list[EvalCase]) -> None:
        print(f"\n[dry-run] Loaded {len(cases)} cases from {self._eval_file.name}")
        for case in cases:
            n = len(case.turns)
            label = f"{n} turn{'s' if n > 1 else ''}, {case.surface}"
            print(f"  [{case.id}] ({label}) {case.turns[0].prompt[:75]}")

    def _print_result(self, result: CaseResult, result_path: Path, verbose: bool) -> None:
        status = "✓" if result.passed else "✗"
        cost = f"${result.cost_usd:.4f}" if result.cost_usd else "n/a"
        elapsed = f"{result.elapsed_seconds:.0f}s" if result.elapsed_seconds else "n/a"
        print(f"  {status} [{result.id}] judge={result.judge_score:.2f} turns={result.num_turns} cost={cost} elapsed={elapsed} → {result_path}")

        if not result.deterministic_passed:
            for f in result.deterministic_failures:
                print(f"      FAIL: {f}")

        if result.judge_score < 0.7:
            print(f"      JUDGE: {result.judge_reason}")

        if verbose and result.final_text:
            print(f"      --- final text ---")
            for line in result.final_text[:500].split("\n"):
                print(f"      {line}")
            if len(result.final_text) > 500:
                print(f"      ... ({len(result.final_text)} chars total)")

        if verbose and result.tool_details:
            print(f"      --- tool calls ---")
            for td in result.tool_details:
                print(f"      {td['name']}({json.dumps(td['input'], default=str)[:120]})")

    def _print_summary(self, results: list[CaseResult], elapsed: float = 0) -> None:
        total = len(results)
        passed = sum(r.passed for r in results)
        pass_rate = passed / total if total else 0
        total_cost = sum(r.cost_usd for r in results)

        elapsed_str = f"  elapsed={elapsed:.0f}s" if elapsed else ""
        print(f"\nResult: {passed}/{total} passed ({pass_rate:.0%})  total_cost=${total_cost:.4f}{elapsed_str}")

        if pass_rate >= self._threshold:
            print(f"✓ Pass rate meets threshold ({self._threshold:.0%})")
            sys.exit(0)
        else:
            print(f"✗ Pass rate below threshold ({self._threshold:.0%})")
            sys.exit(1)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main() -> None:
    parser = argparse.ArgumentParser(description="Run live evals for an mc-agent-toolkit skill")
    parser.add_argument("--skill", required=True, help="Skill directory name (e.g. 'monitoring-advisor')")
    parser.add_argument("--env", default="dev", choices=["dev", "prod"], help="MCP environment (default: dev)")
    parser.add_argument("--model", default="claude-sonnet-4-6", help="Agent model (default: claude-sonnet-4-6)")
    parser.add_argument("--judge-model", default="claude-sonnet-4-6", help="Judge model (default: claude-sonnet-4-6)")
    parser.add_argument("--max-turns", type=int, default=30, help="Max agent turns (default: 30)")
    parser.add_argument("--threshold", type=float, default=0.80, help="Min pass rate (default: 0.80)")
    parser.add_argument("--case", default=None, help="Run a single case by ID")
    parser.add_argument("--parallel", type=int, default=1, help="Run N cases concurrently (default: 1)")
    parser.add_argument("--verbose", action="store_true", help="Print full traces")
    parser.add_argument("--dry-run", action="store_true", help="Validate cases only")
    parser.add_argument(
        "--skip-missing-skill", action="store_true",
        help="If SKILL.md is missing, warn and run without skill content (useful for baselines)",
    )
    args = parser.parse_args()

    # Dry runs only validate the YAML, so they need no Monte Carlo credentials.
    mcp_servers = {} if args.dry_run else get_mcp_server_config(args.env)
    eval_file = _resolve_eval_file(args.skill, args.env)
    peer_skills = _read_peer_skills(eval_file)
    skill_content = load_combined_skill_content(
        args.skill,
        peer_skills=peer_skills,
        skip_missing=args.skip_missing_skill,
    )
    if peer_skills:
        print(f"Peer skills: {', '.join(peer_skills)}")

    agent = AgentRunner(
        model=args.model,
        max_turns=args.max_turns,
        skill_content=skill_content,
        mcp_servers=mcp_servers,
    )
    scorer = Scorer(judge_model=args.judge_model)
    runner = EvalRunner(
        skill=args.skill,
        env=args.env,
        agent=agent,
        scorer=scorer,
        threshold=args.threshold,
    )

    cases = runner.load_cases(case_filter=args.case)
    try:
        asyncio.run(runner.run(cases, verbose=args.verbose, dry_run=args.dry_run, parallel=args.parallel))
    except McpNotConnectedError:
        print("Check the MCP key (MCD_ID_DEV/MCD_TOKEN_DEV or MCD_ID/MCD_TOKEN) and the network.")
        sys.exit(MCP_NOT_CONNECTED_EXIT_CODE)


if __name__ == "__main__":
    main()
