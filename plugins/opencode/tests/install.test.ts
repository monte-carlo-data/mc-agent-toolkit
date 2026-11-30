/**
 * install.sh over a project that already has the plugin: an earlier installer left a
 * bun.lock in the plugin folder, written for that release's dependencies.
 */
import { describe, it, expect, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";

const PLUGIN_DIR = join(import.meta.dir, "..");
let project: string;

afterEach(() => rmSync(project, { recursive: true, force: true }));

describe("install.sh", () => {
  // Runs two real `bun install`s against npm, so it needs network access.
  it.skipIf(!process.env.MC_NETWORK_TESTS)("upgrades a plugin folder whose lockfile an earlier release wrote", () => {
    project = mkdtempSync(join(tmpdir(), "install-test-"));
    const dest = join(project, ".opencode", "plugins", "mc-agent-toolkit");
    mkdirSync(dest, { recursive: true });
    // The earlier release's package.json had no dev dependency on @opencode/plugin.
    const pkg = JSON.parse(readFileSync(join(PLUGIN_DIR, "package.json"), "utf8"));
    delete pkg.devDependencies["@opencode/plugin"];
    writeFileSync(join(dest, "package.json"), JSON.stringify(pkg, null, 2));
    const old = spawnSync("bun", ["install", "--silent"], { cwd: dest, encoding: "utf8" });
    expect(old.status).toBe(0);
    expect(existsSync(join(dest, "bun.lock"))).toBe(true);

    const run = spawnSync("bash", [join(PLUGIN_DIR, "install.sh"), project], { encoding: "utf8" });
    expect(run.stderr).not.toContain("lockfile is frozen");
    expect(run.status).toBe(0);
    expect(existsSync(join(project, ".opencode", "skills", "prevent", "SKILL.md"))).toBe(true);
  }, 120_000);
});
