/**
 * Commit checkpoint: where `git` runs for a `cd` / `git -C` target, and what it may execute.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, existsSync, rmSync, mkdirSync, writeFileSync, chmodSync, readFileSync } from "fs";
import { join, relative } from "path";
import { execFileSync } from "child_process";
import { tmpdir } from "os";
import { cleanCache, createDbtProject, createMockClient } from "./helpers";
import { markImpactCheckVerified } from "../../src/prevent/cache";
import { McPrevent } from "../../src/prevent/index";
import { getStagedModels, setGitLimitsForTests, setHomeForTests } from "../../src/prevent/commit";

let tmpDir: string;

beforeEach(() => {
  cleanCache();
  tmpDir = mkdtempSync(join(tmpdir(), "commit-test-"));
});
afterEach(() => {
  cleanCache();
  rmSync(tmpDir, { recursive: true, force: true });
  setHomeForTests();
  setGitLimitsForTests();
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

const MODEL = "SELECT * FROM {{ ref('raw') }}\n";

/** A repo whose models/orders.sql is committed, with the assessment for orders run. */
function committedRepo(): string {
  const { projectDir } = createDbtProject(tmpDir, { models: { "orders.sql": MODEL } });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: projectDir, env: GIT_ENV });
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  markImpactCheckVerified("s1", "orders");
  return projectDir;
}

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

describe("commit checkpoint: the pause message", () => {
  it("says git did not run, to ask the user and wait, then rerun the same command", async () => {
    const repo = stagedRepo(tmpDir);
    const commit = await commitHook(repo);
    const error = await commit("git commit -m x").catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("Committing changes to orders. Run validation queries before committing? (yes / no)");
    expect(message).toContain("Git did not run");
    expect(message).toContain("wait for their answer");
    expect(message).toContain("run the same commit command again");
    expect(message).toContain("If the user doesn't want to commit, don't.");
  });

  it("says nothing was staged when the paused command also stages files", async () => {
    const repo = committedRepo();
    writeFileSync(join(repo, "models", "orders.sql"), MODEL + "-- v2\n");
    const commit = await commitHook(repo);
    await expect(commit("git add models/orders.sql && git commit -m x")).rejects.toThrow(
      "nothing was staged or committed"
    );
  });
});

describe("commit checkpoint: files staged by the same command", () => {
  const edit = (repo: string) => writeFileSync(join(repo, "models", "orders.sql"), MODEL + "-- v2\n");

  it("asks about a model named in a `git add` before the commit", async () => {
    const repo = committedRepo();
    edit(repo);
    const commit = await commitHook(repo);
    await expect(commit("git add models/orders.sql && git commit -m x")).rejects.toThrow("Committing changes to orders");
  });

  it("asks about a new model named in a `git add` run from another folder", async () => {
    const repo = committedRepo();
    writeFileSync(join(repo, "models", "customers.sql"), MODEL);
    markImpactCheckVerified("s1", "customers");
    const commit = await commitHook(join(repo, "models"));
    await expect(commit("git add customers.sql && git commit -m x")).rejects.toThrow("Committing changes to customers");
  });

  it("lets the commit through once the same change is staged separately", async () => {
    const repo = committedRepo();
    edit(repo);
    const commit = await commitHook(repo);
    await expect(commit("git add models/orders.sql && git commit -m x")).rejects.toThrow("Committing changes to orders");
    execFileSync("git", ["add", "models/orders.sql"], { cwd: repo });
    await commit("git commit -m x");
  });

  it("does not ask about a named file that matches the last commit", async () => {
    const repo = committedRepo();
    const commit = await commitHook(repo);
    await commit("git add models/orders.sql && git commit -m x");
  });

  for (const add of ["git add -A", "git add .", "git add models", "git add --all", "git add -u"]) {
    it(`asks about a model a \`${add}\` stages`, async () => {
      const repo = committedRepo();
      edit(repo);
      const commit = await commitHook(repo);
      await expect(commit(`${add} && git commit -m x`)).rejects.toThrow("Committing changes to orders");
    });
  }

  it("asks about a model a `git add -A` run from a subfolder stages elsewhere in the tree", async () => {
    const repo = committedRepo();
    edit(repo);
    mkdirSync(join(repo, "docs"));
    const commit = await commitHook(join(repo, "docs"));
    await expect(commit("git add -A && git commit -m x")).rejects.toThrow("Committing changes to orders");
  });

  it("asks about an untracked model a `git add .` stages", async () => {
    const repo = committedRepo();
    writeFileSync(join(repo, "models", "customers.sql"), MODEL);
    markImpactCheckVerified("s1", "customers");
    const commit = await commitHook(repo);
    await expect(commit("git add . && git commit -m x")).rejects.toThrow("Committing changes to customers");
  });

  it("asks about a modified model `git commit -a` commits", async () => {
    const repo = committedRepo();
    edit(repo);
    const commit = await commitHook(repo);
    await expect(commit("git commit -am x")).rejects.toThrow("Committing changes to orders");
  });

  it("does not ask when the `git add` names only other files", async () => {
    const repo = committedRepo();
    edit(repo);
    writeFileSync(join(repo, "README.md"), "x");
    const commit = await commitHook(repo);
    await commit("git add README.md && git commit -m x");
  });
});

