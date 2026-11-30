/**
 * Commit-checkpoint plumbing: finds the folders a `git commit` in a shell command may run
 * in, and reads the dbt models the commit would record there. Node APIs only, so it loads
 * under OpenCode's Node build too.
 */
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { isDbtModel, extractTableName } from "./detect.ts";

const limits = { timeoutMs: 10_000, maxBlobBytes: 1024 * 1024 };

/** Test hook: shorter git time limit and smaller file size limit. No argument restores both. */
export function setGitLimitsForTests(overrides: Partial<typeof limits> = {}): void {
  limits.timeoutMs = overrides.timeoutMs ?? 10_000;
  limits.maxBlobBytes = overrides.maxBlobBytes ?? 1024 * 1024;
}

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
 * refreshing the index. The user waits on this before seeing the command, so a git call
 * that runs past the time limit is killed and counts as a failure.
 */
function runGit(args: string[], cwd: string, input?: string): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", ["-c", "core.fsmonitor=false", "-c", "protocol.allow=never", ...args], {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("git timed out"));
    }, limits.timeoutMs);
    const chunks: Buffer[] = [];
    child.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise(Buffer.concat(chunks));
      else reject(new Error(`git exited with ${code}`));
    });
    // A child killed before reading its input would otherwise raise EPIPE here.
    child.stdin?.on("error", () => {});
    if (input !== undefined) child.stdin!.end(input);
  });
}

/**
 * Contents of each blob, in order, or null for a blob over the size limit, which is
 * never read. Throws when a blob is missing.
 */
async function readBlobs(blobs: string[], root: string): Promise<Array<Buffer | null>> {
  if (blobs.length === 0) return [];
  const sizes = (await runGit(["cat-file", "--batch-check"], root, blobs.join("\n") + "\n"))
    .toString("utf8")
    .split("\n")
    .slice(0, blobs.length)
    .map((line, i) => {
      const [name, type, size] = line.split(" ");
      if (name !== blobs[i] || type !== "blob") throw new Error(`cat-file: no blob ${blobs[i]}`);
      return Number(size);
    });
  const small = [...new Set(blobs.filter((_, i) => sizes[i] <= limits.maxBlobBytes))];
  const read = new Map<string, Buffer>();
  if (small.length > 0) {
    const out = await runGit(["cat-file", "--batch"], root, small.join("\n") + "\n");
    let at = 0;
    for (const blob of small) {
      const eol = out.indexOf(0x0a, at);
      const header = out.subarray(at, eol).toString("utf8").split(" ");
      if (eol === -1 || header[0] !== blob || header[1] !== "blob") throw new Error(`cat-file: no blob ${blob}`);
      const size = Number(header[2]);
      read.set(blob, out.subarray(eol + 1, eol + 1 + size));
      at = eol + 1 + size + 1;
    }
  }
  return blobs.map((b) => read.get(b) ?? null);
}

/** Splits NUL-separated git output, dropping the empty field after the last NUL. */
function nulFields(out: Buffer): string[] {
  const fields = out.toString("utf8").split("\0");
  if (fields[fields.length - 1] === "") fields.pop();
  return fields;
}

// isDbtModel decides from the folder when the content holds a dbt pattern. Content too
// large to read is given one, so a big file in a model folder counts as a model: asking
// once too often beats committing a model unasked.
const ASSUME_DBT_CONTENT = "{{ ref(";

export type StagedModel = { path: string; table: string; blob: string };

/**
 * Files a `git add` (or `git commit -a` / `git commit <paths>`) earlier in the same
 * command stages, before the commit: `pathspecs` as given, run from `cwd`; none means
 * the whole tree. `untracked` is false for the forms that stage only tracked files.
 */
export type GitAdd = { cwd: string; pathspecs: string[]; untracked: boolean };

/** Where each candidate file's content comes from: a git blob or the working copy. */
type Entry = { path: string; blob: string; fromBlob?: string; fromFile?: string };

const NO_BLOB = "0".repeat(40);

