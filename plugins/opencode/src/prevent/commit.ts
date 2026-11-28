/**
 * Commit-checkpoint plumbing: finds the directory a `git commit` in a shell command runs
 * in, and reads the dbt models staged there. Node APIs only, so it loads under OpenCode's
 * Node build too.
 */
import { existsSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { isDbtModel, extractTableName } from "./detect.ts";

/**
 * Runs git, feeding it `input`, and collects its stdout as it streams.
 *
 * The checkpoint runs before the user approves the shell call, in whatever repository
 * the command points at, so that repository's config is untrusted. Two vectors are
 * closed here for every call site: `core.fsmonitor` would run its command on `git diff`,
 * and a partial clone's lazy fetch of a missing object would use the repo's own transport
 * config (`core.sshCommand`, credential helpers). GIT_NO_LAZY_FETCH stops the fetch; older
 * git ignores it, so `protocol.allow=never` also refuses any transport, which the
 * checkpoint never needs. GIT_OPTIONAL_LOCKS=0 keeps these read-only commands from
 * refreshing the index.
 */
function runGit(args: string[], cwd: string, input?: string): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", ["-c", "core.fsmonitor=false", "-c", "protocol.allow=never", ...args], {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    child.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolvePromise(Buffer.concat(chunks));
      else reject(new Error(`git exited with ${code}`));
    });
    if (input !== undefined) child.stdin!.end(input);
  });
}

/** Contents of each blob, in order, from one `git cat-file --batch`. */
async function readBlobs(blobs: string[], root: string): Promise<Buffer[]> {
  if (blobs.length === 0) return [];
  const out = await runGit(["cat-file", "--batch"], root, blobs.join("\n") + "\n");
  const contents: Buffer[] = [];
  let at = 0;
  for (const blob of blobs) {
    const eol = out.indexOf(0x0a, at);
    const header = out.subarray(at, eol).toString("utf8").split(" ");
    if (eol === -1 || header[0] !== blob || header[1] !== "blob") throw new Error(`cat-file: no blob ${blob}`);
    const size = Number(header[2]);
    contents.push(out.subarray(eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return contents;
}

export type StagedModel = { path: string; table: string; blob: string };

/**
 * The dbt models staged in the repository that contains `cwd`, with the staged blob of
 * each. Each file is classified from its staged content, not the working copy, so the
 * answer matches what `git commit` records; a staged deletion from the content being
 * deleted. Git names staged files from the repository root, so they are resolved there
 * rather than against `cwd`. null when `cwd` isn't in a repository or git fails.
 */
export async function getStagedModels(cwd: string): Promise<{ root: string; models: StagedModel[] } | null> {
  try {
    // Only the line ending is git's; a folder name may end in a space.
    const root = (await runGit(["rev-parse", "--show-toplevel"], cwd)).toString("utf8").replace(/\r?\n$/, "");
    if (!root) return null;
    // -z: NUL-separated ":<modes> <old blob> <new blob> <status>" and path fields.
    const fields = (await runGit(["diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames"], root))
      .toString("utf8")
      .split("\0");
    const entries: Array<{ path: string; blob: string; content: string }> = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [, , oldBlob, newBlob, status] = fields[i].split(" ");
      const path = fields[i + 1];
      if (!path || extname(path).toLowerCase() !== ".sql") continue;
      entries.push({ path, blob: newBlob, content: status === "D" ? oldBlob : newBlob });
    }
    const contents = await readBlobs(
      entries.map((e) => e.content),
      root
    );
    const models: StagedModel[] = [];
    entries.forEach((entry, i) => {
      const fullPath = join(root, entry.path);
      if (isDbtModel(fullPath, contents[i].toString("utf8"))) {
        models.push({ path: entry.path, table: extractTableName(fullPath), blob: entry.blob });
      }
    });
    return { root, models };
  } catch {
    return null;
  }
}

/**
 * Splits a shell command into simple commands (at unquoted `;`, `&`, `|`, newlines and
 * parentheses) of unquoted words. Quoted text stays inside its word, so a commit named
 * in a string or a commit message isn't a command. `$(...)` and backticks aren't
 * looked into.
 */
export function shellCommands(command: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      const stop = close === -1 ? command.length : close;
      word = (word ?? "") + command.slice(i + 1, stop);
      i = stop;
    } else if (c === '"') {
      word ??= "";
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === "\\" && i + 1 < command.length) i++;
        word += command[i];
      }
    } else if (c === "\\" && i + 1 < command.length) {
      word = (word ?? "") + command[++i];
    } else if (";&|\n()".includes(c)) {
      endCommand();
    } else if (c === " " || c === "\t" || c === "\r") {
      endWord();
    } else {
      word = (word ?? "") + c;
    }
  }
  endCommand();
  return commands;
}

// git options that take their value as the next word
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
// Words that can come before a command: wrappers and shell keywords
const PREFIX_COMMANDS = new Set([
  "env", "command", "exec", "time", "nohup",
  "if", "then", "else", "elif", "while", "until", "do", "!", "{",
]);
// `git commit` options that only preview the commit
const DRY_RUN_OPTIONS = new Set(["--dry-run", "--short", "--long", "--porcelain", "-z", "--null"]);
// `cd` options; the target is the word after them
const CD_OPTIONS = new Set(["-P", "-L", "-e", "-@"]);

let home: () => string = homedir;
/** Test hook: Bun caches os.homedir(), so tests point `~` somewhere else through this. */
export function setHomeForTests(fn?: () => string): void {
  home = fn ?? homedir;
}

/**
 * The folder a `cd` / `git -C` target names when run from `from`, or null when it can't
 * be known statically: the shell would expand a variable or substitution we don't see, or
 * the folder doesn't exist (the `cd` would fail and the shell would stay where it was).
 */
function resolveTarget(from: string, target: string): string | null {
  if (target.includes("$") || target.includes("`")) return null;
  const expanded = target === "~" ? home() : target.startsWith("~/") ? join(home(), target.slice(2)) : target;
  const dir = resolve(from, expanded);
  try {
    return existsSync(dir) && statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/**
 * The directory a `git commit` in `command` runs in, starting from `cwd`, or null when
 * the command doesn't run `git commit`, or only previews it (`--dry-run` and the options
 * that imply it). Follows a `cd` before it and `git -C`; a target that can't be resolved
 * leaves the directory where it was.
 */
export function commitDirectory(command: string, cwd: string): string | null {
  let dir = cwd;
  for (const words of shellCommands(command)) {
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || PREFIX_COMMANDS.has(words[i]))) i++;
    const name = words[i];
    if (name === "cd") {
      let j = i + 1;
      while (CD_OPTIONS.has(words[j])) j++;
      if (words[j] === "--") j++;
      // Bare `cd` goes home; `cd -` goes back to a folder we don't track.
      const target = words[j] === undefined ? home() : words[j] === "-" ? null : resolveTarget(dir, words[j]);
      if (target !== null) dir = target;
      continue;
    }
    if (name === undefined || basename(name) !== "git") continue;
    let gitDir = dir;
    for (i++; i < words.length; i++) {
      const w = words[i];
      if (w === "-C" && words[i + 1] !== undefined) gitDir = resolveTarget(gitDir, words[++i]) ?? gitDir;
      else if (GIT_OPTIONS_WITH_VALUE.has(w)) i++;
      else if (!w.startsWith("-")) break;
    }
    if (words[i] === "commit" && !words.slice(i + 1).some((w) => DRY_RUN_OPTIONS.has(w))) return gitDir;
  }
  return null;
}
