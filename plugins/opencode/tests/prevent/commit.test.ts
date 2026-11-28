/**
 * Commit checkpoint: where `git` runs for a `cd` / `git -C` target, and what it may execute.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, existsSync, rmSync, mkdirSync } from "fs";
import { join, relative } from "path";
import { execFileSync } from "child_process";
import { homedir, tmpdir } from "os";
import { cleanCache, createDbtProject, createMockClient } from "./helpers";
import { markImpactCheckVerified } from "../../src/prevent/cache";
import { McPrevent } from "../../src/prevent/index";

let tmpDir: string;
let homeDir: string | null = null;

beforeEach(() => {
  cleanCache();
  tmpDir = mkdtempSync(join(tmpdir(), "commit-test-"));
});
afterEach(() => {
  cleanCache();
  rmSync(tmpDir, { recursive: true, force: true });
  if (homeDir) rmSync(homeDir, { recursive: true, force: true });
  homeDir = null;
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
  // `~/` followed by the way from the home folder to the repo. Bun caches os.homedir(),
  // so HOME can't be changed; the repo lives under the real home folder instead.
  const repoUnderHome = (): string => {
    homeDir = join(homedir(), ".cache", `mc-prevent-test-${Math.random().toString(36).slice(2)}`);
    mkdirSync(homeDir, { recursive: true });
    return stagedRepo(homeDir);
  };
  const fromHome = (p: string) => "~/" + relative(homedir(), p);

  it("expands `~` in a `cd` target", async () => {
    const repo = repoUnderHome();
    const other = mkdtempSync(join(tmpDir, "other-"));
    const commit = await commitHook(other);
    await expect(commit(`cd ${fromHome(repo)} && git commit -m x`)).rejects.toThrow("Committing changes to orders");
  });

  it("expands `~` in a `git -C` target", async () => {
    const repo = repoUnderHome();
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
    const commit = await commitHook(repo);
    await expect(commit("cd -P models && git commit -m x")).rejects.toThrow("Committing changes to orders");
  });
});

describe("commit checkpoint: untrusted repositories", () => {
  it("does not run a `core.fsmonitor` command from the repo a `cd` points at", async () => {
    const repo = stagedRepo(tmpDir);
    const sentinel = join(tmpDir, "fsmonitor-ran");
    execFileSync("git", ["config", "core.fsmonitor", `touch '${sentinel}'; true`], { cwd: repo });
    const session = mkdtempSync(join(tmpDir, "session-"));
    const commit = await commitHook(session);
    await commit(`cd ${repo} && git commit -m x`).catch(() => {});
    expect(existsSync(sentinel)).toBe(false);
  });
});
