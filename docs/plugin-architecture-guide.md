# Plugin Architecture Guide

This document explains how skills and plugins are structured in `mc-agent-toolkit`, the reasoning behind the architecture, and how to extend it for new skills and editors.

For step-by-step contribution instructions, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Overview

`mc-agent-toolkit` distributes Monte Carlo capabilities into AI code editors through two layers:

1. **Skills** — platform-agnostic instruction sets that tell an AI agent what to do (e.g., run impact assessments, generate validation queries). Skills live in `skills/` and are the single source of truth.
2. **Plugins** — editor-specific wrappers that install skills, configure MCP servers, and add hooks/gates that enforce workflows. Plugins live in `plugins/<editor>/`.

Not every skill needs a plugin. A skill without a plugin is just a set of instructions the agent follows. A plugin adds enforcement — blocking edits until assessments run, gating commits until validation is complete, etc.

## Architecture Decision: Unified Toolkit Plugin (Option B)

### The Problem

As more skills are added, a per-skill-per-editor plugin model creates `skills × editors` plugins to maintain. Each plugin independently configures the same MCP server, handles the same auth flow, and duplicates install logic.

### Options Considered

**Option A — Toolkit as invisible plumbing.** A single plugin per editor handles distribution (MCP, auth, updates), but the plugin identity is hidden from users. All user-facing surfaces show individual skill names only (e.g., "MC Prevent").

- *Pro:* Individual skills get standalone brand recognition.
- *Con:* Users see a plugin name (`mc-agent-toolkit`) in their editor's plugin list that doesn't match what they interact with. No natural place for enable/disable configuration. Difficult to make truly invisible across all editors.

**Option B — Unified toolkit with namespaced features (chosen).** One plugin per editor named `mc-agent-toolkit`. Each skill is a named feature within it. Users understand they installed "Monte Carlo's toolkit" and interact with features like "MC Prevent" inside it.

- *Pro:* Consistent identity across all editors. Natural enable/disable model. New skills appear as new features in a product users already know. MCP and auth configured once. Single install, single update path.
- *Con:* Users get all features, not just the ones they want (mitigated by enable/disable config). A bug in one feature's hooks could theoretically affect the plugin, mitigated by feature isolation (see below).

**Option C — Separate plugins per skill.** Each skill that needs a plugin gets its own. Distribution is handled by install scripts, not by bundling.

- *Pro:* Maximum isolation. Users opt in per skill.
- *Con:* Duplicated MCP/auth config across plugins. `skills × editors` maintenance burden. No shared update mechanism.

### Why Option B

1. **Cross-editor consistency.** Every editor surfaces plugin names — in marketplace listings, extension panels, config files. One name (`mc-agent-toolkit`) everywhere is clearer than hiding it.
2. **Shared infrastructure.** MCP server configuration, OAuth, and base permissions are identical across skills. Configure once, not per-skill.
3. **Scalable UX.** New skills showing up as features in an existing toolkit is expected. New standalone plugins appearing unexpectedly is confusing.
4. **Enable/disable is natural.** A toolkit has features you can toggle. A hidden plumbing layer doesn't.

All editors (Claude Code, Cursor, OpenCode, Copilot CLI, Codex, Cortex Code) follow the unified toolkit plugin model.

## How It Works Per Editor