describe("commit checkpoint: candidate folders", () => {
  it("asks when the commit may run in the session folder or in a folder a `cd` may have reached", async () => {
    const repo = stagedRepo(tmpDir);
    const other = mkdtempSync(join(tmpDir, "other-"));
    const commit = await commitHook(repo);
    await expect(commit(`false && cd ${other}; git commit -m x`)).rejects.toThrow("Committing changes to orders");
  });

  it("asks when the repository is only the folder a `cd` may have reached", async () => {
    const repo = stagedRepo(tmpDir);
    const other = mkdtempSync(join(tmpDir, "other-"));
    const commit = await commitHook(other);
    await expect(commit(`false && cd ${repo}; git commit -m x`)).rejects.toThrow("Committing changes to orders");
  });
});

describe("commit checkpoint: git limits", () => {
  it("gives up on a git call that runs past the time limit", async () => {
    const repo = stagedRepo(tmpDir);
    const bin = join(tmpDir, "bin");
    mkdirSync(bin);
    // The sleep outlives the killed shell and holds its output open.
    writeFileSync(join(bin, "git"), "#!/bin/sh\nsleep 5\n");
    chmodSync(join(bin, "git"), 0o755);
    setGitLimitsForTests({ timeoutMs: 200 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const started = Date.now();
      expect(await getStagedModels(repo)).toBeNull();
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      process.env.PATH = path;
    }
  });

  it("kills a git call that runs past the time limit", async () => {
    const repo = stagedRepo(tmpDir);
    const bin = join(tmpDir, "bin");
    const pidFile = join(tmpDir, "git.pid");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 5\n`);
    chmodSync(join(bin, "git"), 0o755);
    setGitLimitsForTests({ timeoutMs: 200 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      expect(await getStagedModels(repo)).toBeNull();
    } finally {
      process.env.PATH = path;
    }
    const pid = Number(readFileSync(pidFile, "utf8"));
    await new Promise((r) => setTimeout(r, 100));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("classifies a staged file over the size limit by its folder alone", async () => {
    const { projectDir } = createDbtProject(tmpDir, {
      models: { "big.sql": "-- no dbt syntax in the part that is read\n" + "x".repeat(200) },
    });
    execFileSync("git", ["init", "-q"], { cwd: projectDir });
    execFileSync("git", ["add", "models/big.sql"], { cwd: projectDir });
    setGitLimitsForTests({ maxBlobBytes: 100 });
    const staged = await getStagedModels(projectDir);
    expect(staged?.models.map((m) => m.table)).toEqual(["big"]);
  });

  it("still reads a staged file under the size limit", async () => {
    const { projectDir } = createDbtProject(tmpDir, {
      models: { "small.sql": "-- plain sql\n" },
    });
    execFileSync("git", ["init", "-q"], { cwd: projectDir });
    execFileSync("git", ["add", "models/small.sql"], { cwd: projectDir });
    setGitLimitsForTests({ maxBlobBytes: 100 });
    expect((await getStagedModels(projectDir))?.models).toEqual([]);
  });
});
