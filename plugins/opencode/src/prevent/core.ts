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
import { createHash } from "node:crypto";
import { isDbtModel, isDbtSchemaFile, extractTableName } from "./detect.ts";
import { findCommits, getStagedModels, type StagedModel } from "./commit.ts";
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

/** Map key for one tool call: call ids are unique only within a session. */
export function callKey(sessionID: string, callID: string): string {
  return `${sessionID}\0${callID}`;
}

/** Sets `key`, then drops the oldest entries until at most `cap` remain. */
export function remember<K, V>(map: Map<K, V>, key: K, value: V, cap: number = MAX_CALL_RECORDS): void {
  map.set(key, value);
  for (const k of map.keys()) {
    if (map.size <= cap) break;
    map.delete(k);
  }
}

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

/**
 * The commit checkpoint's question. The commit is paused only once, so the text says
 * git did not run and that the same command goes through once the user has answered.
 */
function commitPauseMessage(tables: string[], gapTables: string[], stagesFiles: boolean): string {
  const tableList = tables.join(", ");
  let questions = `Committing changes to ${tableList}. Run validation queries before committing? (yes / no)`;
  if (gapTables.length > 0) {
    questions +=
      `\n\nMonitor coverage: the impact assessment found no custom monitors ` +
      `on ${gapTables.join(", ")}. Generate monitor definitions before committing? (yes / no)`;
  }
  // Agents read a paused `git add ... && git commit` as having staged the files.
  const paused = stagesFiles
    ? "This command was paused once. Git did not run, so nothing was staged or committed."
    : "This commit was paused once. Git did not run.";
  const ask =
    gapTables.length > 0
      ? "Ask the user both questions above and wait for their answers."
      : "Ask the user the question above and wait for their answer.";
  const done =
    gapTables.length > 0
      ? "and any validation or monitors they asked for are done"
      : "and any validation they asked for is done";
  return (
    `${questions}\n\n${paused} ${ask} When the user has answered, ${done}, run the ` +
    "same commit command again. It will go through, because this pause happens once for " +
    "these staged changes. If the user doesn't want to commit, don't. Don't use another " +
    "command to get around this pause."
  );
}

export type Reminder = { text: string; gapTables: string[] };

export function createPrevent(readMarkers: MarkerReader) {
  // Per tool call (session + call id) that touches existing dbt models: those models
  // (path -> table name). Set before the gate runs, dropped when the gate blocks the
  // call, and taken by the post-edit hook. Idle isn't used for cleanup: OpenCode marks
  // a session idle on abort while the aborted tool can still finish and reach the
  // post-edit hook.
  const wasModelByCall = new Map<string, Map<string, string>>();

  async function gate(sessionID: string, callID: string, filePaths: string[]): Promise<void> {
    cleanupStaleCache();

    const key = callKey(sessionID, callID);
    // New models have no blast radius — let SKILL.md handle Workflow 1
    const tables = new Map<string, string>();
    for (const p of filePaths) {
      if (existsSync(p) && isDbtModel(p)) tables.set(p, extractTableName(p));
    }
    if (tables.size > 0) {
      remember(wasModelByCall, key, tables);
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

    /**
     * Post-edit tracking: records the tables a finished call changed and returns them
     * (those recorded by this call, in order). Never throws.
     */
    trackEdit(sessionID: string, callID: string, filePaths: string[]): string[] {
      const recorded: string[] = [];
      try {
        const key = callKey(sessionID, callID);
        const wasModel = wasModelByCall.get(key);
        wasModelByCall.delete(key);
        for (const filePath of filePaths) {
          const table = trackedTable(filePath, wasModel);
          if (table === null) continue;
          addEditedTable(sessionID, table);
          if (!recorded.includes(table)) recorded.push(table);
        }
      } catch {
        // Never block on error
      }
      return recorded;
    },

    /**
     * Carries a subagent's edits to the session that can ask about them: `tables` are
     * the ones the child's call just recorded. The child's assessment state is copied
     * as is, never downgrading the root, so the root can edit what the child assessed
     * without assessing again, and its commit checkpoint asks about verified tables.
     * A monitor gap the child found is marked on the root for the same question.
     */
    propagate(childID: string, rootID: string, tables: string[]): void {
      try {
        for (const table of tables) {
          addEditedTable(rootID, table);
          const state = getImpactCheckState(childID, table);
          const rootState = getImpactCheckState(rootID, table);
          if (state === "verified") {
            if (rootState !== "verified") markImpactCheckVerified(rootID, table);
          } else if (state === "injected" && rootState === null) {
            markImpactCheckInjected(rootID, table);
          }
          if (hasMonitorGap(childID, table) && !hasMonitorGap(rootID, table)) {
            markMonitorGap(rootID, table);
          }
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
     * Commit checkpoint: for a `git commit` run from `cwd`, throws a Prevent block that
     * asks about validation when a model the commit records had its assessment run. The
     * models are read in every folder the commit may run in, including files a `git add`
     * earlier in the command stages. It asks once per staged change in a session, so
     * retrying the same commit goes through, and changing a model's staged content asks
     * again. Never throws anything else.
     */
    async checkCommit(sessionID: string, command: string, cwd: string): Promise<void> {
      try {
        const { dirs, adds } = findCommits(command, cwd);
        const byRoot = new Map<string, StagedModel[]>();
        for (const dir of dirs) {
          const staged = await getStagedModels(dir, adds);
          if (staged && !byRoot.has(staged.root)) byRoot.set(staged.root, staged.models);
        }

        // Only prompt if impact assessment ran for at least one staged table
        const allModels = [...byRoot.values()].flat();
        const w4Tables = [...new Set(allModels.map((m) => m.table))].filter(
          (t) => getImpactCheckState(sessionID, t) === "verified"
        );
        if (w4Tables.length === 0) return;

        const byFirst = (a: readonly unknown[], b: readonly unknown[]) =>
          String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0;
        const eligible = [...byRoot]
          .map(([root, models]) => [
            root,
            models
              .filter((m) => w4Tables.includes(m.table))
              .map((m) => [m.path, m.blob])
              .sort(byFirst),
          ] as const)
          .filter(([, models]) => models.length > 0)
          .sort(byFirst);
        const digest = createHash("sha256").update(JSON.stringify(eligible)).digest("hex");
        cleanupStaleCache();
        if (!claimCommitCheckpoint(sessionID, digest)) return;

        const gapTables = w4Tables.filter((t) => hasMonitorGap(sessionID, t));
        for (const t of gapTables) clearMonitorGap(sessionID, t);
        // Thrown as a deny: the model sees this as the command's result.
        throw new Error(`${BLOCK_PREFIX} ${commitPauseMessage(w4Tables, gapTables, adds.length > 0)}`);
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