| Editor | Plugin Format | Skill Loading | Hooks | MCP Config |
|--------|--------------|---------------|-------|------------|
| **Claude Code** | `.claude-plugin/plugin.json` + marketplace | `skills/` dir in plugin | `hooks.json` → Python scripts | `.mcp.json` |
| **Cursor** | `.cursor-plugin/plugin.json` | Symlinked from `skills/` | `hooks.json` → Python scripts | `mcp.json` |
| **OpenCode** | TypeScript module: `@opencode-ai/plugin` (1.x) and `@opencode/plugin` (2.x) from one entry | Copied to `.opencode/skills/` | 1.x hook handlers and 2.x `setup` registrations in `src/prevent/` | `opencode.json` |
| **Copilot CLI** | `plugin.json` + `hooks.json` (version 1) | `skills/` dir in plugin | `hooks.json` → Python scripts | `.mcp.json` |
| **Codex** | `.codex-plugin/plugin.json`, or `scripts/install.sh` into a project | `skills/` dir in plugin (`install.sh` copies them to `.agents/skills/`) | `hooks/prevent/hooks.json` → Python scripts (`install.sh` writes `.codex/hooks.json`) | `.mcp.json` (`install.sh` writes `~/.codex/config.toml`) |
| **Cortex Code** | `.cortex-plugin/plugin.json` (wraps Claude Code) | `skills/` dir in plugin | `hooks/hooks.json` (plugin root) → Python scripts | `.mcp.json` |