/**
 * The .sql files `adds` would stage in the repository at `root`, as entries read from
 * the working copy (or, for a deleted tracked file, from the index). A file whose
 * working copy matches the index changes nothing and is left out. Hashing skips the
 * repository's filters, which would run its configured commands; a filtered file may
 * then look changed and ask once too often.
 */
async function addedEntries(root: string, adds: GitAdd[]): Promise<Entry[]> {
  const tracked = new Map<string, string>(); // path -> index blob
  const untracked = new Set<string>();
  for (const add of adds) {
    let cwd: string;
    try {
      cwd = realpathSync(add.cwd);
    } catch {
      continue;
    }
    if (cwd !== root && !cwd.startsWith(root + sep)) continue;
    // A whole-tree add stages the whole tree even from a subfolder.
    const from = add.pathspecs.length === 0 ? root : cwd;
    const spec = ["--", ...add.pathspecs];
    const staged = nulFields(await runGit(["ls-files", "-s", "-z", "--full-name", ...spec], from));
    for (const field of staged) {
      const tab = field.indexOf("\t");
      tracked.set(field.slice(tab + 1), field.split(" ")[1]);
    }
    if (add.untracked) {
      const others = await runGit(["ls-files", "-o", "--exclude-standard", "-z", "--full-name", ...spec], from);
      for (const path of nulFields(others)) untracked.add(path);
    }
  }
  const paths = [...new Set([...tracked.keys(), ...untracked])].filter((p) => extname(p).toLowerCase() === ".sql");
  const onDisk: string[] = [];
  const entries: Entry[] = [];
  for (const path of paths) {
    let isFile = false;
    let exists = true;
    try {
      const st = lstatSync(join(root, path));
      isFile = st.isFile();
    } catch {
      exists = false;
    }
    if (isFile) onDisk.push(path);
    else if (!exists && tracked.has(path)) entries.push({ path, blob: NO_BLOB, fromBlob: tracked.get(path) });
  }
  if (onDisk.length > 0) {
    const hashes = (await runGit(["hash-object", "--no-filters", "--stdin-paths"], root, onDisk.join("\n") + "\n"))
      .toString("utf8")
      .split("\n");
    onDisk.forEach((path, i) => {
      if (hashes[i] && hashes[i] !== tracked.get(path)) entries.push({ path, blob: hashes[i], fromFile: join(root, path) });
    });
  }
  return entries;
}

/**
 * The dbt models a commit run in `cwd` would record, with the blob of each: the staged
 * models, plus what `adds` stages first. A staged file is classified from its staged
 * content, not the working copy, so the answer matches what `git commit` records; a
 * staged deletion from the content being deleted. A file over the size limit is
 * classified by its folder alone. Git names files from the repository root, so they are
 * resolved there rather than against `cwd`. null when `cwd` isn't in a repository or
 * git fails.
 */
export async function getStagedModels(
  cwd: string,
  adds: GitAdd[] = []
): Promise<{ root: string; models: StagedModel[] } | null> {
  try {
    // Only the line ending is git's; a folder name may end in a space.
    const root = (await runGit(["rev-parse", "--show-toplevel"], cwd)).toString("utf8").replace(/\r?\n$/, "");
    if (!root) return null;
    // -z: NUL-separated ":<modes> <old blob> <new blob> <status>" and path fields.
    const fields = (await runGit(["diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames"], root))
      .toString("utf8")
      .split("\0");
    const entries = new Map<string, Entry>();
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [, , oldBlob, newBlob, status] = fields[i].split(" ");
      const path = fields[i + 1];
      if (!path || extname(path).toLowerCase() !== ".sql") continue;
      entries.set(path, { path, blob: newBlob, fromBlob: status === "D" ? oldBlob : newBlob });
    }
    for (const entry of await addedEntries(root, adds)) entries.set(entry.path, entry);

    const list = [...entries.values()];
    const fromGit = list.filter((e) => e.fromBlob !== undefined);
    const blobContents = await readBlobs(
      fromGit.map((e) => e.fromBlob!),
      root
    );
    const content = new Map<Entry, string>();
    fromGit.forEach((e, i) => content.set(e, blobContents[i]?.toString("utf8") ?? ASSUME_DBT_CONTENT));
    for (const e of list) {
      if (e.fromFile === undefined) continue;
      content.set(e, statSync(e.fromFile).size > limits.maxBlobBytes ? ASSUME_DBT_CONTENT : readFileSync(e.fromFile, "utf8"));
    }

    const models: StagedModel[] = [];
    for (const entry of list) {
      const fullPath = join(root, entry.path);
      if (isDbtModel(fullPath, content.get(entry))) {
        models.push({ path: entry.path, table: extractTableName(fullPath), blob: entry.blob });
      }
    }
    return { root, models };
  } catch {
    return null;
  }
}

