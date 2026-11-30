# Contributing to mc-agent-toolkit

Welcome! We appreciate contributions from both Monte Carlo engineers and the community.

**Repo layout:** `skills/` is the single source of truth for skill content. `plugins/shared/` contains platform-agnostic hook logic. Each editor under `plugins/<editor>/` is a single `mc-agent-toolkit` plugin.

## Repository structure

```
mc-agent-toolkit/
├── skills/                              # Shared skill definitions (platform-agnostic)
│   ├── monitoring-advisor/
│   │   ├── SKILL.md                     # Unified router for all monitoring
│   │   └── references/                  # data-* and agent-* monitor type refs
│   ├── prevent/
│   │   ├── SKILL.md
│   │   └── references/
│   ├── generate-validation-notebook/
│   ├── push-ingestion/
│   └── remediation/
│
├── plugins/
│   ├── shared/                          # Canonical hook logic (source of truth)
│   │   ├── prevent/lib/                 # Business logic (copied into each editor plugin's hooks/prevent/lib/)
│   │   └── telemetry/lib/               # Install-beacon (copied into each editor plugin's hooks/telemetry/lib/)
│   │
│   ├── claude-code/                     # Unified mc-agent-toolkit plugin
│   │   ├── .claude-plugin/plugin.json
│   │   ├── hooks/prevent/              # Hook adapters (thin, call shared lib)
│   │   ├── skills/ (monitoring-advisor, prevent, generate-validation-notebook, push-ingestion, remediation → symlinks)
│   │   └── commands/ (prevent/, push-ingestion/, monitoring-advisor/)
│   │
│   ├── cursor/                          # Unified mc-agent-toolkit plugin
│   │   ├── .cursor-plugin/plugin.json
│   │   ├── hooks/prevent/              # Hook adapters (thin, call shared lib)
│   │   ├── skills/prevent → symlink
│   │   └── mcp.json
│   │
│   ├── opencode/                        # Unified mc-agent-toolkit plugin
│   │   ├── src/prevent/                # TypeScript feature module
│   │   ├── skills/prevent → symlink
│   │   └── opencode.json
│   │
│   ├── copilot/                         # Unified mc-agent-toolkit plugin
│   │   ├── hooks/prevent/              # Hook adapters (thin, call shared lib)
│   │   ├── skills/prevent → symlink
│   │   └── .mcp.json
│   │
│   ├── codex/                           # Unified mc-agent-toolkit plugin
│   │   ├── .codex-plugin/plugin.json
│   │   ├── hooks/prevent/              # Hook adapters (thin, call shared lib)
│   │   ├── hooks/telemetry/
│   │   ├── skills/ (one symlink per skill)
│   │   ├── scripts/install.sh          # Project-level install: skills, hooks, MCP config
│   │   └── .mcp.json
│   │
│   └── cortex-code/                     # Snowflake Cortex Code — wraps Claude Code (6th editor)
│       ├── .cortex-plugin/plugin.json
│       ├── hooks/hooks.json            # Every Cortex hook (the file CoCo Desktop loads)
│       ├── hooks/prevent/              # Hook adapters (thin, call shared lib)
│       ├── hooks/telemetry/           # SessionStart id-mint + skill-usage beacon
│       ├── skills/ (21 skills → symlinks)
│       └── commands/ (prevent/, push-ingestion/, catalog/, monitoring-advisor/, …)
│
├── .claude-plugin/marketplace.json
├── .cursor-plugin/marketplace.json
├── README.md
├── LICENSE
└── SECURITY.md
```

Plugins reference skills via symlinks so that skills are authored once and shared across all editor plugins. Shared hook logic lives in `plugins/shared/<skill>/lib/` as the canonical source and is **copied** (not symlinked) into each editor plugin's `hooks/<skill>/lib/` directory — symlinks under `hooks/` don't survive marketplace install, so a CI check (`.github/workflows/validate.yml`) blocks them. The `bump-version.sh` script syncs these copies automatically at release time. If you edit shared hook logic, edit it in `plugins/shared/` and run `./scripts/bump-version.sh --sync-only` to propagate without bumping the version.

## Adding a new skill

