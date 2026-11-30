/**
 * The test preload (tests/setup.ts) keeps every test away from the engineer's real
 * OpenCode config and from the production beacon: a hook test that emits
 * `session.created` runs the real install beacon.
 */
import { describe, it, expect } from "bun:test";
import { homedir } from "os";
import { join } from "path";
import { idsDir } from "../src/telemetry/install-beacon";

describe("test isolation", () => {
  it("keeps toolkit ids out of the real OpenCode config", () => {
    // The preload points the config home at its private temp dir, which may itself be
    // under HOME in a sandbox, so compare with the real config path, not with HOME.
    expect(idsDir()).toBe(join(process.env.TMPDIR!, "config", "opencode", "mc-agent-toolkit"));
    expect(idsDir()).not.toBe(join(homedir(), ".config", "opencode", "mc-agent-toolkit"));
  });

  it("keeps Prevent's cache in the private temp dir on every platform", () => {
    // os.tmpdir() reads TMPDIR on POSIX and TEMP or TMP on Windows; the tests' cache
    // cleanup deletes every mc_prevent_* file there.
    expect(process.env.TEMP).toBe(process.env.TMPDIR);
    expect(process.env.TMP).toBe(process.env.TMPDIR);
  });

  it("sends beacons to a local address, never production", () => {
    const url = new URL(process.env.MCD_TOOLKIT_BEACON_URL ?? "https://mcp.getmontecarlo.com");
    expect(url.hostname).toBe("127.0.0.1");
  });
});