// --- Reading the shell command ---

type Token = { word: string } | { op: string };

const OPERATORS = ["&&", "||", ";;", ";", "&", "|", "(", ")", "\n"];
// Redirections, whose target word is dropped: `2>&1`, `>/dev/null`, `<<<text`
const REDIRECT = /^(?:<<<|\d*(?:>>|>\||>&|<&|<>|>|<)|&>>|&>)/;
const HEREDOC = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|()<>]+))/;

/** Index just past the closing `quote`, or the end of `s` when there is none. */
function skipPast(s: string, i: number, quote: string): number {
  for (; i < s.length; i++) {
    if (s[i] === "\\" && quote !== "'") i++;
    else if (s[i] === quote) return i + 1;
  }
  return s.length;
}

/** Index just past the end of a heredoc body that starts at `i`. */
function skipHeredocBody(s: string, i: number, delimiter: string, stripTabs: boolean): number {
  while (i < s.length) {
    const end = s.indexOf("\n", i);
    const line = s.slice(i, end === -1 ? s.length : end);
    i = end === -1 ? s.length : end + 1;
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
  }
  return i;
}

/**
 * `i` is just past `$(`. Index just past the matching `)`, skipping quotes, nested
 * substitutions and heredoc bodies, whose lines may hold unbalanced quotes or parentheses.
 */
function skipSubstitution(s: string, i: number): number {
  let depth = 1;
  const pending: Array<[string, boolean]> = [];
  while (i < s.length) {
    const c = s[i];
    let heredoc: RegExpMatchArray | null;
    if (c === "\\") i += 2;
    else if (c === "'" || c === "`") i = skipPast(s, i + 1, c);
    else if (c === '"') i = skipDoubleQuoted(s, i + 1);
    else if (c === "<" && !s.startsWith("<<<", i) && (heredoc = s.slice(i).match(HEREDOC))) {
      pending.push([heredoc[2] ?? heredoc[3] ?? heredoc[4], heredoc[1] === "-"]);
      i += heredoc[0].length;
    } else if (c === "\n" && pending.length > 0) {
      i++;
      for (const [delimiter, stripTabs] of pending.splice(0)) i = skipHeredocBody(s, i, delimiter, stripTabs);
    } else if (c === "(") {
      depth++;
      i++;
    } else if (c === ")") {
      i++;
      if (--depth === 0) return i;
    } else i++;
  }
  return s.length;
}

/** `i` is just past an opening `"`. Index just past the closing one. */
function skipDoubleQuoted(s: string, i: number): number {
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") i += 2;
    else if (c === '"') return i + 1;
    else if (c === "`") i = skipPast(s, i + 1, "`");
    else if (s.startsWith("$(", i)) i = skipSubstitution(s, i + 2);
    else i++;
  }
  return s.length;
}