**You should use `/toolkit-skill-author`.** Repo contributors can run `/toolkit-skill-author` in a Claude session at the repo root. It interviews you, applies the extend-or-split rules below, and walks the full registration checklist. Requires Anthropic's `skill-creator` plugin (`/plugin install skill-creator@claude-plugins-official`).

Manual steps (only if `/toolkit-skill-author` is unavailable):

1. Create a new directory under `skills/` with a kebab-case name (e.g., `skills/my-new-skill/`).
2. Add a `SKILL.md` with valid YAML frontmatter (`name` and `description` are required). Follow the [Agent Skills specification](https://agentskills.io) and the [Skill authoring standards](#skill-authoring-standards) below.
3. Optionally add supporting directories: `scripts/`, `references/`, `assets/`.
4. [Register the skill with the orchestration layer](#orchestration-registration) so it's discoverable via context detection and the `/mc` catalog.
5. Add a trigger-eval entry under `plugins/claude-code/evals/<skill-name>/` so skill activation can be measured. See [live evals framework (PR #53)](https://github.com/monte-carlo-data/mc-agent-toolkit/pull/53) and existing eval files for the expected structure.
6. Test the skill locally by copying it to `~/.claude/skills/my-new-skill/` and verifying Claude discovers and activates it correctly.

## Skill authoring standards

These standards exist so the toolkit stays coherent as it grows. New skill PRs should comply; existing skills are being brought up to compliance incrementally.

### Extend or split?

**Default: extend an existing skill.** Splitting is the exception — a new atomic skill is one more thing the router has to disambiguate, and one more entry in the catalog. Only split if a rule forces it.

The full decision algorithm — 4-step test, collision detection, budget and surface checks — lives in [`.claude/skills/toolkit-skill-author/references/decision-rules.md`](.claude/skills/toolkit-skill-author/references/decision-rules.md). That file is the source of truth. Read it before authoring a new skill, or let `/toolkit-skill-author` walk you through it.

**PR requirement.** If you split, name the peer(s) you considered in the PR description and point to which step of the decision-rules forced the split. If none did, extend.

### Capability buckets

Capability buckets are how we organize the toolkit's story in [our public documentation](https://docs.getmontecarlo.com/docs/agent-toolkit) — they're the sections customers read when deciding which skills matter for their use case. They don't affect how skills are loaded or routed (the agent discovers skills by name and `when_to_use`, not by bucket). The bucket is a communication tool, not a technical one.

Every user-facing skill belongs to one of the following buckets. Declare the bucket in the PR description when adding a new skill so we know where it lands in the public docs:

- **Trust** — foundational pre-query and pre-build checks so the agent doesn't reach for data that isn't ready (e.g., `asset-health`).
- **Incident Response** — reactive investigation and fix workflows (e.g., `analyze-root-cause`, `remediation`, `automated-triage`).
- **Monitoring** — proactive coverage analysis and monitor creation/tuning (e.g., `monitoring-advisor`, `tune-monitor`).
- **Prevent** — silent, auto-activating skills that shape code changes before and after they happen (e.g., `prevent`, `generate-validation-notebook`).
- **Optimize** — cost and performance work on existing data assets (e.g., `storage-cost-analysis`, `performance-diagnosis`).

If none of these fit, that's a signal to discuss with the toolkit maintainers before merging — a genuinely new bucket is a meaningful addition to the toolkit's story.

Two other kinds of skills sit outside the user-facing buckets and don't need a bucket declaration:

- **Setup skills** — admin/onboarding only, invoked by name during initial setup rather than discovered through routing (e.g., `push-ingestion`, `connection-auth-rules`).
- **Agent-routing skills** — context detection and workflow orchestration (`context-detection`, `incident-response`, `proactive-monitoring`). These are meta-skills, not capability skills; new routing skills are owned by the agent-toolkit core team, not contributed ad hoc.

### Frontmatter schema

Every `SKILL.md` requires the following frontmatter fields:

```yaml
---
name: monte-carlo-kebab-case-skill-name
description: |
  A one-paragraph description of what the skill does and when it activates.
when_to_use: |
  Explicit activation cues and example user phrasings.
bucket: Monitoring
---
```

- The frontmatter must be valid YAML. Hosts parse it with YAML parsers, and a strict one drops a skill (or a whole skill catalog) it can't parse. Quote a one-line value that contains `: ` or ` #`, or that starts with a quote, `[`, `{`, `>`, `|`, `*`, `&`, `!`, `%`, `@` or a backtick: `description: "Connect warehouses with API v2 tools: show what exists."`. Unquoted, the first `: ` is a parse error and ` #` silently cuts the value short. CI runs `scripts/check_skill_frontmatter.py`, which parses every `skills/*/SKILL.md` and `.claude/skills/*/SKILL.md` with PyYAML and requires `name` and `description`; run it locally with `python3 scripts/check_skill_frontmatter.py` (needs PyYAML).
- `name` and `description` are required by Claude Code. `name` is the canonical prefixed form (see [Naming](#naming)).
- `when_to_use` is strongly recommended — it's a Claude-specific convention today but likely to be adopted by other editors.
- `bucket` tracks which capability bucket the skill belongs to for the public docs. Valid values: Trust / Incident Response / Monitoring / Prevent / Optimize / Setup. Ignored by Claude at runtime — it's a catalog/docs hint.
- A `version` field is ignored by Claude. Some existing skills carry it; new skills don't need it. Plugin versions live in the plugin manifests (`plugins/*/.*-plugin/plugin.json`) and are managed by `scripts/bump-version.sh` — those are what matter for release.

### Description hygiene

The `description` field is the primary mechanism by which the agent decides whether to activate the skill. Descriptions are not free-form marketing copy — they are routing instructions.

- **Length:** ≤1,024 characters. Claude Code truncates the combined `description` + `when_to_use` text to 1,536 characters when loading the skill listing, so stay within that combined budget.
- **Voice:** third person. Describe what the skill does, not what "this skill" does. Avoid openings like "This skill…" or "Use this skill when…".
- **Front-load triggers:** specific verbs, artifact names, and representative user phrasings should appear in the first sentence, where they have the highest weight during skill ranking.
- **Be specific:** vague descriptions ("helps with data quality") under-route. Concrete descriptions ("investigates data incidents using alert lookup, lineage tracing, and ETL checks; activates on 'something is broken', 'triage my alerts', 'why is this failing'") route reliably.

### `when_to_use` conventions

Use `when_to_use` to extend the activation surface without bloating the main description:

- List explicit activation cues: verbs, artifact names, user phrasings.
- Include example user prompts in quotes where helpful: `"how is table X"`, `"tune this monitor"`, `"reduce false positives on..."`.
- Call out what the skill does **not** cover if a peer skill is likely to get confused (see Disambiguation below).

### Disambiguation

If a new skill's scope overlaps a peer skill, the `description` or `when_to_use` must name the peer and explain the boundary. This prevents activation ambiguity.

Example: if adding a skill that acts on alerts, explicitly call out how it differs from `analyze-root-cause` and `remediation` — investigation vs. action.

### Portability markers for plugin-only sections

A `SKILL.md` is the single source for every surface that reads the skill: the editor plugins and standalone installs read the file as-is, and a prompt renderer can turn it into an MCP prompt for clients that have no plugin (the claude.ai connector, Cursor without the toolkit). Anything that only makes sense inside a plugin — slash commands, hook behaviour, instructions to `Read` a sibling file — has to be droppable by that renderer. Raw readers still see marked text, so word it to be harmless without the plugin.

Wrap such sections in an HTML comment pair, on their own lines:

```markdown
<!-- plugin-only:start -->
Reference files live next to this file. **Use the Read tool** to open them.
Invoke explicitly with `/monte-carlo-example`.
<!-- plugin-only:end -->
```

Rules:

- Markers are line-anchored and never nest. A renderer drops everything between a `start` and the next `end`, inclusive.
- Everything outside the markers must stand alone without the plugin: name MCP tools by their bare operation names, never a client's prefixed tool ID, and use no slash commands.
- Mention reference files by relative path, as a Markdown link or a code span; a `<placeholder>` segment, as in `reference/api/<tag>.md`, matches every file there. A prompt cannot read files, so the renderer inlines each file mentioned outside the markers, and the files those mention. To keep a file out of the prompt, mention it only inside a marked block — for example a reference that restates the MCP tools' own schemas.
- Keep the marked block short. If most of a skill is plugin-only, the skill is a plugin feature, not a portable skill.

New fully portable skills should keep host conventions in adapters outside the skill directory and use standard `name`, `description` and optional `metadata` frontmatter. Put catalog hints under `metadata` (for example, `metadata.bucket`), and activation guidance in `description` and the body. `skills/onboarding/SKILL.md` is the portable example: its one marked block keeps the per-tag API reference, which restates the tool schemas, out of the MCP prompt. This repo defines the contract. The renderer that implements it, `mcp-server/mcp_server/prompt_renderer.py`, lives on an unmerged [ai-agent](https://github.com/monte-carlo-data/ai-agent) branch (monte-carlo-data/ai-agent#2659); the MCP server's prompts are currently copied from the skills by hand. Skills that call Monte Carlo MCP tools also carry a routing note whose wording is fixed in `.claude/rules/skills.md` § Route Monte Carlo MCP calls.

### Naming

Applies to customer-facing skills under `skills/`. Dev-only skills under `.claude/skills/` (e.g., `toolkit-skill-author`) are out of scope — they aren't shipped to customers and don't need the prefix.

- Directory names are kebab-case (e.g., `monitoring-advisor`, not `MonitoringAdvisor`). Keep them short and verb- or noun-phrase based.
- The `name` field inside `SKILL.md` frontmatter is the canonical form **`monte-carlo-<directory>`** (e.g., directory `monitoring-advisor` → `name: monte-carlo-monitoring-advisor`). `lint-skill.py` enforces this; `/toolkit-skill-author` produces it automatically.

A few existing skills in `skills/` (`connection-auth-rules`, `generate-validation-notebook`, `push-ingestion`, `tune-monitor`) still use bare names and are tech debt to be renamed in a follow-up.

### Orchestration registration

The toolkit uses an agent-routing layer (added in [PR #56](https://github.com/monte-carlo-data/mc-agent-toolkit/pull/56)) that decides which skill to invoke on ambiguous requests and sequences skills into workflows. When a new atomic skill lands without registering with this layer, it becomes reachable only by explicit invocation and the orchestration layer silently rots.

Every new user-facing atomic skill PR must include, in the same diff:

1. **Signal definition** — add a row to `skills/context-detection/references/signal-definitions.md` under *Conversation Signals* (and/or *Workspace Signals*) describing the keywords, artifacts, and user phrasings that should route to the new skill. This is the map context-detection uses to route ambiguous requests.
2. **Workflow orchestrator updates (if applicable)** — if the skill belongs in an existing workflow (`skills/incident-response/SKILL.md` or `skills/proactive-monitoring/SKILL.md`), add it to the appropriate step.
3. **Catalog entry** — add a row to `plugins/claude-code/commands/catalog/mc.md` so the `/mc` catalog lists the new skill.

Setup and agent-routing skills are exempt from this rule. Setup skills are invoked by name, not routed to; routing skills *are* the orchestration layer.

## Adding a new skill to the Claude Code plugin

1. Add a symlink in `plugins/claude-code/skills/`:
   ```bash
   cd plugins/claude-code/skills
   ln -s ../../../skills/<skill-name> <skill-name>
   ```
2. **Register the skill as a command** (required for the skill to appear as user-invocable in the plugin):
   - Create `plugins/claude-code/commands/<skill-name>/` with at least one `.md` command file.
   - Add the directory to the `commands` array in `plugins/claude-code/.claude-plugin/plugin.json`.
   - Without a commands entry, the skill will not be discoverable as `mc-agent-toolkit:<skill-name>`.
   - If the skill has sub-commands (e.g., `/mc-validate`), add additional `.md` files in the same directory.
3. If the skill needs hooks, create adapters in `plugins/claude-code/hooks/<skill-name>/` following the two-layer pattern (see below).
4. Bump the version with `./scripts/bump-version.sh` (see [Version bumping](#version-bumping)). It updates all six plugin manifests; bumping only one leaves the others' releases out of step.
5. Test locally with `claude --plugin-dir ./plugins/claude-code`.

## Updating an existing skill

1. Edit files directly under `skills/<skill-name>/`. The corresponding plugin picks up changes automatically via the symlink — no additional steps needed.
2. If the change is user-facing, bump the version: `./scripts/bump-version.sh patch` (or `minor`/`major` — see [Version bumping](#version-bumping)). This updates all 6 plugin config files in sync. Claude Code uses the version field to determine whether to update an installed plugin.

## Fixing a bug

1. For skill content bugs: fix in `skills/<skill-name>/` and bump the version with `./scripts/bump-version.sh patch`.
2. For plugin-level bugs (hooks, plugin.json config): fix in `plugins/claude-code/<skill-name>/` and bump the version with `./scripts/bump-version.sh patch`.

## Pull request guidelines

- One skill or plugin per PR unless changes are tightly coupled.
- Include a clear description of what the skill/plugin does and when it should activate.
- For new skills: include example prompts that should trigger the skill.
- For bug fixes: describe the incorrect behavior and how to reproduce.
- Ensure skill symlinks are relative and resolve correctly (CI will verify this).
- If you changed files under `plugins/shared/<skill>/lib/` (e.g. `prevent/lib/` or `telemetry/lib/`), run `./scripts/bump-version.sh --sync-only` to sync copies to all editor plugins without bumping the version. Symlinks under `plugins/<editor>/hooks/` are rejected by CI — see `.github/workflows/validate.yml`.
- Run `git log --follow` on any moved files to confirm history is preserved.

## Version bumping

- **Patch** (`1.0.0` → `1.0.1`): bug fixes and minor content improvements.
- **Minor** (`1.0.0` → `1.1.0`): new features, new scripts, or significant skill content changes.
- **Major** (`1.0.0` → `2.0.0`): breaking changes to skill behavior or hook interfaces.

## Releasing

Version is tracked in code (the 6 plugin config files). Bump it as part of your feature PR — no separate release step needed. When the version change merges to `main`, a GitHub Actions workflow automatically creates the corresponding git tag and GitHub Release.

### Bump the version

Use the convenience script to update all 6 plugin config files and changelogs in one step:

```bash
# Bump patch version (1.0.0 → 1.0.1)
./scripts/bump-version.sh patch

# Bump minor version (1.0.0 → 1.1.0)
./scripts/bump-version.sh minor

# Set an explicit version
./scripts/bump-version.sh 2.0.0

# Preview what would happen without making changes
./scripts/bump-version.sh patch --dry-run
```

The script:
1. Reads the current version from `plugins/claude-code/.claude-plugin/plugin.json`
2. Computes the next version based on the bump type
3. Opens `$EDITOR` with a changelog template pre-filled with commits since the last tag
4. Updates `"version"` in all 6 plugin config files
5. Prepends the changelog entry to all 6 `CHANGELOG.md` files

Commit the resulting changes as part of your PR.

### Automated checks

Three automated checks help catch missing or partial version bumps:

- **`/ship`** — before opening a PR, checks whether the diff touches shipped content (`skills/`, `plugins/`) without a version bump, and prompts you to run the script.
- **`/code-review`** — the `versioning` reviewer agent runs on every PR and flags missing or inconsistent version bumps as an ISSUE-level finding, with a suggested bump level.
- **CI** (`validate.yml`, "Every plugin manifest holds the same version") marks a PR red when its six plugin manifests don't all hold the same version (`scripts/check_plugin_versions.py`, which reads the list from `bump-version.sh`). It isn't a required check, so it doesn't block the merge. The release tags `v<version>` from the Claude Code manifest alone, so a manifest left behind ships a release with no matching build for that editor.

### GitHub Release

When a version bump merges to `main`, the GitHub Actions workflow (`.github/workflows/release-on-tag.yml`) automatically creates a git tag and GitHub Release with auto-generated release notes from PR titles.

### CoCo Desktop build

The same workflow then publishes the Cortex Code plugin in CoCo Desktop's format. `scripts/publish_coco_desktop.py` builds `plugins/cortex-code` at the release tag with `scripts/build_coco_desktop.py`. It commits the result to the `coco-desktop` branch, which **Add from GitHub** and **Sync** install from, and tags it `coco-desktop-v<version>`. Never commit to that branch by hand; the workflow overwrites it on the next release.

- **Missing pins fill themselves in.** Publishes run one at a time, and GitHub keeps only the newest waiting one, so if three version bumps merge within one publish, the middle one's publish is cancelled. To cover that, every publish also publishes each release that has no pin yet: a `v<X.Y.Z>` tag on `main` as the run checked it out, newer than the oldest `coco-desktop-v*` pin. A release merged after the run started is left to its own publish, which is queued behind it. It goes oldest first, so missing releases newer than the branch land on it in order, and the branch ends on the highest version; one older than the branch gets its pin on a side commit. The job summary lists what each run published.
- **A release that fails doesn't block the others.** The run keeps going and publishes its own release, then fails, naming the release that didn't publish. That release fails again on every later run until it's fixed. If its build fails, fix `scripts/build_coco_desktop.py` on `main`: every publish builds with `main`'s builder.
- **A release whose Cortex Code plugin wasn't bumped is skipped.** If a release's `plugins/cortex-code/.cortex-plugin/plugin.json` doesn't hold its tag's version (for example, only the Claude Code manifest was bumped), it shipped no Cortex release, so there is nothing to pin. Its own publish fails, which is the moment to bump again with `./scripts/bump-version.sh`. Later runs skip it with a warning in the job summary and don't fail. The `v` tag and its GitHub Release are still right; leave them. CI's manifest version check marks such a PR red, but it doesn't block the merge; the skip covers a release that got past it.
- **Re-running is safe.** To retry without waiting for the next release, re-run the failed job, or run the workflow by hand (`workflow_dispatch`) from `main` with any release tag, e.g. `v1.32.0`; it fills every gap either way. A manual run only publishes tags whose commits are on `main`, and refuses a release before `v1.32.0`, which has no Cortex Code build. A run doesn't rebuild its own release if that release already has a pin, so a re-run after a builder change on `main` reports it as already pinned. Running `scripts/publish_coco_desktop.py` without `--backfill` does rebuild it, and fails rather than retag if the files differ; when only the builder changed, the pin is fine.
- **A pin tag never moves.** If `coco-desktop-v<version>` already exists with different files, the job fails. Bump the version instead of retagging.
- **Releases only move forward.** The branch only moves to a newer version. Publishing an older tag adds its pin tag on a side commit and leaves the branch where it is. If the branch is ever deleted, the job refuses to recreate it, since the release it is publishing may be older than one already pinned: push the commit of the highest-version `coco-desktop-v*` tag (not the most recently created one, which can be an older release published late) to `refs/heads/coco-desktop` by hand, then re-run. The job's error names that tag.
- **Check the build locally** with `python3 scripts/build_coco_desktop.py plugins/cortex-code <out-dir>`. It prints a JSON report of what it converted, and it fails rather than producing a copy Desktop would reject.

## Architecture

For the reasoning behind the plugin structure, the unified toolkit model, and guidelines on how skills and plugins interact across editors, see the [Plugin Architecture Guide](docs/plugin-architecture-guide.md).

## Adding support for a new editor

1. Create a single `mc-agent-toolkit` plugin directory under `plugins/<editor>/`.
2. Add skill symlinks under `plugins/<editor>/skills/` pointing to `skills/<skill-name>`.
3. If the skill needs hooks, create shared logic in `plugins/shared/<skill>/lib/` and thin editor-specific adapters in `plugins/<editor>/hooks/<skill>/`.
4. Document the installation steps in the plugin's own README and in the repo's main README.

### Hook implementation pattern

For skills that need hooks, follow the two-layer pattern:

1. **Shared logic** (`plugins/shared/<skill>/lib/`): Platform-agnostic Python. All decision-making. No editor-specific I/O.
2. **Editor adapters** (`plugins/<editor>/hooks/<skill>/`): Thin scripts that read editor-specific JSON, call shared logic, and format output.

Before changing a gate, read [`.claude/rules/hooks.md`](.claude/rules/hooks.md): how to test it on each host, what it does when it can't decide, and bounding calls that block the user below the host's hook timeout.

OpenCode is an exception — it ports hook logic to TypeScript since OpenCode plugins are TypeScript modules. One module serves OpenCode 1.x (`@opencode-ai/plugin`) and 2.x (`@opencode/plugin`): `src/prevent/core.ts` holds the decisions, `v1.ts` and `v2.ts` the per-version wiring. See `plugins/opencode/src/prevent/` for a complete example.

If a harness exposes the session transcript in a format the line-based marker scanner can't read, add a reader to the shared lib rather than special-casing the adapter. **Cortex Code** is the worked example: its hook `transcript_path` is a metadata file with the messages in a sibling `<id>.history.jsonl`, so `plugins/shared/prevent/lib/protocol.py` provides `scan_history_jsonl_for_markers` (selected via `HookInput.transcript_format`) and the Cortex `pre_edit_hook.py` rewrites the path to that sibling. **Invariant:** prevent deny reasons must never contain a string the marker scanner would match — a harness that persists hook output back into the scanned transcript would otherwise let the impact-check gate unlock itself.

**Cortex command bodies must not contain a `---` sequence** — Cortex truncates an injected slash-command body at the first `---`, silently dropping everything after it. A Markdown table's separator row (`|---|---|`) is the usual offender, so use bulleted lists instead of tables in `plugins/cortex-code/commands/*.md`. (Other harnesses tolerate tables; this constraint is Cortex-specific.)

**Cortex hooks live in one file, `plugins/cortex-code/hooks/hooks.json`.** CoCo Desktop 2.0.0 loaded hooks from that file and ignored the manifest's list of hook files, so don't add a `hooks` field to the manifest. Desktop matches each matcher as a case-sensitive, unanchored regular expression against lowercase tool IDs (`bash`, `edit`, `write`, `multi_edit`, `apply_patch`, `skill`), so anchor lowercase IDs: `^bash$`, `^(edit|write|multi_edit|apply_patch)$`. Cortex Code gives GPT and OpenAI models `apply_patch` in place of the edit tools; its patch can touch several files, so the Cortex edit adapters parse it with the shared `lib/apply_patch.py` (edit `plugins/shared/prevent/lib/apply_patch.py`; Codex uses the same parser and gate). A PascalCase matcher like `Bash` never fires in Desktop, and an unanchored `bash` also matches `bash_output`. Snowflake documents the Cortex Code CLI as matching case-sensitively against lowercase names too (CLI 1.2.46 also fired PascalCase matchers in our probe), so the same file works there. Quote the plugin root in commands (`"${CORTEX_PLUGIN_ROOT}/hooks/…"`), because install paths can contain spaces. `plugins/cortex-code/tests/test_hooks_config.py` lists every expected handler; update it when you add one.

**Codex hooks are registered in two places**: `plugins/codex/hooks/prevent/hooks.json`, which the plugin manifest points at, and the project-level `.codex/hooks.json` that `plugins/codex/scripts/install.sh` writes. Change both together. Codex runs each command through a shell with `PLUGIN_ROOT` set to the plugin directory (it doesn't set `CODEX_PLUGIN_ROOT`), so write `python3 "${PLUGIN_ROOT}/hooks/prevent/…"`, quoted, because install paths can contain spaces. A matcher made only of letters, digits, `_` and `|` matches tool names exactly: Codex sends `Bash` for shell commands and `apply_patch` for its own patch tool. `bash_hook.py` handles both PreToolUse matchers, and `post_edit_hook.py` handles PostToolUse `apply_patch`. `plugins/codex/tests/test_hooks_config.py` runs the registered PreToolUse, PostToolUse and Stop commands the way Codex does (not the installer's SessionStart telemetry command); update its `EXPECTED` list when you add one.

**Cortex commands become skills in the CoCo Desktop build**, because Desktop has no commands. The builder:
- converts only the command paths the manifest's `commands` lists, and names each skill after the command's `name` frontmatter, or its filename when there is none;
- drops a command whose name matches a skill's `name`, since the skill already covers it;
- names it `<command>-cmd` when a skill folder already has the command's name;
- fails the build on a command with an empty body, or on two commands with the same name.

Check what your command turns into with the local build under [CoCo Desktop build](#coco-desktop-build).