**Cortex Code** wraps Claude Code, so it reuses Claude Code's plugin manifest, full hook lifecycle (PreToolUse/PostToolUse/Stop/SessionStart), hook I/O JSON, and MCP schema almost verbatim — including hook-command variable expansion (the Cortex hooks use `${CORTEX_PLUGIN_ROOT}`, the analog of Claude Code's `${CLAUDE_PLUGIN_ROOT}`). Two hook-config differences: every hook lives in `hooks/hooks.json` at the plugin root, because CoCo Desktop 2.0.0 loaded that file and ignored the manifest's list of hook files; and matchers are regexes tested case-sensitively against lowercase tool IDs, so the plugin uses `^bash$`, `^(edit|write|multi_edit|apply_patch)$` and `^skill$`. Snowflake documents case-sensitive matching for the CLI, and Desktop 2.0.0 matches that way; CLI 1.2.46 also fired PascalCase matchers in our probe, so lowercase is the form that works in both. There are two adapter-level differences. First, Cortex Code gives GPT and OpenAI models an `apply_patch` tool instead of the edit tools; its patch (in `tool_input.input`) can touch several files, so the Cortex edit adapters parse it with the shared `lib/apply_patch.py` (Codex uses the same parser and gate), check every file and deny the whole patch if any needs an assessment, and after the edit track the files the tool's result says may have changed. Second, the prevent transcript reader: Cortex's hook `transcript_path` points at a `<id>.json` metadata file while session messages live in a sibling `<id>.history.jsonl`. Cortex's `pre_edit_hook.py` reads that sibling and matches the impact-assessment marker only in assistant-authored `text` blocks, because Cortex also persists hook output (including the gate's own deny reason) into the transcript as a `tool_result` — scanning assistant text only keeps the gate from unlocking itself. As defense in depth, the shared deny reason is worded so it can never match the scanner on any harness (`scan_history_jsonl_for_markers` and the `transcript_format` switch live in `plugins/shared/prevent/lib/protocol.py`).

## Separation of Concerns

Each skill maintains strict isolation within the toolkit plugin:

### Directory Structure

This reflects the **current repository structure**.

```
mc-agent-toolkit/
├── skills/                              # Shared skill definitions (platform-agnostic) — keep in sync with skills/ directory
│   ├── analyze-root-cause/
│   ├── asset-health/
│   ├── automated-triage/
│   ├── connection-auth-rules/
│   ├── context-detection/
│   ├── generate-validation-notebook/
│   ├── incident-response/
│   ├── instrument-agent/                # Walk through instrumenting a new AI agent in a Python codebase
│   ├── monitoring-advisor/              # Unified: coverage + data monitors + agent monitors
│   ├── onboarding/                      # Connect a warehouse over the REST API v2 tools (reference/api/ is stubbed until api-codegen generates it)
│   ├── performance-diagnosis/
│   ├── prevent/
│   ├── proactive-monitoring/
│   ├── push-ingestion/
│   ├── remediation/
│   ├── storage-cost-analysis/
│   └── tune-monitor/
│
├── plugins/
│   │
│   │  # --- Shared hook logic (platform-agnostic, used by all editor plugins) ---
│   ├── shared/
│   │   ├── prevent/lib/
│   │   │   ├── protocol.py              # Business logic (evaluate_pre_edit, etc.)
│   │   │   ├── cache.py                 # State management (mc_prevent_* prefixed)
│   │   │   ├── detect.py                # dbt file detection
│   │   │   └── safe_run.py              # Error safety decorator
│   │   ├── telemetry/lib/               # Install-beacon (copied into each editor's hooks/telemetry/lib/)
│   │   │   └── install-beacon.sh        # One-shot "Toolkit Installed" beacon (bash)
│   │   └── <future-skill>/lib/
│   │       ├── protocol.py              # Separate business logic
│   │       └── cache.py                 # Separate cache (mc_<skill>_* prefixed)
│   │
│   │  # --- Each editor: ONE mc-agent-toolkit plugin ---
│   │  # --- Each editor's skills/ dir must symlink ALL skills from skills/ ---
│   ├── claude-code/                     # mc-agent-toolkit plugin for Claude Code
│   │   ├── .claude-plugin/plugin.json
│   │   ├── .mcp.json
│   │   ├── hooks/
│   │   │   ├── prevent/                 # Adapters + lib/ (copied from plugins/shared/prevent/lib/)
│   │   │   └── telemetry/               # SessionStart id-mint + install + skill-usage beacons
│   │   ├── skills/                      # One symlink per skill → ../../../skills/<name>
│   │   └── commands/
│   │       ├── onboarding/
│   │       ├── prevent/
│   │       └── push-ingestion/
│   │
│   ├── cursor/                          # mc-agent-toolkit plugin for Cursor
│   │   ├── .cursor-plugin/plugin.json
│   │   ├── hooks/
│   │   │   └── prevent/                 # MC Prevent hook adapters
│   │   ├── skills/                      # One symlink per skill → ../../../skills/<name>
│   │   └── mcp.json
│   │
│   ├── opencode/                        # mc-agent-toolkit plugin for OpenCode
│   │   ├── src/
│   │   │   └── prevent/                 # TypeScript feature module (ported from Python)
│   │   ├── skills/                      # One symlink per skill → ../../../skills/<name>
│   │   ├── package.json
│   │   └── opencode.json
│   │
│   ├── copilot/                         # mc-agent-toolkit plugin for Copilot CLI
│   │   ├── plugin.json                  # Plugin manifest
│   │   ├── hooks.json                   # Hook registration (version 1 format)
│   │   ├── .mcp.json                    # MCP server config
│   │   ├── hooks/
│   │   │   └── prevent/                 # MC Prevent hook adapters
│   │   │       ├── lib → symlink        # Shared hook logic (sibling of scripts)
│   │   │       ├── pre_edit_hook.py
│   │   │       └── ...
│   │   ├── skills/                      # One symlink per skill → ../../../skills/<name>
│   │   └── scripts/
│   │       ├── install.sh               # Installs hooks to .github/hooks/
│   │       └── mc-prevent.json          # Hook registration template for target project
│   │
│   ├── codex/                           # mc-agent-toolkit plugin for Codex
│   │   ├── .codex-plugin/plugin.json
│   │   ├── .mcp.json
│   │   ├── hooks/
│   │   │   ├── prevent/                 # Adapters + lib/ (copied from plugins/shared/prevent/lib/)
│   │   │   └── telemetry/
│   │   ├── skills/                      # One symlink per skill → ../../../skills/<name>
│   │   └── scripts/install.sh           # Project-level install: skills, hooks, MCP config
│   │
│   └── cortex-code/                     # mc-agent-toolkit plugin for Cortex Code (wraps Claude Code)
│       ├── .cortex-plugin/plugin.json
│       ├── .mcp.json
│       ├── hooks/
│       │   ├── prevent/                 # Adapters + lib/ (copied from plugins/shared/prevent/lib/)
│       │   └── telemetry/               # SessionStart id-mint + install + skill-usage beacons
│       ├── skills/                      # One symlink per skill → ../../../skills/<name>
│       ├── commands/
│       └── scripts/install.sh           # cp -RL staging → cortex plugin install
```

**Key distinctions:**
- `skills/` stays at repo root — skills are independently publishable to registries.
- `plugins/shared/` contains platform-agnostic hook logic — it exists only to serve plugins.
- Each editor directory is a unified `mc-agent-toolkit` plugin with skills as features within it.

**Copilot CLI note:** Copilot CLI does not load hooks from plugins — only skills and MCP. Hooks must be installed to `.github/hooks/` in the target project via `scripts/install.sh`. The `hooks.json` in the plugin root is kept for compatibility but is not used at runtime by Copilot CLI.

### Isolation Guarantees

1. **Cache prefixes.** Each skill uses unique prefixes for temp files (`mc_prevent_*`, `mc_<skill>_*`). No cross-contamination.
2. **Session scoping.** Cache keys include session IDs. Different editor sessions never interfere.
3. **Independent hooks.** Each skill registers its own hooks. A bug in one skill's hook logic doesn't affect another's.
4. **Self-contained skills.** Skill definitions in `skills/` have no cross-references. Each skill is a standalone instruction set.

### Adding a New Feature to the Toolkit

When adding a new skill that needs hooks:

1. Create the skill in `skills/<name>/`
2. Create shared hook logic in `plugins/shared/<name>/lib/` with a unique cache prefix (`mc_<name>_*`)
3. For each editor plugin, add an adapter module that wires the shared logic into the editor's hook system
4. The plugin's entry point registers hooks for all enabled features

When adding a skill that doesn't need hooks:

1. Create the skill in `skills/<name>/`
2. Each editor plugin's install process copies it alongside existing skills
3. No hook wiring needed — the skill is purely instructional

## Skill Registry Compatibility

Skills and plugins are distributed through independent channels:

| Channel | Granularity | Affected by plugin structure? |
|---------|-------------|-------------------------------|
| **skills.sh** (`npx skills add ... --skill <name>`) | Per-skill | No — discovers skills by scanning `skills/` directory |
| **skillsmp.com** | Per-skill | No — auto-indexes from repo, reads `skills/` |
| **Claude Code marketplace** | Per-plugin | One plugin per editor |
| **Editor plugin installs** | Per-toolkit | Yes — one install gets all features |

The `--skill` flag in `npx skills add monte-carlo-data/mc-agent-toolkit --skill monte-carlo-prevent` addresses individual skills by directory name. This is independent of plugin organization. **Moving to a unified toolkit plugin does not affect individual skill publishability.**

## For Contributors

### When to create a new skill vs. extend an existing one

- **New skill:** The capability serves a distinct workflow (e.g., "prevent bad changes" vs. "observe data quality trends"). It would make sense as a standalone product feature.
- **Extend existing:** The capability enhances an existing workflow (e.g., adding a new check type to MC Prevent's impact assessment).

### When a skill needs a plugin

A skill needs a plugin when it requires **enforcement** — gating edits, blocking commits, injecting prompts at specific lifecycle points. If the skill is purely advisory (the agent follows instructions without needing workflow gates), it doesn't need a plugin.

### Hook implementation pattern

For skills that need hooks, follow the existing two-layer pattern:

1. **Shared logic** (`plugins/shared/<skill>/lib/`): Platform-agnostic Python. Contains all decision-making. No editor-specific I/O.
2. **Editor adapters** (`plugins/<editor>/hooks/<skill>/`): Thin scripts that read editor-specific JSON input, call shared logic, and format editor-specific output.

This ensures business logic is written and tested once, with only I/O adapters varying per editor. OpenCode is an exception — it ports the logic to TypeScript since OpenCode plugins are TypeScript modules.