/** One word from `i`, with quotes removed; `$(...)` and backticks are kept as written. */
function readWord(s: string, i: number): [string, number] {
  let word = "";
  while (i < s.length && !" \t\r\n;&|()<>".includes(s[i])) {
    const c = s[i];
    if (c === "\\") {
      if (s[i + 1] !== "\n") word += s[i + 1] ?? "";
      i += 2;
    } else if (c === "'") {
      const end = skipPast(s, i + 1, "'");
      word += s.slice(i + 1, end - 1);
      i = end;
    } else if (c === '"') {
      const end = skipDoubleQuoted(s, i + 1);
      word += s.slice(i + 1, end - 1).replace(/\\([$`"\\])/g, "$1");
      i = end;
    } else if (c === "`" || s.startsWith("$(", i)) {
      const end = c === "`" ? skipPast(s, i + 1, "`") : skipSubstitution(s, i + 2);
      word += s.slice(i, end);
      i = end;
    } else {
      word += c;
      i++;
    }
  }
  return [word, i];
}

/**
 * Splits a shell command into words and control operators. Quoted text stays inside its
 * word, so a commit named in a string or a commit message isn't a command. Comments,
 * redirections and heredoc bodies are dropped: none of them runs a command.
 */
export function lex(s: string): Token[] {
  const tokens: Token[] = [];
  const pending: Array<[string, boolean]> = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === " " || c === "\t" || c === "\r") {
      i++;
    } else if (c === "\\" && s[i + 1] === "\n") {
      i += 2;
    } else if (c === "#") {
      const end = s.indexOf("\n", i);
      i = end === -1 ? s.length : end;
    } else if (c === "\n") {
      tokens.push({ op: "\n" });
      i++;
      for (const [delimiter, stripTabs] of pending.splice(0)) i = skipHeredocBody(s, i, delimiter, stripTabs);
    } else {
      const heredoc = s.startsWith("<<<", i) ? null : s.slice(i).match(HEREDOC);
      const redirect = s.slice(i).match(REDIRECT);
      const op = OPERATORS.find((o) => s.startsWith(o, i));
      if (heredoc) {
        pending.push([heredoc[2] ?? heredoc[3] ?? heredoc[4], heredoc[1] === "-"]);
        i += heredoc[0].length;
      } else if (redirect) {
        i += redirect[0].length;
        while (s[i] === " " || s[i] === "\t") i++;
        i = readWord(s, i)[1];
      } else if (op) {
        tokens.push({ op });
        i += op.length;
      } else {
        const [word, next] = readWord(s, i);
        tokens.push({ word });
        i = next;
      }
    }
  }
  return tokens;
}

// git options that take their value as the next word
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
// `git commit` options that take a value, as the next word unless given with `=`
const COMMIT_VALUE_OPTIONS = [
  "--message", "--file", "--reuse-message", "--reedit-message", "--fixup", "--squash",
  "--author", "--date", "--template", "--cleanup", "--trailer",
];
// Short `git commit` options that take a value: the rest of the word, or the next word
const COMMIT_VALUE_SHORT = "mFcCt";
// Short `git commit` options whose value can only be attached (`-uno`, `-Skeyid`)
const COMMIT_OPTIONAL_SHORT = "uS";
// `git commit` options that only preview the commit
const DRY_RUN_OPTIONS = new Set(["--dry-run", "--short", "--long", "--porcelain", "--null"]);
// Words that can come before a command: wrappers and shell keywords
const WRAPPERS = new Set(["env", "command", "builtin", "exec", "time", "nohup"]);
// Wrapper options that take a value as the next word
const WRAPPER_OPTIONS_WITH_VALUE = new Set(["-u", "-C", "-S", "-P", "-a", "--unset", "--chdir", "--split-string"]);
const KEYWORDS = new Set(["then", "else", "elif", "do", "!", "if", "while", "until", "{"]);
// Compound commands whose body may or may not run: a `cd` in it only adds a folder
const OPENERS = new Set(["if", "while", "until", "for", "select", "case", "{"]);
const CLOSERS = new Set(["fi", "done", "esac", "}"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
// `bash -c 'bash -c ...'` nests no deeper than this
const MAX_DEPTH = 4;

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

/** Each folder in `dirs` moved by `target`; one it can't resolve stays where it was. */
function moveAll(dirs: Set<string>, target: string | null): Set<string> {
  return new Set([...dirs].map((d) => (target === null ? d : resolveTarget(d, target) ?? d)));
}

const union = (...sets: Set<string>[]) => new Set(sets.flatMap((s) => [...s]));

/** Whether `git commit <args>` records a commit, and what it stages on the way. */
function parseCommit(args: string[]): { dryRun: boolean; all: boolean; pathspecs: string[] } {
  let dryRun = false;
  let all = false;
  const pathspecs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      pathspecs.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      if (DRY_RUN_OPTIONS.has(a)) dryRun = true;
      else if (a === "--all" || a.startsWith("--pathspec-from-file")) all = true;
      // git accepts any unambiguous prefix of a long option
      else if (!a.includes("=") && a.length > 2 && COMMIT_VALUE_OPTIONS.some((o) => o.startsWith(a))) i++;
    } else if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        if (COMMIT_VALUE_SHORT.includes(a[j])) {
          if (j === a.length - 1) i++;
          break;
        }
        if (COMMIT_OPTIONAL_SHORT.includes(a[j])) break;
        if (a[j] === "z") dryRun = true;
        if (a[j] === "a") all = true;
      }
    } else {
      pathspecs.push(a);
    }
  }
  return { dryRun, all, pathspecs };
}

