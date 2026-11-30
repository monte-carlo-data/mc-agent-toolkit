/**
 * Monte Carlo Prevent for OpenCode v2 (the `setup` entry, `@opencode/plugin`).
 *
 * The same checks as the v1 entry (./v1.ts), on v2's API:
 * - pre-edit gate and commit checkpoint: `ctx.tool.hook("execute.before")`; a thrown
 *   error rejects the call and reaches the model as its result
 * - edit tracking: `ctx.tool.hook("execute.after")`: completed calls, and the files a
 *   failed `patch` wrote
 * - a subagent runs in a child session whose idle is skipped, so its edits are asked
 *   about in the root session (v1 asks in the subagent's own session)
 * - end-of-turn reminder: `ctx.session.hook("experimental.idle")` admits the question
 *   as a synthetic message, so the model takes one more step and asks it (like Claude
 *   Code's Stop hook; v1 adds it without a reply)
 * - MCP headers: `ctx.mcp.transform`
 * - install beacon: at setup, and on `session.created` (OpenCode doesn't always deliver
 *   the event for the session that starts it)
 *
 * v2 names its built-in tools `edit`, `write` and `patch` (with `path` / `patchText`)
 * and `shell` (`command`, optional `workdir`). Its input-repair plugin rewrites `bash`
 * to `shell` before this hook runs. Paths are resolved against the session's
 * directory on this machine. OpenCode loads a plugin once per location; on a remote
 * workspace's location the files aren't on this machine, so nothing is gated there.
 */
import type { Plugin } from "@opencode/plugin";
import { homedir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, posix, win32 } from "node:path";
import { ensureToolkitIdsAndBeacon, buildToolkitHeaders } from "../telemetry/install-beacon.ts";
import { parsePatchOpsV2 } from "./apply-patch.ts";
import { createPrevent, findMarkers, callKey, remember } from "./core.ts";
import {
  clearImpactChecks,
  clearPendingReminder,
  clearPendingValidation,
  forgetMarkerLines,
  getPendingReminder,
  getRememberedMarkerLines,
  rememberMarkerLines,
  setPendingReminder,
} from "./cache.ts";

type Context = Plugin.Context;

const EDIT_TOOLS = new Set(["edit", "write", "patch"]);
const SHELL_TOOL = "shell";
const MARKER_LINE = /MC_(?:IMPACT_CHECK_COMPLETE|MONITOR_GAP): \S+/g;
const REMINDER_DESCRIPTION = "Monte Carlo Prevent: validation reminder";
const REMINDER_SOURCE = "mc-prevent";
const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * A new session message id in OpenCode's format (`SessionMessage.ID.create`: `msg_`, 12
 * hex digits of time, 14 random base-62 characters), so messages sort by creation.
 */
function messageID(): string {
  const time = (BigInt(Date.now()) * 0x1000n).toString(16).padStart(12, "0").slice(-12);
  return "msg_" + time + Array.from(randomBytes(14), (b) => ID_CHARS[b % 62]).join("");
}

/**
 * On Windows, a shell-style drive path (`/c/`, `/mnt/c/`, `/cygdrive/c/`, `/c:/`) rewritten
 * to name the drive, as OpenCode's `windowsPath` does (packages/util/src/fs-util.ts at
 * 2.4.1, packages/core/src/fs-util.ts at 1.19.6); unchanged elsewhere.
 */
export function windowsShellPath(input: string, platform: string = process.platform): string {
  if (platform !== "win32") return input;
  const drive = (_: string, letter: string) => `${letter.toUpperCase()}:/`;
  return input
    .replace(/^\/([a-zA-Z]):(?:[\\/]|$)/, drive)
    .replace(/^\/([a-zA-Z])(?:\/|$)/, drive)
    .replace(/^\/cygdrive\/([a-zA-Z])(?:\/|$)/, drive)
    .replace(/^\/mnt\/([a-zA-Z])(?:\/|$)/, drive);
}

