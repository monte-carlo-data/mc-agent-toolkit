/**
 * Monte Carlo Prevent decisions shared by the OpenCode v1 and v2 entries.
 *
 * Each entry turns its host's hook events into file paths and session ids and calls
 * these functions; the gate and the commit checkpoint reject a tool call by throwing
 * a `Monte Carlo Prevent:` error, which both hosts return to the model as the call's
 * result. Nothing here depends on OpenCode types or on the Bun runtime, so it loads
 * under OpenCode's Node build too.
 */
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, extname, join, resolve } from "node:path";
import { isDbtModel, isDbtSchemaFile, extractTableName } from "./detect.ts";
import {
  cleanupStaleCache,
  getImpactCheckState,
  markImpactCheckInjected,
  markImpactCheckVerified,
  getImpactCheckAgeSeconds,
  hasMonitorGap,
  markMonitorGap,
  clearMonitorGap,
  addEditedTable,
  getEditedTables,
  getPendingValidationTables,
  moveToPendingValidation,
  claimCommitCheckpoint,
} from "./cache.ts";

const GRACE_PERIOD_SECONDS = 120;
const BLOCK_PREFIX = "Monte Carlo Prevent:";

// A call that passes the gate but fails, is denied or is aborted never reaches the
// post-edit hook, so its record lingers. The records are capped by count, not age,
// because a call can wait on OpenCode's edit-permission prompt for any length of time.
export const MAX_CALL_RECORDS = 500;

export type Markers = { impactCheck: boolean; monitorGap: boolean };

/** Reads the session's completion markers for one table. Must not throw. */
export type MarkerReader = (sessionID: string, tableName: string) => Promise<Markers>;

/** True for the errors the gate and checkpoint throw on purpose. */
export function isPreventBlock(e: unknown): e is Error {
  return e instanceof Error && e.message.startsWith(BLOCK_PREFIX);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Which markers for `tableName` appear in any of `texts`. */
export function findMarkers(texts: Iterable<string>, tableName: string): Markers {
  const escaped = escapeRegExp(tableName);
  const icPattern = new RegExp(`MC_IMPACT_CHECK_COMPLETE: ${escaped}\\b`);
  const mgPattern = new RegExp(`MC_MONITOR_GAP: ${escaped}\\b`);
  const found = { impactCheck: false, monitorGap: false };
  for (const text of texts) {
    if (typeof text !== "string") continue;
    if (icPattern.test(text)) found.impactCheck = true;
    if (mgPattern.test(text)) found.monitorGap = true;
  }
  return found;
}

/**
 * The table an edited file counts toward in the validation prompt, or null if none.
 * `wasModel` maps the paths that were existing dbt models just before this call ran to
 * their table names: a file that is now gone (deleted or moved away), or whose new
 * content no longer looks like a model, can't be classified any more.
 */
function trackedTable(filePath: string, wasModel: Map<string, string> | undefined): string | null {
  if (isDbtSchemaFile(filePath)) return extractTableName(filePath);
  if (existsSync(filePath) && isDbtModel(filePath)) return extractTableName(filePath);
  return wasModel?.get(filePath) ?? null;
}

function editBlockMessage(tableName: string): string {
  const hookTriggeredNote =
    "This assessment is hook-triggered — only emit MC_IMPACT_CHECK_COMPLETE " +
    "markers for tables whose lineage and monitor coverage were fetched " +
    "directly via Monte Carlo tools. Write the completion marker only once the " +
    "edit is going ahead (if you ask the user whether to proceed, only after they " +
    "say yes), on its own line in your visible reply text (not only in your " +
    "reasoning, and not inside a tool call), in the form " +
    "`MC_IMPACT_CHECK_COMPLETE: <table>`, replacing <table> with the bare table " +
    `name ${tableName}. In that same message, re-read the file, then retry the ` +
    "edit in a later step, not in the same batch. If an edit is denied after you " +
    "wrote the marker, check that the marker line is in your reply text, not only " +
    "in your reasoning, before retrying.";

  const workflowOrderNote =
    "If Workflow 1 (asset-health pre-fetch) has not yet run for this table " +
    "this session, run it first: load the `monte-carlo-asset-health` skill via " +
    "the Skill tool (its full name may carry a plugin prefix, e.g. " +
    "`mc-agent-toolkit:monte-carlo-asset-health`) to gather lineage / alerts " +
    "/ monitors as data for the impact assessment. Read W1's report as data " +
    "and do NOT relay it to the engineer — only surface a disambiguation " +
    "prompt (if asset-health asks which match to use) or a one-line " +
    "stop-the-world warning (active critical alerts, severe staleness). " +
    "Then run Workflow 2 (change impact assessment), reusing the asset-health " +
    "data rather than re-fetching. Workflow 2 is the user-facing artifact. " +
    "If Workflow 1 already ran for this table, skip directly to Workflow 2.";

  if (tableName.startsWith("macro:")) {
    const macroName = tableName.slice("macro:".length);
    return (
      `${BLOCK_PREFIX} this macro (${macroName}) is inlined into ` +
      `models at compile time — changes here affect every model that calls it. ` +
      `Identify which models use this macro, then run the change impact ` +
      `assessment for the affected models before editing this file. ` +
      workflowOrderNote +
      " " +
      hookTriggeredNote
    );
  }
  return (
    `${BLOCK_PREFIX} run the change impact assessment ` +
    `for ${tableName} before editing this file. Present the full ` +
    `impact report and synthesis step, then ask the user whether to proceed before retrying the edit. ` +
    workflowOrderNote +
    " " +
    hookTriggeredNote
  );
}

/** Runs a command, feeding it `input`, and collects its stdout as it streams. */
function run(cmd: string, args: string[], cwd: string, input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    child.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`${cmd} exited with ${code}`));
    });
    if (input !== undefined) child.stdin!.end(input);
  });
}