/** What `git add <args>` stages, run from `cwd`, or null when it stages nothing. */
function parseAdd(args: string[], cwd: string): GitAdd | null {
  let all = false;
  let update = false;
  const pathspecs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      pathspecs.push(...args.slice(i + 1));
      break;
    }
    if (a === "--all" || a === "--no-ignore-removal" || a.startsWith("--pathspec-from-file")) all = true;
    else if (["--update", "--patch", "--interactive", "--edit"].includes(a)) update = true;
    else if (a.startsWith("--")) continue;
    else if (a.startsWith("-") && a.length > 1) {
      if (a.includes("A")) all = true;
      if (/[upie]/.test(a)) update = true;
    } else pathspecs.push(a);
  }
  if (pathspecs.length === 0 && !all && !update) return null;
  return { cwd, pathspecs, untracked: !update || all };
}

type Found = { dirs: Set<string>; adds: GitAdd[]; addsBefore: GitAdd[] };

/**
 * Runs one simple command against the folders the shell may be in. Records a commit or
 * add in `found`; returns the folders after it when it changes them (a `cd`, an `eval`).
 */
function runSimple(words: string[], dirs: Set<string>, found: Found, depth: number): Set<string> | null {
  let here = dirs;
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || KEYWORDS.has(w)) {
      i++;
    } else if (WRAPPERS.has(basename(w))) {
      for (i++; i < words.length && words[i].startsWith("-") && words[i] !== "-"; i++) {
        const opt = words[i];
        if (opt === "-C" || opt === "--chdir") here = moveAll(here, words[i + 1] ?? null);
        else if (opt.startsWith("--chdir=")) here = moveAll(here, opt.slice("--chdir=".length));
        if (WRAPPER_OPTIONS_WITH_VALUE.has(opt)) i++;
      }
    } else break;
  }
  const name = words[i];
  if (name === undefined) return null;
  const args = words.slice(i + 1);

  if (name === "cd" || name === "pushd") {
    let j = 0;
    while (args[j] !== undefined && /^-[PLe@n]+$/.test(args[j])) {
      if (name === "pushd" && args[j].includes("n")) return null; // -n: no change of folder
      j++;
    }
    if (args[j] === "--") j++;
    const target = args[j];
    // Bare `cd` goes home; `cd -`, bare `pushd` and `pushd +N` go to folders we don't track.
    if (target === undefined) return name === "cd" ? moveAll(here, home()) : null;
    if (target === "-" || /^[+-]\d+$/.test(target)) return null;
    return moveAll(here, target);
  }
  if (name === "eval" && depth < MAX_DEPTH) {
    return walk(args.join(" "), here, found, depth + 1);
  }
  if (SHELLS.has(basename(name)) && depth < MAX_DEPTH) {
    let dashC = false;
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (a === "--rcfile" || a === "--init-file") j++;
      else if (/^[-+][A-Za-z]+$/.test(a)) {
        if (a.includes("c")) dashC = true;
        if (/[oO]$/.test(a)) j++;
      } else if (!a.startsWith("--")) {
        // The child shell's own `cd` doesn't move this one.
        if (dashC) walk(a, here, found, depth + 1);
        break;
      }
    }
    return null;
  }
  if (basename(name) !== "git") return null;

  let gitDirs = here;
  let j = 0;
  for (; j < args.length; j++) {
    const a = args[j];
    if (a === "-C" && args[j + 1] !== undefined) gitDirs = moveAll(gitDirs, args[++j]);
    else if (GIT_OPTIONS_WITH_VALUE.has(a)) j++;
    else if (!a.startsWith("-")) break;
  }
  const sub = args[j];
  const subArgs = args.slice(j + 1);
  if (sub === "add") {
    for (const dir of gitDirs) {
      const add = parseAdd(subArgs, dir);
      if (add) found.adds.push(add);
    }
  } else if (sub === "commit") {
    const commit = parseCommit(subArgs);
    if (commit.dryRun) return null;
    for (const dir of gitDirs) {
      found.dirs.add(dir);
      if (commit.all || commit.pathspecs.length > 0) {
        found.adds.push({ cwd: dir, pathspecs: commit.pathspecs, untracked: false });
      }
    }
    found.addsBefore = [...found.adds];
  }
  return null;
}