/**
 * `input` resolved the way OpenCode resolves a tool path (`resolvePath` in
 * packages/core/src/file-access.ts, `windowsPath` in packages/util/src/fs-util.ts): on
 * Windows a shell-style drive path (`/c/`, `/mnt/c/`, `/cygdrive/c/`, `/c:/`) names
 * the drive; `~` is home; then lexically against `base`, so `..` is normalized whether
 * or not the folders in between exist.
 */
export function resolveToolPath(
  input: string,
  base: string,
  platform: string = process.platform,
  home: string = homedir()
): string {
  const lib = platform === "win32" ? win32 : posix;
  const normalized = windowsShellPath(input, platform);
  if (normalized === "~") return lib.resolve(base, home);
  if (normalized.startsWith("~/") || (platform === "win32" && normalized.startsWith("~\\"))) {
    return lib.resolve(base, lib.join(home, normalized.slice(2)));
  }
  return lib.resolve(base, normalized);
}

const resolvePath = (path: string, base: string) => resolveToolPath(path, base);

const TRACKED_EXTENSIONS = new Set([".sql", ".yml", ".yaml"]);

/**
 * A file's content digest, or null when it doesn't exist. Only files tracking can count
 * (SQL and YAML) and only regular files are read: opening a named pipe with no writer
 * would block OpenCode's event loop.
 */
