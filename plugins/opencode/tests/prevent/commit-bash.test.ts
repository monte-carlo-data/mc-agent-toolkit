/**
 * Commit detection checked against real bash: each command runs under `bash -c` in a
 * layout where every folder is its own git repository with a staged file, and the
 * repositories that gained a commit are compared with the folders the checkpoint reads.
 * Real git (with the user's config shut out) rather than a fake on PATH, so commands that
 * name git or env by full path are covered too.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from "fs";
import { join } from "path";
import { execFileSync, spawnSync } from "child_process";
import { tmpdir } from "os";
import { commitDirectories, setHomeForTests } from "../../src/prevent/commit";

const bash = spawnSync("bash", ["-c", "true"]).status === 0;
const gitPath = bash ? execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim() : "";

const gitEnv = {
  PATH: process.env.PATH ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

let base: string;
let dirs: Record<"session" | "other" | "repo" | "home", string>;

function commitCount(repo: string): number {
  const out = spawnSync("git", ["rev-list", "--count", "--all"], { cwd: repo, env: gitEnv, encoding: "utf8" });
  return out.status === 0 ? Number(out.stdout.trim()) : 0;
}

function toplevel(dir: string): string | null {
  const out = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, env: gitEnv, encoding: "utf8" });
  return out.status === 0 ? realpathSync(out.stdout.replace(/\n$/, "")) : null;
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "commit bash's-")));
  dirs = {
    session: join(base, "session"),
    other: join(base, "other"),
    repo: join(base, "repo"),
    home: join(base, "home"),
  };
  for (const dir of Object.values(dirs)) {
    mkdirSync(join(dir, "models"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: dir, env: gitEnv });
    writeFileSync(join(dir, "staged.txt"), "x\n");
    execFileSync("git", ["add", "staged.txt"], { cwd: dir, env: gitEnv });
  }
  setHomeForTests(() => dirs.home);
});
afterEach(() => {
  setHomeForTests();
  rmSync(base, { recursive: true, force: true });
});

/** Runs `command` under bash from the session folder; returns the repos that got a commit. */
function runInBash(command: string): string[] {
  spawnSync("bash", ["-c", command], {
    cwd: dirs.session,
    env: { ...gitEnv, HOME: dirs.home, OTHER: dirs.other },
    stdio: "ignore",
    timeout: 10_000,
  });
  return Object.values(dirs).filter((d) => commitCount(d) > 0);
}

// `$O` stands for a folder other than the session folder (a stand-in for `cd /tmp`),
// `$R` for the repository the agent meant, `$G` for git's full path. Each is pasted in
// single-quoted, so a temp folder whose path holds a space or a shell character stays one word.
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const fill = (cmd: string) =>
  cmd
    .replaceAll("$O", shellQuote(dirs.other))
    .replaceAll("$R", shellQuote(dirs.repo))
    .replaceAll("$G", shellQuote(gitPath));

const COMMITTING: string[] = [
  "git commit -m x",
  "cd $R && git commit -m x",
  "cd $R; git commit -m x",
  "git -C $R commit -m x",
  "cd ~ && git commit -m x",
  "cd -P $R && git commit -m x",
  "cd -- $R && git commit -m x",
  "cd missing-folder; git commit -m x",
  "cd models && cd .. && git commit -m x",
  "VAR=x git commit -m x",
  "env git commit -m x",
  "env -u FOO git commit -m x",
  "/usr/bin/env git commit -m x",
  "command git commit -m x",
  "$G commit -m x",
  "bash -c 'git commit -m x'",
  'bash -lc "cd $O && git commit -m x"',
  'sh -c "git commit -m x"',
  'eval "git commit -m x"',
  "eval git commit -m x",
  'eval "cd $O"; git commit -m x',
  'git commit -m "--dry-run"',
  "git commit -m--dry-run",
  "git commit --message --dry-run",
  "git commit --message=--dry-run",
  "git commit -am --porcelain",
  "git commit -F /dev/null --allow-empty-message",
  "(cd $O && echo done); git commit -m x",
  "false && cd $O; git commit -m x",
  "cd $O & git commit -m x",
  "cd $O | true; git commit -m x",
  "cd $O | git commit -m x",
  "cd $O || true; git commit -m x",
  "pushd $O && git commit -m x",
  "pushd $O >/dev/null; git commit -m x",
  "builtin cd $O && git commit -m x",
  "command cd $O && git commit -m x",
  "cd $O 2>&1 && git commit -m x",
  "{ cd $O; } && git commit -m x",
  "if true; then cd $O; fi; git commit -m x",
  "if false; then cd $O; fi; git commit -m x",
  "for d in x; do cd $O; done; git commit -m x",
  "case x in y) cd $O;; esac; git commit -m x",
  "f() { cd $O; }; git commit -m x",
  "cd $O && true || true; git commit -m x",
  "cd $R && cd $O\ngit commit -m x",
  "cd $R &&\\\n  git commit -m x",
  "cat >/dev/null <<EOF\ncd $O\nEOF\ngit commit -m x",
  "cat >/dev/null <<'EOF'\ncd $O\nEOF\ngit commit -m x",
  "cat >/dev/null <<-EOF\n\tcd $O\n\tEOF\ngit commit -m x",
  'git commit -m "$(cat <<\'EOF\'\nFix "quoted" thing (and paren\nEOF\n)"',
  "git commit -m x # cd $O",
  "echo \"$(cat <<'EOF'\nit's\nEOF\n)\"; git commit -m x",
];

// Commands the checkpoint claims to read exactly: bash commits nowhere, and the
// checkpoint must not ask.
const NOT_COMMITTING: string[] = [
  "git commit --dry-run -m x",
  "git commit -m x --porcelain",
  "git commit -qz -m x",
  'echo "git commit -m x"',
  "echo git commit",
  "git status",
  "cat >/dev/null <<EOF\ngit commit -m x\nEOF",
  "# git commit -m x",
  "true # ; git commit -m x",
];

// Commands whose result depends on the bash version. `cd ""` stays put in bash 5.2 and
// older, so the commit runs; in bash 5.3 it fails, so `&&` skips the commit. Either way the
// folder bash may commit in has to be read.
const VERSION_DEPENDENT: string[] = ['cd "$UNSET_VAR" && git commit -m x'];

describe.skipIf(!bash)("commit detection matches bash", () => {
  for (const template of VERSION_DEPENDENT) {
    it(`reads the folder bash may commit in: ${JSON.stringify(template)}`, () => {
      const command = fill(template);
      const read = new Set(commitDirectories(command, dirs.session).map(toplevel));
      expect(read).toContain(toplevel(dirs.session));
      for (const repo of runInBash(command)) expect(read).toContain(repo);
    });
  }

  for (const template of COMMITTING) {
    it(`reads the folder bash commits in: ${JSON.stringify(template)}`, () => {
      const command = fill(template);
      const candidates = commitDirectories(command, dirs.session);
      const committed = runInBash(command);
      expect(committed.length).toBeGreaterThan(0);
      const read = new Set(candidates.map(toplevel));
      for (const repo of committed) expect(read).toContain(repo);
    });
  }

  for (const template of NOT_COMMITTING) {
    it(`asks nothing where bash commits nothing: ${JSON.stringify(template)}`, () => {
      const command = fill(template);
      expect(runInBash(command)).toEqual([]);
      expect(commitDirectories(command, dirs.session)).toEqual([]);
    });
  }
});
