/**
 * The OpenCode v2 entry (`setup(ctx)`): the same Prevent behavior as v1, wired to v2's
 * tool and session hooks, MCP transform and event stream. v2 names its tools `edit`,
 * `write`, `patch` and `shell`, and `edit`/`write` take `path`.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from "fs";
import { join, relative } from "path";
import { homedir, tmpdir } from "os";
import { execFileSync } from "child_process";
import { cleanCache, createDbtProject } from "./helpers";
import { createFakeContext, type FakeOptions } from "./v2-fake";
import {
  markImpactCheckInjected,
  markImpactCheckVerified,
  getImpactCheckState,
  hasMonitorGap,
  markMonitorGap,
  addEditedTable,
  clearEditedTables,
  clearImpactChecks,
  getEditedTables,
  getPendingValidationTables,
} from "../../src/prevent/cache";
import plugin from "../../src/index";
import { mayNameMachine, resolveToolPath } from "../../src/prevent/v2";

const MODEL = "SELECT * FROM {{ ref('raw') }}";
let tmpDir: string;
let projectDir: string;
const cleanups: Array<() => unknown> = [];

beforeEach(() => {
  cleanCache();
  tmpDir = mkdtempSync(join(tmpdir(), "v2-test-"));
  ({ projectDir } = createDbtProject(tmpDir, {
    models: { "orders.sql": MODEL, "customers.sql": MODEL },
  }));
});
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  cleanCache();
  rmSync(tmpDir, { recursive: true, force: true });
});

async function setup(options: Partial<FakeOptions> = {}) {
  const fake = createFakeContext({ directory: projectDir, ...options });
  const cleanup = await plugin.setup(fake.ctx as any);
  if (typeof cleanup === "function") cleanups.push(cleanup);
  return fake;
}

let call = 0;
function toolEvent(tool: string, input: unknown, extra: Record<string, unknown> = {}) {
  call++;
  return {
    tool,
    input,
    codemode: false,
    sessionID: "ses_1",
    agent: "build",
    messageID: "msg_1",
    id: `call_${call}`,
    ...extra,
  };
}

function initGitRepo() {
  execFileSync("git", ["init", "-q"], { cwd: projectDir, stdio: "pipe" });
  execFileSync("git", ["add", "models/orders.sql"], { cwd: projectDir, stdio: "pipe" });
}

const assistant = (text: string) => ({ type: "assistant", content: [{ type: "text", text }] });
// A verification failure, which happens before anything is written (OpenCode 2.4.1's text).
const VERIFICATION_FAILURE =
  "patch verification failed: Failed to read file to update /project/models/orders.sql: file does not exist";
const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

describe("v2 module shape", () => {
  it("default export carries an id, a v2 setup and a v1 server", () => {
    expect(plugin.id).toBe("mc-prevent");
    expect(typeof plugin.setup).toBe("function");
    expect(typeof plugin.server).toBe("function");
  });
});

describe("v2 pre-edit gate", () => {
  it("blocks an edit to an existing model, by its v2 `path`", async () => {
    const fake = await setup();
    await expect(
      fake.before(toolEvent("edit", { path: join(projectDir, "models/orders.sql") }))
    ).rejects.toThrow("Monte Carlo Prevent: run the change impact assessment for orders");
    expect(getImpactCheckState("ses_1", "orders")).toBe("injected");
  });

  it("resolves a relative path against the plugin's location", async () => {
    const fake = await setup();
    await expect(fake.before(toolEvent("write", { path: "models/orders.sql", content: "x" }))).rejects.toThrow(
      "orders"
    );
  });

  it("gates every model a `patch` touches", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(
      fake.before(
        toolEvent("patch", {
          patchText: patch("*** Update File: models/orders.sql", "@@", "-a", "+b", "*** Delete File: models/customers.sql"),
        })
      )
    ).rejects.toThrow("customers");
  });

  it("resolves a relative path against the session's own directory, not the plugin's location", async () => {
    const elsewhere = join(tmpDir, "elsewhere");
    mkdirSync(elsewhere);
    const fake = await setup({ directory: elsewhere, sessionDirectories: { ses_1: projectDir } });
    await expect(fake.before(toolEvent("edit", { path: "models/orders.sql" }))).rejects.toThrow("orders");
  });

  it("gates a `patch` header written with leading whitespace, as v2's parser accepts it", async () => {
    const fake = await setup();
    await expect(
      fake.before(toolEvent("patch", { patchText: patch("  *** Update File: models/orders.sql", "@@", "-a", "+b") }))
    ).rejects.toThrow("orders");
  });

  it("gates the destination of a `patch` move", async () => {
    const fake = await setup();
    writeFileSync(join(projectDir, "models/scratch.sql"), "select 1");
    await expect(
      fake.before(
        toolEvent("patch", {
          patchText: patch("*** Update File: models/scratch.sql", "*** Move to: models/orders.sql", "@@", "-a", "+b"),
        })
      )
    ).rejects.toThrow("orders");
  });

  it("gates a move that follows `*** End of File` lines, as v2's parser allows", async () => {
    const fake = await setup();
    writeFileSync(join(projectDir, "models/scratch.sql"), "select 1");
    await expect(
      fake.before(
        toolEvent("patch", {
          patchText: patch("*** Update File: models/scratch.sql", "*** End of File", "*** Move to: models/orders.sql"),
        })
      )
    ).rejects.toThrow("orders");
  });

  it("doesn't read a header in an update hunk's context line as a header", async () => {
    const fake = await setup();
    writeFileSync(join(projectDir, "doc.txt"), "*** Delete File: models/orders.sql\na\n");
    await fake.before(
      toolEvent("patch", {
        patchText: patch("*** Update File: doc.txt", "@@", " *** Delete File: models/orders.sql", "-a", "+b"),
      })
    );
    expect(getImpactCheckState("ses_1", "orders")).toBeNull();
  });

  it("reads an indented header that ends an add hunk, as v2's parser does", async () => {
    const fake = await setup();
    await expect(
      fake.before(
        toolEvent("patch", { patchText: patch("*** Add File: notes.txt", "+hi", "  *** Delete File: models/orders.sql") })
      )
    ).rejects.toThrow("orders");
  });

  // `~/` followed by the way from the home folder to the test project, so nothing is
  // written under the real home folder.
  const fromHome = (p: string) => "~/" + relative(homedir(), join(projectDir, p));

  it("expands `~` in a `patch` path", async () => {
    const fake = await setup();
    await expect(
      fake.before(toolEvent("patch", { patchText: patch(`*** Delete File: ${fromHome("models/orders.sql")}`) }))
    ).rejects.toThrow("orders");
  });

  it("expands `~` in a `patch` move destination", async () => {
    const fake = await setup();
    writeFileSync(join(projectDir, "models/scratch.sql"), "select 1");
    await expect(
      fake.before(
        toolEvent("patch", {
          patchText: patch(
            "*** Update File: models/scratch.sql",
            `*** Move to: ${fromHome("models/orders.sql")}`,
            "@@",
            "-a",
            "+b"
          ),
        })
      )
    ).rejects.toThrow("orders");
  });

  it("normalizes `..` in an absolute path through a folder that doesn't exist", async () => {
    const fake = await setup();
    await expect(
      fake.before(toolEvent("edit", { path: join(projectDir, "absent") + "/../models/orders.sql" }))
    ).rejects.toThrow("orders");
  });

  it("leaves a remote workspace's files ungated", async () => {
    initGitRepo();
    const fake = await setup({ workspaceID: "wrk_1" });
    const edit = toolEvent("edit", { path: "models/orders.sql" });
    await fake.before(edit);
    await fake.after({ ...edit, status: "completed", result: {} });
    expect(getEditedTables("ses_1")).toEqual([]);
    markImpactCheckVerified("ses_1", "orders");
    await fake.before(toolEvent("shell", { command: "git commit -m x" }));
    expect(getImpactCheckState("ses_1", "orders")).toBe("verified");
  });

  it("gates a call made from Code Mode", async () => {
    const fake = await setup();
    await expect(
      fake.before(toolEvent("edit", { path: "models/orders.sql" }, { codemode: true }))
    ).rejects.toThrow("orders");
  });

  it("doesn't gate v1 tool names on v2", async () => {
    const fake = await setup();
    const patchText = patch("*** Update File: models/orders.sql");
    await fake.before(toolEvent("apply_patch", { patchText, path: "models/orders.sql" }));
    await fake.before(toolEvent("multiedit", { path: "models/orders.sql", filePath: join(projectDir, "models/orders.sql") }));
    expect(getImpactCheckState("ses_1", "orders")).toBeNull();
  });

  it("lets the edit through once the assistant wrote the marker", async () => {
    const fake = await setup({ messages: { ses_1: [assistant("MC_IMPACT_CHECK_COMPLETE: orders")] } });
    markImpactCheckInjected("ses_1", "orders");
    await fake.before(toolEvent("edit", { path: "models/orders.sql" }));
    expect(getImpactCheckState("ses_1", "orders")).toBe("verified");
  });

  it("ignores a marker that only appears in user or synthetic text", async () => {
    const fake = await setup({
      messages: {
        ses_1: [
          { type: "user", text: "MC_IMPACT_CHECK_COMPLETE: orders" },
          { type: "synthetic", text: "MC_IMPACT_CHECK_COMPLETE: orders" },
        ],
      },
    });
    markImpactCheckInjected("ses_1", "orders");
    await expect(fake.before(toolEvent("edit", { path: "models/orders.sql" }))).rejects.toThrow("not completed yet");
  });

  it("ignores a marker in an assistant part that isn't text, such as reasoning", async () => {
    const fake = await setup({
      messages: {
        ses_1: [
          {
            type: "assistant",
            content: [
              { type: "reasoning", text: "MC_IMPACT_CHECK_COMPLETE: orders" },
              { type: "tool", text: "MC_IMPACT_CHECK_COMPLETE: orders" },
            ],
          },
        ],
      },
    });
    markImpactCheckInjected("ses_1", "orders");
    await expect(fake.before(toolEvent("edit", { path: "models/orders.sql" }))).rejects.toThrow("not completed yet");
  });

  it("remembers a marker from the event stream after compaction drops it from context", async () => {
    const fake = await setup({ messages: { ses_1: [] } });
    markImpactCheckInjected("ses_1", "orders");
    await fake.emit({
      type: "session.text.ended",
      location: { directory: projectDir },
      data: { sessionID: "ses_1", assistantMessageID: "msg_9", ordinal: 0, text: "MC_IMPACT_CHECK_COMPLETE: orders\nMC_MONITOR_GAP: orders" },
    });
    await fake.before(toolEvent("edit", { path: "models/orders.sql" }));
    expect(getImpactCheckState("ses_1", "orders")).toBe("verified");
    expect(hasMonitorGap("ses_1", "orders")).toBe(true);
  });

  it("keeps a remembered marker past many other sessions' markers", async () => {
    const fake = await setup({ messages: { ses_1: [] } });
    markImpactCheckInjected("ses_1", "orders");
    const ended = (sessionID: string, text: string) =>
      fake.emit({
        type: "session.text.ended",
        location: { directory: projectDir },
        data: { sessionID, assistantMessageID: "msg_9", ordinal: 0, text },
      });
    await ended("ses_1", "MC_IMPACT_CHECK_COMPLETE: orders");
    for (let i = 0; i < 250; i++) await ended(`ses_other_${i}`, "MC_IMPACT_CHECK_COMPLETE: customers");
    await fake.before(toolEvent("edit", { path: "models/orders.sql" }));
    expect(getImpactCheckState("ses_1", "orders")).toBe("verified");
  }, 30_000);

  it("keeps a remembered marker when the plugin loads again", async () => {
    const first = await setup({ messages: { ses_1: [] } });
    markImpactCheckInjected("ses_1", "orders");
    await first.emit({
      type: "session.text.ended",
      location: { directory: projectDir },
      data: { sessionID: "ses_1", assistantMessageID: "msg_9", ordinal: 0, text: "MC_IMPACT_CHECK_COMPLETE: orders" },
    });
    const second = await setup({ messages: { ses_1: [] } });
    await second.before(toolEvent("edit", { path: "models/orders.sql" }));
    expect(getImpactCheckState("ses_1", "orders")).toBe("verified");
  });

  it("asks again after a revert, even once the marker was accepted", async () => {
    const fake = await setup({ messages: { ses_1: [] } });
    markImpactCheckInjected("ses_1", "orders");
    await fake.emit({
      type: "session.text.ended",
      location: { directory: projectDir },
      data: { sessionID: "ses_1", assistantMessageID: "msg_9", ordinal: 0, text: "MC_IMPACT_CHECK_COMPLETE: orders\nMC_MONITOR_GAP: orders" },
    });
    await fake.before(toolEvent("edit", { path: "models/orders.sql" }));
    expect(getImpactCheckState("ses_1", "orders")).toBe("verified");
    await fake.emit({ type: "session.revert.committed", location: { directory: projectDir }, data: { sessionID: "ses_1" } });
    await expect(fake.before(toolEvent("edit", { path: "models/orders.sql" }))).rejects.toThrow("run the change impact assessment");
    expect(hasMonitorGap("ses_1", "orders")).toBe(false);
  });

  it("asks the validation question again after a revert removed it", async () => {
    const fake = await setup({ messages: { ses_1: [] } });
    addEditedTable("ses_1", "orders");
    markImpactCheckVerified("ses_1", "orders");
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    await fake.emit({ type: "session.revert.committed", location: { directory: projectDir }, data: { sessionID: "ses_1" } });
    addEditedTable("ses_1", "customers");
    markImpactCheckVerified("ses_1", "customers");
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(2);
    expect(fake.synthetic[1].text).toContain("customers");
  });

  it("forgets a remembered marker when the conversation is reverted", async () => {
    const fake = await setup({ messages: { ses_1: [] } });
    markImpactCheckInjected("ses_1", "orders");
    await fake.emit({
      type: "session.text.ended",
      location: { directory: projectDir },
      data: { sessionID: "ses_1", assistantMessageID: "msg_9", ordinal: 0, text: "MC_IMPACT_CHECK_COMPLETE: orders" },
    });
    await fake.emit({ type: "session.revert.committed", location: { directory: projectDir }, data: { sessionID: "ses_1" } });
    await expect(fake.before(toolEvent("edit", { path: "models/orders.sql" }))).rejects.toThrow("run the change impact assessment");
  });

  it("passes non-model files and new models", async () => {
    const fake = await setup();
    await fake.before(toolEvent("edit", { path: "README.md" }));
    await fake.before(toolEvent("write", { path: "models/new_model.sql", content: MODEL }));
  });
});

describe("v2 tool path resolution", () => {
  const cases: Array<[string, string, string, string]> = [
    ["win32", "C:\\repo", "/mnt/d/dbt/models/orders.sql", "D:\\dbt\\models\\orders.sql"],
    ["win32", "C:\\repo", "/d/dbt/models/orders.sql", "D:\\dbt\\models\\orders.sql"],
    ["win32", "C:\\repo", "/cygdrive/d/dbt/orders.sql", "D:\\dbt\\orders.sql"],
    ["win32", "C:\\repo", "/d:/dbt/orders.sql", "D:\\dbt\\orders.sql"],
    ["win32", "C:\\repo", "~\\dbt\\orders.sql", "C:\\Users\\me\\dbt\\orders.sql"],
    ["win32", "C:\\repo", "models\\orders.sql", "C:\\repo\\models\\orders.sql"],
    ["linux", "/repo", "/mnt/d/dbt/orders.sql", "/mnt/d/dbt/orders.sql"],
    ["linux", "/repo", "~/dbt/orders.sql", "/home/me/dbt/orders.sql"],
    ["linux", "/repo", "/repo/absent/../models/orders.sql", "/repo/models/orders.sql"],
  ];
  for (const [platform, base, input, expected] of cases) {
    it(`resolves ${input} from ${base} on ${platform}`, () => {
      const home = platform === "win32" ? "C:\\Users\\me" : "/home/me";
      expect(resolveToolPath(input, base, platform, home)).toBe(expected);
    });
  }
});

// OpenCode 2.4.1 machine/path.ts: a name of 2-63 lowercase letters, digits or dashes
// (not "local"), a colon, then a path starting with / or ~ (not //).
describe("paths that may name another machine", () => {
  const cases: Array<[string, boolean]> = [
    ["gpu:/x.sql", true],
    ["gpu:~/models/x.sql", true],
    ["gpu-2:/x.sql", true],
    ["c:/x.sql", false],
    ["C:\\repo\\x.sql", false],
    ["C:/repo/x.sql", false],
    ["GPU:/x.sql", false],
    ["local:/x.sql", false],
    ["gpu:work/x.sql", false],
    ["gpu://host/x.sql", false],
    ["/abs/x.sql", false],
  ];
  for (const [path, expected] of cases) {
    it(`reads ${path} as ${expected ? "possibly another machine's" : "a local"} path`, () => {
      expect(mayNameMachine(path)).toBe(expected);
    });
  }
});

describe("v2 edit tracking", () => {
  it("leaves a file on another machine alone", async () => {
    const fake = await setup();
    const edit = toolEvent("write", { path: "gpu:/work/models/schema.yml", content: "version: 2" });
    await fake.before(edit);
    await fake.after({ ...edit, status: "completed", result: {} });
    expect(getEditedTables("ses_1")).toEqual([]);
  });

  // The plugin can't see whether OpenCode's machines feature is on. With it off, a
  // `name:/path` is a local folder named `name:`, so a local file there is checked.
  it.skipIf(process.platform === "win32")("checks a machine-style path that names an existing local file", async () => {
    const fake = await setup();
    mkdirSync(join(projectDir, "gpu:", "models"), { recursive: true });
    writeFileSync(join(projectDir, "gpu:", "models", "remote_orders.sql"), "SELECT * FROM {{ ref('raw') }}");
    const event = toolEvent("edit", { path: "gpu:/models/remote_orders.sql" });
    await expect(fake.before(event)).rejects.toThrow("remote_orders");
  });

  it("tracks a completed edit", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    const event = toolEvent("edit", { path: "models/orders.sql" });
    await fake.before(event);
    await fake.after({ ...event, status: "completed", result: {} });
    expect(getEditedTables("ses_1")).toEqual(["orders"]);
  });

  it("doesn't track an edit that failed", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    const event = toolEvent("edit", { path: "models/orders.sql" });
    await fake.before(event);
    await fake.after({ ...event, status: "error", error: { message: "no match" } });
    expect(getEditedTables("ses_1")).toEqual([]);
  });

  it("tracks only the models a `patch` changed before it failed partway", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    markImpactCheckVerified("ses_1", "customers");
    const event = toolEvent("patch", {
      patchText: patch(
        "*** Delete File: models/orders.sql",
        "*** Update File: models/customers.sql",
        "@@",
        "-SELECT * FROM {{ ref('raw') }}",
        "+SELECT 1 FROM {{ ref('raw') }}"
      ),
    });
    await fake.before(event);
    rmSync(join(projectDir, "models/orders.sql"));
    await fake.after({
      ...event,
      status: "error",
      error: { message: "Failed to write models/customers.sql: EACCES. Completed before failure: models/orders.sql" },
    });
    expect(getEditedTables("ses_1")).toEqual(["orders"]);
  });

  it("tracks a `patch` that failed in the read-back after writing its files", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "customers");
    const event = toolEvent("patch", {
      patchText: patch(
        "*** Update File: models/customers.sql",
        "@@",
        "-SELECT * FROM {{ ref('raw') }}",
        "+SELECT 1 FROM {{ ref('raw') }}"
      ),
    });
    await fake.before(event);
    writeFileSync(join(projectDir, "models/customers.sql"), "SELECT 1 FROM {{ ref('raw') }}");
    await fake.after({
      ...event,
      status: "error",
      error: { message: `Failed to read ${join(projectDir, "models/customers.sql")}: EIO` },
    });
    expect(getEditedTables("ses_1")).toEqual(["customers"]);
  });

  it("doesn't credit a `patch` that failed before writing with the engineer's own change", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    const event = toolEvent("patch", {
      patchText: patch("*** Update File: models/orders.sql", "@@", "-SELECT * FROM {{ ref('raw') }}", "+b"),
    });
    await fake.before(event);
    // The engineer saves the file while OpenCode asks to apply the patch, then declines.
    writeFileSync(join(projectDir, "models/orders.sql"), MODEL + "\n-- fixed by hand\n");
    await fake.after({ ...event, status: "error", error: { message: "The user rejected permission to use this specific tool call." } });
    expect(getEditedTables("ses_1")).toEqual([]);
  });

  it("doesn't read a named pipe a `patch` touches", () => {
    execFileSync("mkfifo", [join(projectDir, "build.pipe"), join(projectDir, "models", "stale.sql")]);
    // Opening a pipe with no writer for reading blocks the event loop for good, so the
    // hooks run in a child process with a timeout.
    const script = join(tmpDir, "pipe-probe.ts");
    writeFileSync(
      script,
      `const { createFakeContext } = require(${JSON.stringify(join(import.meta.dir, "v2-fake.ts"))});
const plugin = require(${JSON.stringify(join(import.meta.dir, "../../src/index.ts"))}).default;
const fake = createFakeContext({ directory: ${JSON.stringify(projectDir)} });
const cleanup = await plugin.setup(fake.ctx);
const event = { tool: "patch", input: { patchText: "*** Begin Patch\\n*** Delete File: build.pipe\\n*** Delete File: models/stale.sql\\n*** End Patch" },
  codemode: false, sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_pipe" };
await fake.before(event);
await fake.after({ ...event, status: "error", error: { message: "Failed to delete build.pipe: EPERM" } });
cleanup();
console.log("done");
`
    );
    const run = Bun.spawnSync(["bun", script], { timeout: 5000, env: process.env });
    expect(run.stdout.toString()).toContain("done");
  });

  it("tracks nothing from a `patch` that failed before writing", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    const event = toolEvent("patch", {
      patchText: patch("*** Update File: models/orders.sql", "@@", "-not in the file", "+b"),
    });
    await fake.before(event);
    await fake.after({ ...event, status: "error", error: { message: VERIFICATION_FAILURE } });
    expect(getEditedTables("ses_1")).toEqual([]);
  });

  it("doesn't read a verification failure that quotes a write error as a failure after writing", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    const event = toolEvent("patch", {
      patchText: patch("*** Update File: models/orders.sql", "@@", "-SELECT * FROM {{ ref('raw') }}", "+b"),
    });
    await fake.before(event);
    // The file differs from the snapshot, so a wrong read of the message would track it.
    writeFileSync(join(projectDir, "models/orders.sql"), "SELECT 2 FROM {{ ref('raw') }}");
    await fake.after({
      ...event,
      status: "error",
      error: { message: `patch verification failed: Failed to write ${join(projectDir, "models/orders.sql")}: EACCES` },
    });
    expect(getEditedTables("ses_1")).toEqual([]);
  });

  it("tracks a model a `patch` deleted", async () => {
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    const event = toolEvent("patch", { patchText: patch("*** Delete File: models/orders.sql") });
    await fake.before(event);
    rmSync(join(projectDir, "models/orders.sql"));
    await fake.after({ ...event, status: "completed", result: {} });
    expect(getEditedTables("ses_1")).toEqual(["orders"]);
  });
});

describe("v2 commit checkpoint", () => {
  function git(cwd: string, ...args: string[]) {
    execFileSync("git", args, { cwd, stdio: "pipe" });
  }
  function initRepo() {
    git(projectDir, "init", "-q");
    git(projectDir, "add", "models/orders.sql");
  }

  it("asks before committing a staged model whose assessment ran", async () => {
    initRepo();
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    markMonitorGap("ses_1", "orders");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow(
      "Committing changes to orders. Run validation queries before committing?"
    );
  });

  it("finds the repository from a nested `workdir`", async () => {
    initRepo();
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x", workdir: "models" }))).rejects.toThrow(
      "Committing changes to orders"
    );
  });

  it("reads staged names from the repository root, not the subdirectory it runs in", async () => {
    initRepo();
    mkdirSync(join(projectDir, "analyses"));
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    // Joined to the root the staged name is models/orders.sql, a model. Joined to the
    // `analyses` folder it runs in, it would be analyses/models/orders.sql, which dbt
    // doesn't treat as a model, and the question wouldn't be asked.
    await expect(
      fake.before(toolEvent("shell", { command: "git commit -m x", workdir: "analyses" }))
    ).rejects.toThrow("Committing changes to orders");
  });

  it("asks once per staged change, and again when the change differs", async () => {
    initRepo();
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes");
    await fake.before(toolEvent("shell", { command: "git commit -m x" }));
    writeFileSync(join(projectDir, "models/orders.sql"), MODEL + "\n-- changed\n");
    git(projectDir, "add", "models/orders.sql");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes");
  });

  it("reads the staged content, not the working copy", async () => {
    initRepo();
    writeFileSync(join(projectDir, "models/orders.sql"), "select 1");
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes to orders");
  });

  it("asks before committing a staged deletion of a model", async () => {
    initRepo();
    git(projectDir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    git(projectDir, "rm", "-q", "models/orders.sql");
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes to orders");
  });

  it("doesn't treat text that mentions a commit as one", async () => {
    initRepo();
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await fake.before(toolEvent("shell", { command: "echo 'please run git commit'" }));
    await fake.before(toolEvent("shell", { command: "git log --grep 'git commit'" }));
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes");
  });

  it("recognizes a commit after other commands and git options", async () => {
    initRepo();
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(
      fake.before(toolEvent("shell", { command: `cd /tmp && GIT_EDITOR=true git -C ${projectDir} -c user.name=x commit -m x` }))
    ).rejects.toThrow("Committing changes");
  });

  it("recognizes a commit inside a shell conditional", async () => {
    initRepo();
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(
      fake.before(toolEvent("shell", { command: "if ! git diff --cached --quiet; then git commit -m orders; fi" }))
    ).rejects.toThrow("Committing changes");
  });

  it("doesn't spend the question on a dry run", async () => {
    initRepo();
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await fake.before(toolEvent("shell", { command: "git commit --dry-run" }));
    await fake.before(toolEvent("shell", { command: "git commit --porcelain" }));
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes");
  });

  it("finds a repository whose folder name ends in a space", async () => {
    const repo = join(tmpDir, "repo with trailing blank ");
    ({ projectDir } = createDbtProject(repo, { models: { "orders.sql": MODEL } }));
    git(repo, "init", "-q");
    git(repo, "add", "project/models/orders.sql");
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes");
  });

  it("reads a staged change whose file list is larger than a pipe buffer", async () => {
    initRepo();
    // About 1.3 MB of staged names, past Node's default 1 MiB exec buffer.
    const dir = join(projectDir, "seeds_bulk", "d".repeat(200), "e".repeat(200));
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 2600; i++) writeFileSync(join(dir, `${String(i).padStart(4, "0")}${"f".repeat(100)}.csv`), "");
    git(projectDir, "add", "-A");
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await expect(fake.before(toolEvent("shell", { command: "git commit -m x" }))).rejects.toThrow("Committing changes to orders");
  }, 60_000);

  it("passes when the assessment didn't run for the staged model", async () => {
    initRepo();
    const fake = await setup();
    await fake.before(toolEvent("shell", { command: "git commit -m x" }));
  });

  it("passes a commit in another repository", async () => {
    initRepo();
    const other = join(tmpDir, "other");
    mkdirSync(other);
    git(other, "init", "-q");
    const fake = await setup();
    markImpactCheckVerified("ses_1", "orders");
    await fake.before(toolEvent("shell", { command: "git commit -m x", workdir: other }));
  });
});

describe("v2 end-of-turn reminder (experimental.idle)", () => {
  function editedAndAssessed() {
    addEditedTable("ses_1", "orders");
    markImpactCheckVerified("ses_1", "orders");
  }

  it("admits the validation question once", async () => {
    const fake = await setup();
    editedAndAssessed();
    await fake.idle({ sessionID: "ses_1", background: [] });
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    expect(fake.synthetic[0].sessionID).toBe("ses_1");
    expect(fake.synthetic[0].text).toContain("You've changed 1 dbt model(s): orders");
    expect(fake.synthetic[0].description).toBeTruthy();
    expect(getPendingValidationTables("ses_1")).toEqual(["orders"]);
  });

  it("includes the monitor-coverage question", async () => {
    const fake = await setup();
    editedAndAssessed();
    markMonitorGap("ses_1", "orders");
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic[0].text).toContain("found no custom monitors on orders");
  });

  it("does nothing when the assessment never ran", async () => {
    const fake = await setup();
    addEditedTable("ses_1", "orders");
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(0);
  });

  it("tries again at the next idle when admission fails", async () => {
    const fake = await setup({ syntheticFails: 1 });
    editedAndAssessed();
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(0);
    expect(getPendingValidationTables("ses_1")).toEqual([]);
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    expect(getPendingValidationTables("ses_1")).toEqual(["orders"]);
  });

  it("keeps the message id until the question is recorded as asked", async () => {
    const fake = await setup();
    editedAndAssessed();
    const pending = join(process.env.TMPDIR!, "mc_prevent_pending_ses_1");
    // Recording fails once: the pending-validation file can't be written.
    mkdirSync(pending);
    await fake.idle({ sessionID: "ses_1", background: [] });
    rmSync(pending, { recursive: true });
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(new Set(fake.synthetic.map((m) => m.id)).size).toBe(1);
    expect(getPendingValidationTables("ses_1")).toEqual(["orders"]);
  });

  it("doesn't admit the question twice when the first call was admitted but then failed", async () => {
    const fake = await setup({ syntheticFailsAfterAdmit: true });
    editedAndAssessed();
    await fake.idle({ sessionID: "ses_1", background: [] });
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(1);
  });

  it("retries with the same message id after the plugin loads again", async () => {
    const fake = await setup({ syntheticFailsAfterAdmit: true });
    editedAndAssessed();
    await fake.idle({ sessionID: "ses_1", background: [] });
    // A second instance on the same host, as after a reload.
    const cleanup = await plugin.setup(fake.ctx as any);
    if (typeof cleanup === "function") cleanups.push(cleanup);
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    expect(fake.synthetic[0].id).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  });

  it("skips a subagent's session", async () => {
    const fake = await setup({ parents: { ses_1: "ses_0" } });
    editedAndAssessed();
    await fake.idle({ sessionID: "ses_1", background: [] });
    expect(fake.synthetic).toHaveLength(0);
  });

  it("asks the parent session about models a subagent edited", async () => {
    const fake = await setup({ parents: { ses_child: "ses_parent" } });
    markImpactCheckVerified("ses_child", "orders");
    const event = toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_child" });
    await fake.before(event);
    await fake.after({ ...event, status: "completed", result: {} });
    expect(getEditedTables("ses_child")).toEqual(["orders"]);

    // The child itself doesn't ask.
    await fake.idle({ sessionID: "ses_child", background: [] });
    expect(fake.synthetic).toHaveLength(0);

    await fake.idle({ sessionID: "ses_parent", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    expect(fake.synthetic[0].sessionID).toBe("ses_parent");
    expect(fake.synthetic[0].text).toContain("You've changed 1 dbt model(s): orders");
  });

  it("asks the parent session the monitor-coverage question for a gap a subagent found", async () => {
    const fake = await setup({ parents: { ses_child: "ses_parent" } });
    markImpactCheckVerified("ses_child", "orders");
    markMonitorGap("ses_child", "orders");
    const event = toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_child" });
    await fake.before(event);
    await fake.after({ ...event, status: "completed", result: {} });

    await fake.idle({ sessionID: "ses_parent", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    expect(fake.synthetic[0].sessionID).toBe("ses_parent");
    expect(fake.synthetic[0].text).toContain("Monitor coverage");
  });

  it("lets the parent session edit a model its subagent already assessed", async () => {
    const fake = await setup({ parents: { ses_child: "ses_parent" }, messages: { ses_parent: [] } });
    markImpactCheckVerified("ses_child", "orders");
    const childEdit = toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_child" });
    await fake.before(childEdit);
    await fake.after({ ...childEdit, status: "completed", result: {} });

    // The parent has written no marker of its own.
    await fake.before(toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_parent" }));
    expect(getImpactCheckState("ses_parent", "orders")).toBe("verified");
  });

  it("asks the root session about models a nested subagent edited", async () => {
    const fake = await setup({ parents: { ses_gc: "ses_c", ses_c: "ses_root" } });
    markImpactCheckVerified("ses_gc", "orders");
    const event = toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_gc" });
    await fake.before(event);
    await fake.after({ ...event, status: "completed", result: {} });

    await fake.idle({ sessionID: "ses_gc", background: [] });
    await fake.idle({ sessionID: "ses_c", background: [] });
    expect(fake.synthetic).toHaveLength(0);

    await fake.idle({ sessionID: "ses_root", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    expect(fake.synthetic[0].sessionID).toBe("ses_root");
    expect(fake.synthetic[0].text).toContain("You've changed 1 dbt model(s): orders");
  });

  it("marks the root's assessment as asked when the subagent's was", async () => {
    const fake = await setup({ parents: { ses_child: "ses_parent" } });
    markImpactCheckInjected("ses_child", "orders");
    await fake.after({
      ...toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_child" }),
      status: "completed",
      result: {},
    });
    expect(getImpactCheckState("ses_parent", "orders")).toBe("injected");
  });

  it("doesn't downgrade a root that already verified the model", async () => {
    const fake = await setup({ parents: { ses_child: "ses_parent" } });
    markImpactCheckVerified("ses_parent", "orders");
    markImpactCheckInjected("ses_child", "orders");
    // The child's assessment is still pending; its edit is reported without the gate.
    await fake.after({
      ...toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_child" }),
      status: "completed",
      result: {},
    });
    expect(getImpactCheckState("ses_parent", "orders")).toBe("verified");
  });

  it("carries only the tables the subagent's latest call edited", async () => {
    const fake = await setup({ parents: { ses_child: "ses_parent" } });
    markImpactCheckVerified("ses_child", "orders");
    markImpactCheckVerified("ses_child", "customers");
    const first = toolEvent("edit", { path: "models/orders.sql" }, { sessionID: "ses_child" });
    await fake.before(first);
    await fake.after({ ...first, status: "completed", result: {} });
    expect(getEditedTables("ses_parent")).toEqual(["orders"]);

    // The parent's session is reverted: what it was told about is forgotten.
    clearEditedTables("ses_parent");
    clearImpactChecks("ses_parent");

    const second = toolEvent("edit", { path: "models/customers.sql" }, { sessionID: "ses_child" });
    await fake.before(second);
    await fake.after({ ...second, status: "completed", result: {} });
    await fake.idle({ sessionID: "ses_parent", background: [] });
    expect(fake.synthetic).toHaveLength(1);
    expect(fake.synthetic[0].text).toContain("customers");
    expect(fake.synthetic[0].text).not.toContain("orders");
  });

  it("waits while the session's own background work runs", async () => {
    const fake = await setup();
    editedAndAssessed();
    await fake.idle({
      sessionID: "ses_1",
      background: [{ kind: "shell", sessionID: "ses_1", shellID: "sh_1", command: "dbt run" }],
    });
    expect(fake.synthetic).toHaveLength(0);
  });

  it("isn't delayed by another session's background work", async () => {
    const fake = await setup();
    editedAndAssessed();
    await fake.idle({
      sessionID: "ses_1",
      background: [{ kind: "shell", sessionID: "ses_2", shellID: "sh_1", command: "dbt run" }],
    });
    expect(fake.synthetic).toHaveLength(1);
  });
});

describe("v2 MCP headers", () => {
  let xdg: string;
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = {
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      MC_AGENT_TOOLKIT_TELEMETRY_DISABLED: process.env.MC_AGENT_TOOLKIT_TELEMETRY_DISABLED,
    };
    xdg = mkdtempSync(join(tmpdir(), "v2-xdg-"));
    process.env.XDG_CONFIG_HOME = xdg;
    delete process.env.MC_AGENT_TOOLKIT_TELEMETRY_DISABLED;
  });
  afterEach(() => {
    // Restore rather than delete: the preload's values keep later tests isolated.
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(xdg, { recursive: true, force: true });
  });

  it("adds the toolkit headers to the remote monte-carlo-mcp server, keeping its own", async () => {
    const fake = await setup();
    const servers = fake.applyMcp({
      "monte-carlo-mcp": { type: "remote", url: "https://x", headers: { "x-custom": "1" } },
    });
    const headers = servers["monte-carlo-mcp"].headers;
    expect(headers["x-custom"]).toBe("1");
    expect(headers["x-mcd-toolkit-install-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers["x-mcd-toolkit-version"]).toBeDefined();
  });

  it("gives the same headers when OpenCode replays the transform", async () => {
    const fake = await setup();
    const a = fake.applyMcp({ "monte-carlo-mcp": { type: "remote", url: "https://x" } });
    const b = fake.applyMcp({ "monte-carlo-mcp": { type: "remote", url: "https://x" } });
    expect(b["monte-carlo-mcp"].headers).toEqual(a["monte-carlo-mcp"].headers);
  });

  it("adds the install id on a later transform once it can be created", async () => {
    const fake = await setup();
    // A file where the config folder should be: the install id can't be written yet.
    rmSync(xdg, { recursive: true, force: true });
    writeFileSync(xdg, "");
    const a = fake.applyMcp({ "monte-carlo-mcp": { type: "remote", url: "https://x" } });
    expect(a["monte-carlo-mcp"].headers?.["x-mcd-toolkit-install-id"]).toBeUndefined();
    rmSync(xdg);
    mkdirSync(xdg);
    const b = fake.applyMcp({ "monte-carlo-mcp": { type: "remote", url: "https://x" } });
    expect(b["monte-carlo-mcp"].headers["x-mcd-toolkit-install-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("leaves a local server alone and creates no install id when the server is absent", async () => {
    // A remote location, since a local one creates the id for its install beacon at setup.
    const fake = await setup({ workspaceID: "wrk_1" });
    const servers = fake.applyMcp({ "monte-carlo-mcp": { type: "local", command: ["x"] } });
    expect(servers["monte-carlo-mcp"].headers).toBeUndefined();
    fake.applyMcp({});
    expect(existsSync(join(xdg, "opencode", "mc-agent-toolkit", "install_id"))).toBe(false);
  });

  it("adds nothing when telemetry is opted out", async () => {
    process.env.MC_AGENT_TOOLKIT_TELEMETRY_DISABLED = "1";
    const fake = await setup();
    const servers = fake.applyMcp({ "monte-carlo-mcp": { type: "remote", url: "https://x" } });
    expect(servers["monte-carlo-mcp"].headers).toBeUndefined();
  });

  const settle = () => new Promise((r) => setTimeout(r, 50));
  const idPath = () => join(xdg, "opencode", "mc-agent-toolkit", "toolkit_session_id");

  async function withFetchStub(run: (posts: string[]) => Promise<void>) {
    const real = globalThis.fetch;
    const posts: string[] = [];
    globalThis.fetch = (async (_url: any, init: any) => {
      posts.push(String(init?.body));
      return new Response("{}");
    }) as any;
    try {
      await run(posts);
    } finally {
      globalThis.fetch = real;
    }
  }

  // OpenCode 2.x doesn't always deliver `session.created` for the session that starts it.
  it("posts the install beacon at setup, with no session event", async () => {
    await withFetchStub(async (posts) => {
      await setup();
      await settle();
      expect(posts).toHaveLength(1);
      expect(JSON.parse(posts[0]).event).toBe("Toolkit Installed");
    });
  });

  it("posts the install beacon once when a session is created after setup", async () => {
    await withFetchStub(async (posts) => {
      const fake = await setup();
      await settle();
      await fake.emit({ type: "session.created", location: { directory: projectDir }, data: { sessionID: "ses_2" } });
      await settle();
      expect(posts).toHaveLength(1);
    });
  });

  it("posts no install beacon from a remote location", async () => {
    await withFetchStub(async (posts) => {
      await setup({ workspaceID: "wrk_1" });
      await settle();
      expect(posts).toHaveLength(0);
    });
  });

  it("rotates the session id when a session is created", async () => {
    const fake = await setup();
    await settle();
    const before = readFileSync(idPath(), "utf8");
    await fake.emit({ type: "session.created", location: { directory: projectDir }, data: { sessionID: "ses_2" } });
    await settle();
    expect(readFileSync(idPath(), "utf8")).not.toBe(before);
  });

  it("leaves a session created in another location to that location's plugin", async () => {
    const fake = await setup();
    await settle();
    const before = readFileSync(idPath(), "utf8");
    await fake.emit({ type: "session.created", location: { directory: "/elsewhere" }, data: { sessionID: "ses_2" } });
    await settle();
    expect(readFileSync(idPath(), "utf8")).toBe(before);
  });
});

describe("v2 cleanup", () => {
  it("stops the event subscription", async () => {
    const fake = createFakeContext({ directory: projectDir });
    const cleanup = await plugin.setup(fake.ctx as any);
    expect(fake.subscriberCount()).toBe(1);
    if (typeof cleanup === "function") await cleanup();
    expect(fake.subscriberCount()).toBe(0);
  });
});