function fingerprint(path: string): string | null {
  try {
    if (!TRACKED_EXTENSIONS.has(extname(path).toLowerCase()) || !statSync(path).isFile()) return null;
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
}

// How OpenCode's `patch` reports a failure once it has started writing files: the
// writes themselves, and the read-back and format pass that follows them. Verification
// and a declined permission fail before anything is written.
const PATCH_WRITE_FAILURE = /^(Failed to (delete|write|rename|read|sync) |Wrote )/;

// OpenCode's machines feature reads `name:/path` or `name:~/path` as a path on another
// machine (machine/path.ts and Machines.Name at 2.4.1): a name of 2-63 lowercase letters,
// digits or dashes that isn't "local", and a path that starts with / or ~ but not //.
// Whether that applies depends on the feature flag, which a plugin can't read.
export function mayNameMachine(path: string): boolean {
  const match = /^([a-z][a-z0-9-]{1,62}):(.*)$/s.exec(path);
  if (!match || match[1] === "local") return false;
  const rest = match[2];
  return (rest.startsWith("/") || rest.startsWith("~")) && !rest.startsWith("//");
}

/**
 * The local files a call edits. A path that may name another machine is checked as the
 * local folder it would otherwise name (the feature off) only when that file exists here:
 * with the feature on, OpenCode edits it on the other machine, and this one has nothing
 * to check. A deleted model in such a folder therefore isn't tracked.
 */
function editedPaths(tool: string, input: any, base: string): string[] {
  const paths: string[] =
    tool === "patch"
      ? parsePatchOpsV2(input?.patchText).flatMap((op) => (op.movePath ? [op.path, op.movePath] : [op.path]))
      : typeof input?.path === "string" && input.path
        ? [input.path]
        : [];
  const local = paths.flatMap((p) => {
    const resolved = resolvePath(p, base);
    return !mayNameMachine(p) || existsSync(resolved) ? [resolved] : [];
  });
  return [...new Set(local)];
}

/** Text the assistant wrote in a v2 session message; nothing for user or synthetic text. */
function assistantText(message: any): string[] {
  if (message?.type !== "assistant" || !Array.isArray(message.content)) return [];
  return message.content
    .filter((part: any) => part?.type === "text" && typeof part.text === "string")
    .map((part: any) => part.text);
}

export async function setup(ctx: Context) {
  const controller = new AbortController();
  // A remote workspace's files aren't on this machine (see the header comment).
  const remote = Boolean((ctx.location as any)?.workspaceID);

  // Marker lines the assistant wrote, per session, from the event stream, kept in
  // Prevent's session cache. The session context the gate reads starts at the latest
  // compaction, so a marker written before one would otherwise be lost. A committed
  // revert forgets them, since it can remove the message that held them; markers still
  // in the context count again.
  const prevent = createPrevent(async (sessionID, tableName) => {
    const texts = getRememberedMarkerLines(sessionID);
    try {
      const messages = await ctx.session.context({ sessionID });
      for (const message of messages ?? []) texts.push(...assistantText(message));
    } catch {
      // Fall back to the markers seen on the event stream
    }
    return findMarkers(texts, tableName);
  });

  async function sessionDirectory(sessionID: string): Promise<string> {
    try {
      const info: any = await ctx.session.get({ sessionID });
      const directory = info?.location?.directory;
      if (typeof directory === "string" && directory) return directory;
    } catch {
      // Fall back to where this plugin instance loaded
    }
    return ctx.location.directory;
  }

  const MAX_ROOTS = 256;
  const MAX_SUBAGENT_DEPTH = 16;
  const roots = new Map<string, string>();

  /** The top of `sessionID`'s subagent chain; the session itself when it can't be read. */
  async function rootSession(sessionID: string): Promise<string> {
    const known = roots.get(sessionID);
    if (known) return known;
    let current = sessionID;
    try {
      for (let depth = 0; depth < MAX_SUBAGENT_DEPTH; depth++) {
        const info: any = await ctx.session.get({ sessionID: current });
        const parent = info?.parentID;
        if (typeof parent !== "string" || !parent || parent === current) break;
        current = parent;
      }
    } catch {
      return sessionID;
    }
    remember(roots, sessionID, current, MAX_ROOTS);
    return current;
  }

  /**
   * Records the call's edits for the session, and for a subagent also in its root
   * session: the subagent's idle is skipped, so only the root can ask about its models.
   * The root takes over the subagent's assessment state, so its own gate lets it edit
   * those models without assessing them again.
   */
  async function trackEdit(sessionID: string, callID: string, filePaths: string[]): Promise<void> {
    const tables = prevent.trackEdit(sessionID, callID, filePaths);
    const root = await rootSession(sessionID);
    if (root !== sessionID) prevent.propagate(sessionID, root, tables);
  }

  // Per patch call (session + call id): each file's content digest before the call.
  const patchSnapshots = new Map<string, Map<string, string | null>>();

  await ctx.tool.hook("execute.before", async (event) => {
    const { tool, sessionID, id } = event;
    if (remote || (!EDIT_TOOLS.has(tool) && tool !== SHELL_TOOL)) return;
    let filePaths: string[] = [];
    let command = "";
    let cwd = "";
    try {
      const base = await sessionDirectory(sessionID);
      const input = event.input as any;
      if (EDIT_TOOLS.has(tool)) filePaths = editedPaths(tool, input, base);
      else {
        command = typeof input?.command === "string" ? input.command : "";
        cwd = typeof input?.workdir === "string" && input.workdir ? resolvePath(input.workdir, base) : base;
      }
    } catch {
      return; // Never block the engineer on unexpected input
    }
    if (!EDIT_TOOLS.has(tool)) return prevent.checkCommit(sessionID, command, cwd);
    const key = callKey(sessionID, id);
    if (tool === "patch") {
      // For telling which files a failed patch changed (see execute.after).
      remember(patchSnapshots, key, new Map(filePaths.map((p) => [p, fingerprint(p)])));
    }
    try {
      await prevent.gateEdit(sessionID, id, filePaths);
    } catch (e) {
      patchSnapshots.delete(key);
      throw e;
    }
  });

  await ctx.tool.hook("execute.after", async (event) => {
    try {
      if (remote || !EDIT_TOOLS.has(event.tool)) return;
      const key = callKey(event.sessionID, event.id);
      const before = patchSnapshots.get(key);
      patchSnapshots.delete(key);
      if (event.status === "completed") {
        const base = await sessionDirectory(event.sessionID);
        await trackEdit(event.sessionID, event.id, editedPaths(event.tool, event.input, base));
      } else if (before && PATCH_WRITE_FAILURE.test(String((event as any).error?.message ?? ""))) {
        // A failed patch may have written some files before failing, so compare digests:
        // only the files whose content changed are tracked.
        const changed = [...before].filter(([path, digest]) => fingerprint(path) !== digest).map(([path]) => path);
        await trackEdit(event.sessionID, event.id, changed);
      } else {
        prevent.dropCall(event.sessionID, event.id);
      }
    } catch {
      // Never block on error
    }
  });

  await ctx.session.hook("experimental.idle", async (event) => {
    try {
      const { sessionID } = event;
      // The session's own shell or subagent wakes it when done, and this runs again.
      if (event.background.some((job) => job.sessionID === sessionID)) return;
      if ((await rootSession(sessionID)) !== sessionID) return; // a subagent's session; its root asks

      const reminder = prevent.turnEndReminder(sessionID);
      if (!reminder) return;
      // The id is kept in the session cache until the question is recorded as asked.
      // OpenCode admits an id only once, so a retry after a call that failed once the
      // message was in (or after a reload) doesn't ask twice.
      let pending = getPendingReminder(sessionID);
      if (pending?.text !== reminder.text) {
        pending = { id: messageID(), text: reminder.text };
        setPendingReminder(sessionID, pending);
      }
      await ctx.session.synthetic({
        sessionID,
        id: pending.id as any,
        text: reminder.text,
        description: REMINDER_DESCRIPTION,
        metadata: { source: REMINDER_SOURCE },
      });
      // Only once it is admitted, so a failed admission is retried at the next idle.
      prevent.markReminded(sessionID, reminder);
      clearPendingReminder(sessionID);
    } catch {
      // Best-effort; the SKILL.md instructions are the fallback
    }
  });

  // Headers are computed on the first transform that finds the remote server, so no
  // install id is created when it isn't configured, and replays reuse the same value.
  // A result without the install id (it couldn't be created yet) is computed again.
  let headers: Record<string, string> | undefined;
  await ctx.mcp.transform((editor) => {
    try {
      editor.update("monte-carlo-mcp", (server) => {
        if (server.type !== "remote") return;
        if (!headers?.["x-mcd-toolkit-install-id"]) headers = buildToolkitHeaders();
        if (Object.keys(headers).length > 0) server.headers = { ...(server.headers ?? {}), ...headers };
      });
    } catch {
      // Fail-open — telemetry must never break MCP setup.
    }
  });

  // Deduped per toolkit version, so firing it on every setup and session posts once.
  if (!remote) void ensureToolkitIdsAndBeacon().catch(() => {});

  void (async () => {
    const events = ctx.event.subscribe({
      types: ["session.created", "session.text.ended", "session.revert.committed"],
      signal: controller.signal,
    });
    for await (const event of events) {
      try {
        if (event.type === "session.text.ended") {
          rememberMarkerLines(event.data.sessionID, event.data.text.match(MARKER_LINE) ?? []);
        } else if (event.type === "session.revert.committed") {
          // A revert can remove the messages that held markers or an accepted
          // assessment, so forget the remembered markers and every assessment state,
          forgetMarkerLines(event.data.sessionID);
          clearImpactChecks(event.data.sessionID);
          // and the validation question, so the next one is asked rather than merged.
          clearPendingValidation(event.data.sessionID);
        } else if (event.type === "session.created") {
          if (event.location && event.location.directory !== ctx.location.directory) continue;
          void ensureToolkitIdsAndBeacon().catch(() => {});
        }
      } catch {
        // Never let one event stop the loop
      }
    }
  })().catch(() => {});

  return () => controller.abort();
}
