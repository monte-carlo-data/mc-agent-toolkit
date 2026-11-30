/**
 * OpenCode 1.x runs the bash tool's command in its `workdir` argument when one is given,
 * so the commit checkpoint reads the repository from there.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { execFileSync } from "child_process";
import { tmpdir } from "os";
import { cleanCache, createDbtProject, createMockClient } from "./helpers";
import { markImpactCheckVerified } from "../../src/prevent/cache";
import { McPrevent } from "../../src/prevent/index";

let tmpDir: string;

beforeEach(() => {
  cleanCache();
  tmpDir = mkdtempSync(join(tmpdir(), "v1-workdir-"));
});
afterEach(() => cleanCache());

async function getHooks(directory: string) {
  return McPrevent({
    client: createMockClient({}),
    directory,
    worktree: directory,
    project: {} as any,
    serverUrl: new URL("http://localhost"),
    $: {} as any,
  });
}

describe("commit checkpoint with a bash `workdir`", () => {
  function stagedProject() {
    const { projectDir } = createDbtProject(tmpDir, {
      models: { "orders.sql": "SELECT * FROM {{ ref('raw') }}" },
    });
    execFileSync("git", ["init", "-q"], { cwd: projectDir });
    execFileSync("git", ["add", "models/orders.sql"], { cwd: projectDir });
    markImpactCheckVerified("s1", "orders");
    return projectDir;
  }
  const commit = (hooks: any, workdir?: string) =>
    hooks["tool.execute.before"]!(
      { tool: "bash", sessionID: "s1", callID: "c1" },
      { args: { command: "git commit -m 'test'", ...(workdir ? { workdir } : {}) } }
    );

  it("checks the repository the command runs in, not the session directory", async () => {
    const projectDir = stagedProject();
    const sessionDir = join(tmpDir, "elsewhere");
    require("fs").mkdirSync(sessionDir);
    const hooks = await getHooks(sessionDir);
    await expect(commit(hooks, projectDir)).rejects.toThrow("Committing changes to orders");
  });

  it("resolves a relative `workdir` against the session directory", async () => {
    const projectDir = stagedProject();
    const hooks = await getHooks(tmpDir);
    await expect(commit(hooks, projectDir.slice(tmpDir.length + 1))).rejects.toThrow("Committing changes to orders");
  });

  it("still uses the session directory when no `workdir` is given", async () => {
    stagedProject();
    const sessionDir = join(tmpDir, "elsewhere");
    require("fs").mkdirSync(sessionDir);
    const hooks = await getHooks(sessionDir);
    await commit(hooks);
  });
});
