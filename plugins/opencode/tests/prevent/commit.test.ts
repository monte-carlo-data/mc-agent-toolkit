/**
 * Commit checkpoint: where `git` runs for a `cd` / `git -C` target, and what it may execute.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, existsSync, rmSync, mkdirSync, writeFileSync, chmodSync } from "fs";
import { join, relative } from "path";
import { execFileSync } from "child_process";
import { tmpdir } from "os";
import { cleanCache, createDbtProject, createMockClient } from "./helpers";
import { markImpactCheckVerified } from "../../src/prevent/cache";
import { McPrevent } from "../../src/prevent/index";
import { getStagedModels, setHomeForTests } from "../../src/prevent/commit";

let tmpDir: string;

beforeEach(() => {
  cleanCache();
  tmpDir = mkdtempSync(join(tmpdir(), "commit-test-"));
});
afterEach(() => {
  cleanCache();
  rmSync(tmpDir, { recursive: true, force: true });
  setHomeForTests();
});

/** A git repo (under `base`) with a staged dbt model whose impact assessment ran. */
function stagedRepo(base: string): string {
  const { projectDir } = createDbtProject(base, {
    models: { "orders.sql": "SELECT * FROM {{ ref('raw') }}" },
  });
  execFileSync("git", ["init", "-q"], { cwd: projectDir });
  execFileSync("git", ["add", "models/orders.sql"], { cwd: projectDir });
  markImpactCheckVerified("s1", "orders");
  return projectDir;
}

async function commitHook(directory: string) {
  const hooks = await McPrevent({
    client: createMockClient(),
    directory,
    worktree: directory,
    project: {} as any,
    serverUrl: new URL("http://localhost"),
    $: {} as any,
  });
  return (command: string) =>
    hooks["tool.execute.before"]!({ tool: "bash", sessionID: "s1", callID: "c1" }, { args: { command } });
}

describe("commit checkpoint: directory resolution", () => {
  // `~/` followed by the way from a fake home folder (under tmpDir) to the repo.
  const repoUnderHome = (): { repo: string; fromHome: (p: string) => string } => {
    const homeDir = join(tmpDir, "home");
    mkdirSync(homeDir);
    setHomeForTests(() => homeDir);
    return { repo: stagedRepo(homeDir), fromHome: (p) => "~/" + relative(homeDir, p) };
  };

  it("expands `~` in a `cd` target", async () => {
    const { repo, fromHome } = repoUnderHome();
    const other = mkdtempSync(join(tmpDir, "other-"));
    const commit = await commitHook(other);
    await expect(commit(`cd ${fromHome(repo)} && git commit -m x`)).rejects.toThrow("Committing changes to orders");
  });

  it("expands `~` in a `git -C` target", async () => {
    const { repo, fromHome } = repoUnderHome();
    const other = mkdtempSync(join(tmpDir, "other-"));
    const commit = await commitHook(other);
    await expect(commit(`git -C ${fromHome(repo)} commit -m x`)).rejects.toThrow("Committing changes to orders");
  });

  it("does not treat an unexpanded `$VAR` in a `cd` target as a folder name", async () => {
    const repo = stagedRepo(tmpDir);
    // A folder literally named `$REPO_DIR`, holding an empty repo: the shell never
    // enters it, so the checkpoint must not read that repo's (empty) index.
    const literal = join(repo, "$REPO_DIR");
    mkdirSync(literal);
    execFileSync("git", ["init", "-q"], { cwd: literal });
    const commit = await commitHook(repo);
    await expect(commit(`cd "$REPO_DIR" && git commit -m x`)).rejects.toThrow("Committing changes to orders");
  });

  it("does not treat a `cd` option as the folder", async () => {
    const repo = stagedRepo(tmpDir);
    const other = mkdtempSync(join(tmpDir, "other-"));
    const commit = await commitHook(other);
    await expect(commit(`cd -P ${repo} && git commit -m x`)).rejects.toThrow("Committing changes to orders");
  });

  it("does not treat `--` as the folder", async () => {
    const repo = stagedRepo(tmpDir);
    const other = mkdtempSync(join(tmpDir, "other-"));
    const commit = await commitHook(other);
    await expect(commit(`cd -- ${repo} && git commit -m x`)).rejects.toThrow("Committing changes to orders");
  });

  it("stays in the current folder when the `cd` target does not exist", async () => {
    const repo = stagedRepo(tmpDir);
    const commit = await commitHook(repo);
    await expect(commit("cd missing-folder && git commit -m x")).rejects.toThrow("Committing changes to orders");
  });
});

describe("commit checkpoint: untrusted repositories", () => {
  it("does not run a `core.fsmonitor` command from the repo a `cd` points at", async () => {
    const repo = stagedRepo(tmpDir);
    const sentinel = join(tmpDir, "fsmonitor-ran");
    execFileSync("git", ["config", "core.fsmonitor", `touch '${sentinel}'; true`], { cwd: repo });
    const session = mkdtempSync(join(tmpDir, "session-"));
    const commit = await commitHook(session);
    // The ask proves git ran in that repo, so the missing sentinel isn't from a skipped run.
    await expect(commit(`cd ${repo} && git commit -m x`)).rejects.toThrow("Committing changes to orders");
    expect(existsSync(sentinel)).toBe(false);
  });

  it("does not run a `core.sshCommand` through a partial-clone lazy fetch of a missing staged blob", async () => {
    const repo = stagedRepo(tmpDir);
    const sentinel = join(tmpDir, "ssh-ran");
    const script = join(tmpDir, "fake-ssh.sh");
    writeFileSync(script, `#!/bin/sh\ntouch '${sentinel}'\nexit 1\n`);
    chmodSync(script, 0o755);
    const config = (key: string, value: string) => execFileSync("git", ["config", key, value], { cwd: repo });
    config("core.repositoryformatversion", "1");
    config("extensions.partialClone", "origin");
    config("remote.origin.promisor", "true");
    config("remote.origin.url", "ssh://evil.invalid/x");
    config("core.sshCommand", script);
    const blob = execFileSync("git", ["ls-files", "-s", "models/orders.sql"], { cwd: repo, encoding: "utf8" })
      .trim()
      .split(/\s+/)[1];
    const object = join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    expect(existsSync(object)).toBe(true);
    rmSync(object);
    expect(existsSync(object)).toBe(false);
    const session = mkdtempSync(join(tmpDir, "session-"));
    const commit = await commitHook(session);
    // With lazy fetch off the blob is simply missing, so the checkpoint reads the index as
    // unreadable and asks nothing; null (not a throw) shows git ran in the repo and gave up.
    await commit(`cd ${repo} && git commit -m x`).catch(() => {});
    expect(await getStagedModels(repo)).toBeNull();
    expect(existsSync(sentinel)).toBe(false);
  });
});