/**
 * Walks `command` from the folders in `start`, recording commits in `found`, and returns
 * the folders the shell may be in at the end.
 *
 * A `cd` moves every folder the shell may be in. Where it may or may not have run (after
 * a command joined by `&&` that may fail, around `||` and `|`, inside an `if` or a loop
 * or a `{ }` group, in a backgrounded list), the folders from before it stay candidates
 * too. A `( )` subshell's `cd` is dropped when it closes. Reading a commit in a folder it doesn't run in only asks once
 * too often; missing the folder it runs in commits unasked.
 */
function walk(command: string, start: Set<string>, found: Found, depth: number): Set<string> {
  let dirs = new Set(start);
  let listStart = dirs; // folders when this `&&`/`||` list began
  let listCertain = true; // every command so far in the list ran
  let cmdStart = dirs;
  let conditional = 0; // depth of compound commands that may not run
  const subshells: Array<{ dirs: Set<string>; listStart: Set<string>; listCertain: boolean }> = [];
  let words: string[] = [];
  let lastWasCd = false;

  const runWords = () => {
    if (words.length === 0) return;
    const first = words[0];
    if (OPENERS.has(first)) conditional++;
    if (CLOSERS.has(first)) conditional = Math.max(0, conditional - 1);
    cmdStart = dirs;
    const after = runSimple(words, dirs, found, depth);
    lastWasCd = after !== null;
    if (after !== null) dirs = after;
    words = [];
  };
  const endList = (background: boolean) => {
    if (background || !listCertain || conditional > 0) dirs = union(listStart, dirs);
    listStart = dirs;
    listCertain = true;
  };

  for (const token of lex(command)) {
    if ("word" in token) {
      words.push(token.word);
      continue;
    }
    runWords();
    switch (token.op) {
      case "&&":
        if (!lastWasCd) listCertain = false;
        break;
      case "||":
      case "|":
        listCertain = false;
        dirs = union(listStart, cmdStart, dirs);
        break;
      case "&":
        endList(true);
        break;
      case "(":
        subshells.push({ dirs, listStart, listCertain });
        listStart = dirs;
        listCertain = true;
        break;
      case ")": {
        endList(false);
        const outer = subshells.pop();
        // A subshell's `cd` never reaches the shell around it.
        if (outer) {
          dirs = outer.dirs;
          listStart = outer.listStart;
          listCertain = outer.listCertain;
        }
        break;
      }
      default: // ; ;; and newline
        endList(false);
    }
    lastWasCd = false;
  }
  runWords();
  endList(false);
  return dirs;
}

/**
 * The `git commit`s in `command`, starting from `cwd`: every folder one may run in, and
 * the files a `git add` (or `commit -a` / `commit <paths>`) before it stages. No folders
 * when the command runs no commit, or only previews one (`--dry-run` and the options that
 * imply it). Looks into `bash -c` / `sh -c` strings and `eval`.
 */
export function findCommits(command: string, cwd: string): { dirs: string[]; adds: GitAdd[] } {
  const found: Found = { dirs: new Set(), adds: [], addsBefore: [] };
  walk(command, new Set([cwd]), found, 0);
  return { dirs: [...found.dirs], adds: found.addsBefore };
}

/** The folders a `git commit` in `command` may run in; see findCommits. */
export function commitDirectories(command: string, cwd: string): string[] {
  return findCommits(command, cwd).dirs;
}