/** Contents of each blob, in order, from one `git cat-file --batch`. */
async function readBlobs(blobs: string[], root: string): Promise<Buffer[]> {
  if (blobs.length === 0) return [];
  const out = await run("git", ["cat-file", "--batch"], root, blobs.join("\n") + "\n");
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
    const root = (await run("git", ["rev-parse", "--show-toplevel"], cwd)).toString("utf8").replace(/\r?\n$/, "");
    if (!root) return null;
    // -z: NUL-separated ":<modes> <old blob> <new blob> <status>" and path fields.
    const fields = (await run("git", ["diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames"], root))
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
function shellCommands(command: string): string[][] {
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

/**
 * The directory a `git commit` in `command` runs in, starting from `cwd`, or null when
 * the command doesn't run `git commit`, or only previews it (`--dry-run` and the options
 * that imply it). Follows a `cd` before it and `git -C`.
 */
export function commitDirectory(command: string, cwd: string): string | null {
  let dir = cwd;
  for (const words of shellCommands(command)) {
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || PREFIX_COMMANDS.has(words[i]))) i++;
    const name = words[i];
    if (name === "cd" && words[i + 1]) {
      dir = resolve(dir, words[i + 1]);
      continue;
    }
    if (name === undefined || basename(name) !== "git") continue;
    let gitDir = dir;
    for (i++; i < words.length; i++) {
      const w = words[i];
      if (w === "-C" && words[i + 1] !== undefined) gitDir = resolve(gitDir, words[++i]);
      else if (GIT_OPTIONS_WITH_VALUE.has(w)) i++;
      else if (!w.startsWith("-")) break;
    }
    if (words[i] === "commit" && !words.slice(i + 1).some((w) => DRY_RUN_OPTIONS.has(w))) return gitDir;
  }
  return null;
}

export type Reminder = { text: string; gapTables: string[] };

