"""Offline tests for waiting on MCP servers before the agent starts.

Run: uv run python -m unittest test_live_mcp_readiness
"""
import asyncio
import unittest

from run_live_evals import McpNotConnectedError, mcp_servers_ready, wait_for_mcp_servers


def status(**servers: str) -> dict:
    return {"mcpServers": [{"name": n, "status": s} for n, s in servers.items()]}


class McpServersReady(unittest.TestCase):
    def test_connected_is_ready(self):
        self.assertTrue(mcp_servers_ready(status(**{"monte-carlo": "connected"}), ["monte-carlo"]))

    def test_pending_is_not_ready(self):
        self.assertFalse(mcp_servers_ready(status(**{"monte-carlo": "pending"}), ["monte-carlo"]))

    def test_unexpected_servers_are_ignored(self):
        st = status(**{"monte-carlo": "connected", "other": "pending"})
        self.assertTrue(mcp_servers_ready(st, ["monte-carlo"]))

    def test_failed_raises_with_error(self):
        st = {"mcpServers": [{"name": "monte-carlo", "status": "failed", "error": "HTTP 401"}]}
        with self.assertRaisesRegex(McpNotConnectedError, "failed: HTTP 401"):
            mcp_servers_ready(st, ["monte-carlo"])

    def test_needs_auth_raises(self):
        with self.assertRaisesRegex(McpNotConnectedError, "needs-auth"):
            mcp_servers_ready(status(**{"monte-carlo": "needs-auth"}), ["monte-carlo"])

    def test_missing_server_raises(self):
        with self.assertRaisesRegex(McpNotConnectedError, "not in the CLI's status report"):
            mcp_servers_ready(status(), ["monte-carlo"])


class WaitForMcpServers(unittest.TestCase):
    @staticmethod
    def poller(*states: str):
        calls = []

        async def get_status():
            calls.append(1)
            return status(**{"monte-carlo": states[min(len(calls), len(states)) - 1]})

        return get_status, calls

    def test_waits_until_connected(self):
        get_status, calls = self.poller("pending", "pending", "connected")
        asyncio.run(wait_for_mcp_servers(get_status, ["monte-carlo"], timeout=5, interval=0))
        self.assertEqual(len(calls), 3)

    def test_times_out_while_pending(self):
        get_status, _ = self.poller("pending")
        with self.assertRaisesRegex(McpNotConnectedError, "monte-carlo=pending"):
            asyncio.run(wait_for_mcp_servers(get_status, ["monte-carlo"], timeout=0, interval=0))

    def test_fails_fast_on_failed(self):
        get_status, calls = self.poller("pending", "failed")
        with self.assertRaisesRegex(McpNotConnectedError, "failed"):
            asyncio.run(wait_for_mcp_servers(get_status, ["monte-carlo"], timeout=5, interval=0))
        self.assertEqual(len(calls), 2)

    def test_no_servers_skips_polling(self):
        get_status, calls = self.poller("pending")
        asyncio.run(wait_for_mcp_servers(get_status, [], timeout=0, interval=0))
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