export function createPrevent(readMarkers: MarkerReader) {
  // Per tool call (session + call id) that touches existing dbt models: those models
  // (path -> table name). Set before the gate runs, dropped when the gate blocks the
  // call, and taken by the post-edit hook. Idle isn't used for cleanup: OpenCode marks
  // a session idle on abort while the aborted tool can still finish and reach the
  // post-edit hook.
  const wasModelByCall = new Map<string, Map<string, string>>();
  const callKey = (sessionID: string, callID: string) => `${sessionID}\0${callID}`;

  async function gate(sessionID: string, callID: string, filePaths: string[]): Promise<void> {
    cleanupStaleCache();

    const key = callKey(sessionID, callID);
    // New models have no blast radius — let SKILL.md handle Workflow 1
    const tables = new Map<string, string>();
    for (const p of filePaths) {
      if (existsSync(p) && isDbtModel(p)) tables.set(p, extractTableName(p));
    }
    if (tables.size > 0) {
      wasModelByCall.set(key, tables);
      for (const k of wasModelByCall.keys()) {
        if (wasModelByCall.size <= MAX_CALL_RECORDS) break;
        wasModelByCall.delete(k);
      }
    }
    // Check each file in the tool call (a patch may touch several)
    for (const tableName of tables.values()) {
      const state = getImpactCheckState(sessionID, tableName);

      if (state === "verified") continue;

      if (state === "injected" || state === null) {
        // Injected: check for the completion marker. Absent: the assessment may have
        // been run voluntarily before any edit.
        const markers = await readMarkers(sessionID, tableName);
        if (markers.monitorGap && !hasMonitorGap(sessionID, tableName)) {
          markMonitorGap(sessionID, tableName);
        }
        if (markers.impactCheck) {
          markImpactCheckVerified(sessionID, tableName);
          continue;
        }
        if (state === "injected") {
          // Not completed — block without re-injecting if within grace period
          const age = getImpactCheckAgeSeconds(sessionID, tableName);
          if (age < GRACE_PERIOD_SECONDS) {
            throw new Error(
              `${BLOCK_PREFIX} the impact assessment for ${tableName} ` +
                `has not completed yet. If you already wrote the completion marker, ` +
                `check that it is on its own line in your visible reply text, not only ` +
                `in your reasoning or a tool call; otherwise complete the assessment ` +
                `before editing this file.`
            );
          }
          // Grace period expired — re-inject below
        }
      }

      // Block the edit until impact assessment runs
      markImpactCheckInjected(sessionID, tableName);
      throw new Error(editBlockMessage(tableName));
    }
  }

  return {
    /**
     * Pre-edit gate: throws a Prevent block for the first existing dbt model in
     * `filePaths` whose impact assessment hasn't completed. Any other error is
     * swallowed — the gate never blocks the engineer by accident.
     */
    async gateEdit(sessionID: string, callID: string, filePaths: string[]): Promise<void> {
      try {
        await gate(sessionID, callID, filePaths);
      } catch (e) {
        if (isPreventBlock(e)) {
          // A blocked call never runs, so it has nothing to track.
          wasModelByCall.delete(callKey(sessionID, callID));
          throw e;
        }
      }
    },

    /** Post-edit tracking: records the tables a finished call changed. Never throws. */
    trackEdit(sessionID: string, callID: string, filePaths: string[]): void {
      try {
        const key = callKey(sessionID, callID);
        const wasModel = wasModelByCall.get(key);
        wasModelByCall.delete(key);
        for (const filePath of filePaths) {
          const table = trackedTable(filePath, wasModel);
          if (table !== null) addEditedTable(sessionID, table);
        }
      } catch {
        // Never block on error
      }
    },

    /** Forgets a call the host won't report as finished. */
    dropCall(sessionID: string, callID: string): void {
      wasModelByCall.delete(callKey(sessionID, callID));
    },

    /**
     * Commit checkpoint: for a `git commit` run in `cwd`, throws a Prevent block that
     * asks about validation when a staged model's assessment ran. It asks once per
     * staged change in a session, so retrying the same commit goes through, and
     * changing a model's staged content asks again. Never throws anything else.
     */
    async checkCommit(sessionID: string, command: string, cwd: string): Promise<void> {
      try {
        const repoDir = commitDirectory(command, cwd);
        if (repoDir === null) return;
        const staged = await getStagedModels(repoDir);
        if (!staged || staged.models.length === 0) return;

        // Only prompt if impact assessment ran for at least one staged table
        const w4Tables = [...new Set(staged.models.map((m) => m.table))].filter(
          (t) => getImpactCheckState(sessionID, t) === "verified"
        );
        if (w4Tables.length === 0) return;

        const eligible = staged.models
          .filter((m) => w4Tables.includes(m.table))
          .map((m) => [m.path, m.blob])
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        const digest = createHash("sha256").update(JSON.stringify([staged.root, eligible])).digest("hex");
        cleanupStaleCache();
        if (!claimCommitCheckpoint(sessionID, digest)) return;

        const tableList = w4Tables.join(", ");
        const gapTables = w4Tables.filter((t) => hasMonitorGap(sessionID, t));

        let message = `Committing changes to ${tableList}. Run validation queries before committing? (yes / no)`;

        if (gapTables.length > 0) {
          const gapList = gapTables.join(", ");
          message +=
            `\n\nMonitor coverage: the impact assessment found no custom monitors ` +
            `on ${gapList}. Generate monitor definitions before committing? (yes / no)`;
          for (const t of gapTables) {
            clearMonitorGap(sessionID, t);
          }
        }

        // Inject context by throwing — the LLM will see this message and can
        // present it to the user before retrying the commit.
        throw new Error(`${BLOCK_PREFIX} ${message}`);
      } catch (e) {
        if (isPreventBlock(e)) throw e;
      }
    },

    /**
     * The end-of-turn validation question for `sessionID`, or null when there is
     * nothing to ask. When the question was already asked this session, new edits are
     * merged into it silently and null is returned. The caller delivers the text and
     * then calls `markReminded`.
     */
    turnEndReminder(sessionID: string): Reminder | null {
      const tables = getEditedTables(sessionID);
      if (tables.length === 0) return null;

      // If validation was already prompted, silently merge new edits
      if (getPendingValidationTables(sessionID).length > 0) {
        moveToPendingValidation(sessionID);
        return null;
      }

      // Only prompt if impact assessment was triggered for at least one table
      const w4Tables = tables.filter((t) => {
        const state = getImpactCheckState(sessionID, t);
        return state === "injected" || state === "verified";
      });
      if (w4Tables.length === 0) return null;

      const gapTables = tables.filter((t) => hasMonitorGap(sessionID, t));

      const tableList = tables.join(", ");
      const count = tables.length;
      let text =
        `You've changed ${count} dbt model(s): ${tableList}. ` +
        `Would you like to run validation queries to verify these changes behaved as intended?\n\n` +
        `> Yes: generate and run queries for all changed models\n` +
        `> No: use /mc-validate anytime to validate changes`;

      if (gapTables.length > 0) {
        const gapList = gapTables.join(", ");
        text +=
          `\n\nMonitor coverage: the impact assessment found no custom monitors ` +
          `on ${gapList}. Would you like to generate monitor definitions?\n\n` +
          `> Yes: suggest monitors for the new or changed logic\n` +
          `> No: skip for now`;
      }
      return { text, gapTables };
    },

    /** Records that the reminder was delivered, so the next idle doesn't repeat it. */
    markReminded(sessionID: string, reminder: Reminder): void {
      for (const t of reminder.gapTables) clearMonitorGap(sessionID, t);
      moveToPendingValidation(sessionID);
    },
  };
}

export type Prevent = ReturnType<typeof createPrevent>;
