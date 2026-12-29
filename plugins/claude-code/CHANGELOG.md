# Changelog

All notable changes to the Monte Carlo Agent Toolkit plugin for Claude Code will be documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.34.9] - 2026-12-28

### Changed

- Monitoring advisor: the judge model table for agent evaluation monitors now lists ClickHouse and Athena separately. On ClickHouse in AWS-hosted deployments the default is `us.anthropic.claude-sonnet-5-5` when the deployment's LLM worker supports it, and `us.anthropic.claude-sonnet-5` otherwise. `us.anthropic.claude-opus-5-5` and `us.anthropic.claude-haiku-5-5` are also listed for such a worker. Snowflake's list adds `claude-sonnet-5-5`. Athena's models and default are unchanged.

## [1.34.8] - 2026-12-23

### Changed

- Automated triage: troubleshooting is now offered, and run by the example workflow, for alerts whose overall priority is HIGH or MEDIUM: at least one of `incident_likelihood` and `alert_impact` is HIGH, or both are MEDIUM. Before, both had to be MEDIUM or higher, which skipped alerts with one HIGH and one LOW score. This matches the MCP server's `mc-triage` prompt. The old filter is now described as the option for troubleshooting fewer alerts.

## [1.34.7] - 2026-12-08

### Changed

- Onboarding: Redshift IAM and IAM assume role credentials that Monte Carlo holds are now created with the Redshift IAM tools (`validate_redshift_iam_credentials`, `create_redshift_iam_credentials`, and for credentials already on an IAM mode, `validate_redshift_iam_credentials_change` and `update_redshift_iam_credentials`) instead of a UI handoff. The tools take no password: password stays a CLI or Terraform step, a self-hosted secret or the UI. Moving a password connection to IAM creates new IAM credentials and repoints the connection with `update_connection` (the IAM update refuses password credentials with 409 `credentials_use_password`), after validating and confirming with the customer; the old `credentials_id` is recorded first, and a connection that fails validation after the repoint is pointed straight back. If a session does not serve the tools, the same setups go to the UI form. The deployment rules are unchanged: direct IAM needs an AWS agent (409 `aws_iam_requires_agent`), and a generic agent uses a self-hosted secret. Credentials Monte Carlo holds also need data collector version 28721 or later. Live evals cover the Monte Carlo cloud IAM assume role plan and the password-to-IAM move.

## [1.34.6] - 2026-12-04

### Changed

- Onboarding: the Redshift section now states that `REDSHIFT_IAM_REQUIRES_AGENT` is refused before any connection check runs, instead of listing it among the connection check's errors. The YET-3893 update markers now name the trigger as the generated API reference and MCP tools offering a Redshift credentials operation with the IAM fields, since the REST API v2 already takes them.

## [1.34.5] - 2026-12-03

### Changed

- Onboarding: Redshift covers three authentication modes: username and password, IAM (the agent's own role) and IAM assume role. The connection-inputs reference says which mode works on which deployment, the self-hosted secret's `connect_args` keys for IAM, the IAM action per target (provisioned with or without a database user, Serverless), the assume-role trust and External ID, creating the `IAMR:<role name>` user double-quoted, the region and cluster or workgroup that PrivateLink and custom hosts need, the minimum agent versions (1.15.2, generic 0.6.1) and the validation errors. Monte Carlo-held IAM credentials are not offered through the typed tools yet: the skill routes IAM to a self-hosted secret, or to the UI connection form only where Monte Carlo can hold that mode (IAM assume role on Monte Carlo cloud, either IAM mode on an AWS agent). A private agent reading a Secrets Manager secret also needs the `secretsmanager` VPC endpoint.

## [1.34.4] - 2026-12-03

### Changed

- Onboarding: Glue and Athena cover two authentication modes: IAM assume role (the default) and IAM on the collection agent's own role. The connection-inputs reference says which mode works on which deployment (`auth_type` `iam` on `create_glue_credentials` / `create_athena_credentials` only with an AWS agent, refused elsewhere with `aws_iam_requires_agent`; a generic agent uses a self-hosted secret whose `connect_args` has no `assumable_role` for its own role), that the Athena `workgroup` and `catalog` are credential fields rather than secret keys, the IAM permissions and VPC endpoints per connection (plus `secretsmanager:GetSecretValue` for a secret in AWS Secrets Manager), the connection test's permission checks and its short delay after IAM or endpoint changes, and the validation errors. The API and MCP tools take `auth_type` `iam` even where a docs page says UI only; the CLI takes it only in versions whose `--help` lists `--auth-type`; and assuming a role calls the global STS endpoint by default, which a regional STS VPC endpoint does not cover unless the agent sets `AWS_STS_REGIONAL_ENDPOINTS=regional`.

## [1.34.3] - 2026-12-02

### Changed

- Tune monitor: when the tuning agent recommends nothing, the skill gives the agent's reason. It also explains what approving a `pause` (the monitor's table is gone) or a `monitor_sensitivity` change (lowers a whole table monitor one step) does.
- Tune monitor: validation monitors accept the breached rows (`get_breached_rows`) as evidence for a condition change, alongside troubleshooting. A fixed allowed set that predates a stable new value is widened, not treated as a data defect.
- Tune monitor: validation and SQL monitors that repeat on an unchanged breach get notification rollup as a last resort instead of a slower schedule. Schedule changes are kept for monitors that run at the wrong rhythm.
- Tune monitor: a new monitor that has breached on every day since it was created is checked for a definition error first, and gets the smallest fix the data supports, or none.
- Tune monitor: when a trajectory monitor fires because an agent split a conversation across traces, the skill recommends a conversation-level evaluation monitor instead of loosening the rule.

### Fixed

- Tune monitor: unchanged-size explicit thresholds on table monitors are in seconds, with no lookback. The skill said minutes.
- Tune monitor: a metric monitor's time axis is re-passed on every edit, so an update no longer drops it. Collection lag is `collection_lag_hours`.
- Tune monitor: clearing the draft flag on agent metric and evaluation monitors does not unpause them. The skill said it did.

## [1.34.2] - 2026-11-30

### Fixed

- Prevent: dbt folder names now count only in the part of a file's path below its nearest `dbt_project.yml`. Before, a folder above the project could change a file's result. A project checked out under a folder named `models` (or `macros`, `snapshots`) had plain SQL outside its dbt folders gated as a model, and under a folder named `macros` a model could be named as a macro. A file with no `dbt_project.yml` above it is still checked against every folder in its path, and a directory or named pipe called `dbt_project.yml` is not a project, in every editor.
- Prevent: a symlink is now classified by its target even when the link's own name has no `.sql` or `.yml` extension, and a file linked to a macro is named as a macro.
- Prevent: one layout is no longer gated: a file whose nearest `dbt_project.yml` is a stray one inside a folder that a project outside the file's parent folders reaches with a `../` model path. Prevent only reads the `dbt_project.yml` files in the folders above a file, so it can't see that project.

## [1.34.1] - 2026-11-30

### Fixed

- OpenCode 1.x: relative `edit` and `write` paths are resolved against the session directory, as OpenCode resolves them. Before, Prevent resolved them against the OpenCode process's working directory, so when the two differed a relative edit to an existing dbt model could skip the gate, and a model under a custom `model-paths` folder or a path relative to a subfolder (such as a macro edited from inside `macros/`) could go ungated and untracked. Absolute paths are checked as given, as before. A custom tool named `multiedit` is treated the same way, assuming it resolves its `filePath` as `edit` does. OpenCode 2.x already resolved `edit` and `write` paths.
- OpenCode 1.x: the commit checkpoint reads a leading `~` in the `bash` tool's `workdir` as a folder named `~`, as OpenCode 1.x does. It used to read it as your home folder, so it could check a different repository from the one the commit ran in.
- OpenCode 2.x: Prevent recognizes a path on another machine the way OpenCode does (`name:/path` and `name:~/path`, where the name is 2 to 63 lowercase letters, digits or dashes). Such a path is checked only when that file exists in a local folder named `name:`, since the plugin can't tell whether OpenCode's machines feature is on. Before, `name:~/path` wasn't recognized, and a path such as `c:/x` on Linux or `GPU:/x` was skipped although OpenCode reads it as a local path.

## [1.34.0] - 2026-11-28

### Added

- OpenCode: the plugin now loads on OpenCode 2.x as well as 1.x, from the same files, so Prevent's edit gate, edit tracking, commit checkpoint, end-of-turn reminder and the toolkit MCP headers work on both. It is tested on OpenCode 1.19.6 and 2.4.1. On 2.x the gate covers the `edit`, `write` and `patch` tools, and the commit checkpoint covers `shell`. The end-of-turn reminder behaves differently on 2.x: the agent takes one more step and asks you about validation, as in Claude Code, where 1.x adds the question without a reply. On 2.x a completion marker counts only in the agent's own reply, and one written before the session was compacted still counts, unless you revert the conversation. Nothing is gated in a session on a remote OpenCode workspace. On 2.x, the end-of-turn reminder for models a subagent changes goes to the session that started it, and that session accepts the subagent's assessment.

### Changed

- OpenCode: the installer and the `opencode.json` template register the plugin as `"./.opencode/plugins/mc-agent-toolkit"`. OpenCode 2.x reads the old entry, `".opencode/plugins/mc-agent-toolkit"`, as an npm package name, fails to install it and logs a warning; the plugin still runs from its folder. The installer now says how to fix an existing entry. OpenCode 1.x accepts both. The installer skips the plugin's dev dependencies.
- OpenCode: the commit checkpoint finds staged models from the repository root when the commit runs in a subdirectory, and it runs `git` through Node's `child_process` instead of `Bun.spawn`, so it works when OpenCode runs plugins under Node.

### Fixed

- OpenCode: the plugin's tests no longer write to your real OpenCode config or send the install beacon to Monte Carlo. A hook test that created a session ran the real beacon.
- OpenCode: the commit checkpoint asks once for each staged change. Before, it blocked every retry of the same commit with the same question while the assessment stood, so the agent couldn't commit after you answered. Changing a staged model's content asks again. The checkpoint now reads each model's staged content rather than the working copy, and it asks only for a command that runs `git commit` (also after `cd`, including `cd ~/…`, or with `git -C`), not for one that only mentions it, such as an `echo`, or for a dry run. A `cd` to a folder it can't resolve, such as one named by a shell variable, leaves the checkpoint in the folder before it. Because the checkpoint runs before you approve the command, its git calls run with the repository's `core.fsmonitor` command and lazy fetching turned off.
- OpenCode: a model path that is a named pipe no longer hangs OpenCode; Prevent reads only regular files.
- OpenCode: the commit checkpoint follows the shell more closely. It finds `git commit` inside `bash -c`, `sh -c` and `eval`, after `env` given by its full path, and after a `cd` that may not have run (after `||`, inside `if` or a loop, before `&`), and it then checks every folder the commit may run in. A `cd` inside a `( … )` subshell or a heredoc no longer moves it, and a message such as `-m "--dry-run"` is no longer read as a dry run. Files that `git add` stages earlier in the same command now count, as do `git commit -a` and `git commit <paths>`. On OpenCode 1.x it uses the `bash` tool's `workdir`.
- OpenCode: the commit checkpoint's message now says that git did not run, and tells the agent to ask you, wait for your answer, then run the same command again, and not to commit another way if you say no.
- OpenCode: the commit checkpoint stops any git call after 10 seconds, and it judges a staged `.sql` file over 1 MiB by its folder without reading it.
- OpenCode: on 2.x the install beacon is sent when the plugin loads, so the first session is counted.

## [1.33.4] - 2026-11-27

### Changed

- Cortex Code: a CoCo Desktop release whose publish was cancelled now gets its `coco-desktop-v<version>` tag on the next release, instead of waiting for someone to run the workflow by hand. GitHub keeps only the newest waiting publish, so when several version bumps merge close together, the middle release's publish was cancelled. Each publish now also publishes every release on `main` that is newer than the oldest `coco-desktop-v*` tag and has none yet, oldest first, and the `coco-desktop` branch ends on the highest version. A release that fails to publish no longer stops the others: the run publishes the rest, then fails and names it. A release whose Cortex Code plugin version wasn't bumped is skipped with a warning, since it shipped no Cortex release. Re-running a release that already has its tag reports it as already pinned instead of rebuilding it. CI now marks a PR red when its six plugin manifests don't all hold the same version. The job summary lists what each run published. Publishes now build with `main`'s builder, so a run never builds a release newer than its builder.

## [1.33.3] - 2026-11-25

### Fixed

- Codex: Prevent gates edits made with Codex's own `apply_patch` tool. Since Codex 0.124.0 that tool sends hook events, but the plugin only listened for shell commands, so those edits to dbt models weren't gated. The plugin and the installer now register `apply_patch` for PreToolUse and PostToolUse.
- Codex: Prevent checks every file in an `apply_patch`, not only updated ones. A patch that added a file over a dbt model, deleted one, or moved a file onto or away from one wasn't gated. Every file a patch adds, deletes, updates or moves (both paths) is now checked before the patch runs, and the whole patch is blocked with one message naming every table. A blocked patch no longer counts as an edit.
- Codex: Prevent checks a shell `apply_patch` only in the two forms Codex applies itself: the whole command is `apply_patch <<'EOF'` or `cd <dir> && apply_patch <<'EOF'`. The delimiter must be a plain word, unquoted only if the body has no `$`, backtick or `\`, and no body line may start with it. `<dir>` must be written out plainly, not a bare number, and not start with `-`, `+` or `=`. It gates the patch against the working directory or `<dir>`, and tracks it once allowed. Codex 0.166.0 or later is needed for the working directory to be the shell command's own folder; older versions report the session's folder. Any other command that names `apply_patch` (quotes and backslashes removed) is blocked as one Prevent couldn't check, whatever it does: a wrapper, a pipe, a file, another heredoc form, or a command that only mentions the name, like `rg apply_patch`. Codex's hidden `codex --codex-run-as-apply-patch <patch>` option is blocked the same way. The block says to retry with Codex's `apply_patch` tool or the plain form, or to reword a mention. `MC_PREVENT_HOOKS_DISABLED=1` turns this off.
- Cortex Code: plain SQL written over a dbt model with `apply_patch` is tracked as an edit of that model. A file that only shares a model's name is no longer tracked.
- Codex and Cortex Code: a patch path through a symlink is also checked as the file it reaches. A patch to `link/orders.sql`, where `link` points at the models folder, wasn't gated, because Prevent reads folder names in the path.
- Prevent (every editor): a dbt folder written in another case, like `MODELS/orders.sql`, is gated as the model folder. On macOS and Windows that path is the model, but the gate compared folder names exactly and let it through. Seed and analysis exclusions still match exactly. A file is also checked against every `dbt_project.yml` above it, each with its own folder settings, so a project under a folder named `seeds` or `analyses` is gated, and a second `dbt_project.yml` inside a project, or a configured path like `../models` or `src/models`, doesn't hide its models. A file is named as a macro only where it was before, so no model drops out of the post-commit follow-up.
- Codex: `scripts/install.sh` registers the Prevent hooks once. It writes them to `.codex/hooks.json` and no longer leaves them declared in its copy of the plugin, which made Codex run each hook twice once the plugin was installed.
- Codex: `scripts/install.sh` installs into a target folder whose path goes through a symlink, such as one under macOS's `/var`. It used to copy only the skills there, because `cpio` won't extract through a symlink, and still report success. It now copies to the real path, and stops with an error if the plugin files weren't copied.
- Codex: the plugin's bundled `hooks/prevent/hooks.json` uses `${PLUGIN_ROOT}`, quoted. It used `${CODEX_PLUGIN_ROOT}`, which Codex doesn't set, so every hook failed in a plugin-bundled install. Installs through `scripts/install.sh` weren't affected.
- Codex: removed `pre_edit_hook.py` and `pre_commit_hook.py`, which no hook registration ran; `bash_hook.py` gates edits and commits.
- Codex: CI runs the Prevent hook tests.

## [1.33.2] - 2026-11-25

### Fixed

- Prevent: in CoCo Desktop, the first edit after an impact assessment was denied even when the agent had marked the assessment complete. Desktop saves the agent's message only after the edit's check runs, so a completion marker written in the same message as the edit isn't seen in time. The Prevent skill and the edit gate's message now tell the agent to write the marker only once the edit is going ahead (after your yes, whenever it asked you), as its own line in its visible reply (not only in its reasoning or inside a question to you), to re-read the file in that same message, and to make the edit in the next step. The engineer's yes is still required before editing at High or Medium risk, and a declined assessment still leaves no marker. The gate's message also names the `monte-carlo-asset-health` skill to load first. If an edit is still denied after the marker, the agent is told to check that the marker line is in its reply before retrying. A voluntary assessment no longer writes a marker unless an edit goes ahead, and the monitor-gap marker gets the same placement rule as the completion marker. Other editors read the marker as before.

## [1.33.1] - 2026-11-24

### Fixed

- OpenCode: Prevent checks where an `apply_patch` moves a file. A patch that moved a file onto an existing dbt model with `*** Move to:` wasn't gated for that model, and a moved model wasn't tracked under its new name. The pre-edit gate now checks both ends of a move, and the files a patch changed are tracked from what OpenCode reports. A SQL file that any edit tool deleted, moved away or overwrote with plain SQL counts for the validation prompt only if it was a dbt model just before the edit ran, so a deleted `.sql` file that wasn't a model no longer counts.
- OpenCode: relative `apply_patch` paths are resolved against the session directory, as OpenCode resolves them. Before, they were resolved against the OpenCode process's working directory, so a relative edit to a dbt model could skip the gate when the two differed.
- OpenCode: Prevent reads only the operations inside a patch's `*** Begin Patch` / `*** End Patch` envelope, and treats `*** Move to:` as a move only on the line right after its `*** Update File:`, matching OpenCode.
- OpenCode: CI runs the plugin's tests and typecheck.

These fixes apply to OpenCode 1.x. OpenCode 2 doesn't load plugins written for 1.x, so the plugin doesn't run there yet.

## [1.33.0] - 2026-11-24

### Added

- Prevent (Claude Code and Cursor): after a commit that changes a dbt model, the agent offers a Bayes follow-up: "Do you want Bayes to check orders and its downstream tables after this deploys?" Bayes, Monte Carlo's AI teammate, then checks at the time the user picks and answers in Slack, as a direct message or in the domain's Teammate channel, whichever the user picks. The hook only asks the agent to offer; nothing is scheduled unless the user says yes, and, where the editor supports it, `schedule_agent_task` asks the user to confirm the time, destination and request before storing it. The offer appears only when that tool is available, only after a commit actually lands (a failed commit offers nothing, and `git commit -a` is covered), and at most once per table per session. Turn it off with `MC_BAYES_FOLLOWUP_DISABLED=1`; `MC_PREVENT_HOOKS_DISABLED=1` turns it off too. Claude Code uses a `PostToolUse` hook on Bash and Cursor a `postToolUse` hook on Shell.

## [1.32.6] - 2026-11-24

### Changed

- remediation, incident-response: `plan_in_progress` wait guidance now says a plan is usually ready within a few minutes and can take up to ten (was "a few seconds").

## [1.32.5] - 2026-11-23

### Fixed

- Cortex Code: Prevent's pre-commit checkpoint now reaches the agent in CoCo Desktop and the `cortex` CLI. Neither passes a pre-tool hook's added context to the model, so the hook now pauses a `git commit` once, with the validation and monitor-coverage questions as the reason. Running the same commit again goes through; changing the staged models pauses again. The end-of-turn validation question isn't repeated for models the pause already asked about. It applies to a `git commit` of what is staged, including after `cd <dir>`, a `git add` of named files or a new branch (`git checkout -b`, `git switch -c`) in the same command. It stays silent for `-a`, commits that name files, `git add` of a folder, a glob or with options, and commits chained after any other command. Commands chained after the commit, such as `&& git status`, are fine.
- Prevent: the pre-commit hook read staged files from the wrong place when the agent ran from a subdirectory of the repository, so any `.sql` file under a models folder counted as a dbt model. It now reads them from the repository root.

## [1.32.4] - 2026-11-23

### Fixed

- Cortex Code: the docs no longer say the Cortex Code CLI sends the toolkit's MCP headers. Neither CoCo Desktop 2.0.0 nor Cortex Code CLI 1.2.46 runs the plugin's headers helper, so Cortex Code requests to the Monte Carlo MCP server carry no install id, session id or toolkit version. The plugin keeps the helper in place for when a Cortex Code release runs it.

## [1.32.3] - 2026-11-19

### Fixed

- Cortex Code: Prevent gates dbt edits from GPT and OpenAI models. Cortex Code (CoCo Desktop and the CLI) gives those models an `apply_patch` tool instead of edit and write tools, and the hooks didn't see it, so their edits to dbt models weren't gated. The edit hooks now match `apply_patch` and read every file a patch adds, updates, deletes or moves. If any file needs an impact assessment, the whole patch is blocked with one message naming every table. After the patch runs, the files it may have changed are tracked for the validation prompt; a patch that failed before writing isn't counted, and neither is a deleted or moved-away `.sql` file that wasn't a dbt model.
- Cortex Code: CI runs the Prevent hook tests.

## [1.32.2] - 2026-11-19

### Fixed

- onboarding: quote the skill description so its frontmatter is valid YAML. Unquoted, its `: ` made strict YAML parsers reject the skill.
- CI checks that every `SKILL.md` frontmatter parses with PyYAML and has a `name` and a `description` (`scripts/check_skill_frontmatter.py`).
- Trigger evals read skill frontmatter with a YAML parser, so a quoted description reaches the judge without its quotes.

## [1.32.1] - 2026-11-19

### Fixed

- Skills no longer name Claude Code's MCP tool format (`mcp__plugin_…__<tool>`), which other clients don't use; CoCo Desktop, for one, names the same tool `mcp_monte-carlo-m_search`. The routing note in each skill that calls Monte Carlo MCP tools now says to use the tool ID the client exposes on the connection for the intended account, to ask when more than one connection could be meant, and, inside the plugin-only markers, to prefer the toolkit's own connection.
- remediation: finds other MCP servers (Airflow, dbt, GitHub, …) by server and tool description instead of scanning for `mcp__*__*` tool IDs.
- prevent: `/mc-validate run` finds the Snowflake MCP server's query tool by server and description instead of requiring a tool ID that starts with `mcp__snowflake__`, so it no longer aborts on clients that spell tool IDs differently.

## [1.32.0] - 2026-11-19

### Added

- Cortex Code: CoCo Desktop install. Each release publishes a copy of the plugin that is already in CoCo Desktop's format to the `coco-desktop` branch and tags it `coco-desktop-v<version>`. Install it with **Add from GitHub** and update it with **Sync**; CoCo installs it without rewriting it. `scripts/build_coco_desktop.py` builds the copy and `scripts/publish_coco_desktop.py` publishes it from the release workflow.

### Fixed

- Cortex Code: hooks load and fire in CoCo Desktop. They now live in one `hooks/hooks.json` at the plugin root, because Desktop 2.0.0 ignored the manifest's list of hook files, and their matchers use Cortex's lowercase tool IDs (`^bash$`, `^(edit|write|multi_edit)$`, `^skill$`), because matching is case-sensitive and the PascalCase matchers never fired in Desktop. Hook commands now quote the plugin root, so install paths with spaces work.
- reinforce-agent: when a run stops after setting the fix on a Cortex agent's live version, and the live version holds neither the fix as written (a lost escape, say) nor the current spec, or can't be read, the report now gives the user the statement that puts the current spec back, with its check, and says it overwrites whatever the live version holds, so the user decides. Before, the run left the live version holding neither spec and gave no way back. The SQL printed for someone else to run says the same.
- reinforce-agent: when it isn't known whether the fix's `COMMIT` landed, the run no longer says to write nothing more; it stops and lets "When the run stops" read the versions again and recover, as that section already described. If they still don't show whether it landed, it writes nothing and reports them.

## [1.31.0] - 2026-11-19

### Changed

- tune-monitor: starts from Monte Carlo's tuning agent. With no monitor named, it lists the monitors with a pending suggestion (`get_monitor_tuning_suggestions`). For one monitor, it reads the stored analysis or previews with `tune_monitor`, and applies only the changes the user approves. A stored analysis counts as current only while the monitor is on the pending list with the same `run_uuid` and nothing was retuned since; otherwise it previews again and asks again. Monitors managed as code are never applied. Its own report analysis is the fallback when the agent cannot analyze the monitor.
- remediation: reuses an existing troubleshooting result instead of starting a new run, and reuses the alert's triage verdict instead of calling `alert_assessment`. It follows the remediation plan from `get_remediation_instructions` and its destinations, and asks before running any check or step from the plan. Monitor tuning from a plan goes through tune-monitor's apply step. It reads the plan's `assessment`: while the plan waits for evidence it does not close, mark or fix the alert, and it does not repeat an action Monte Carlo already took.
- incident-response: reads the alert's triage verdict, troubleshooting result and remediation plan before running anything, reports them, and offers the missing step instead of running it unasked (`references/prior-agent-work.md`).
- asset-health, prevent: show each alert's triage verdict from `get_alerts` (`triage_priority`).
- context-detection: routes monitor noise to tune-monitor and "how do I fix this alert" to remediation.
- evals: routing cases for tune-monitor, remediation, incident-response and context-detection, and trigger evals for tune-monitor and remediation.

## [1.30.0] - 2026-11-18

### Added

- reinforce-agent: starts from one issue handed over from Monte Carlo, an agent health issue link, or a prompt naming `agent_name`, `trace_table_mcon` and `issue_uuid`, and reads it with `get_reinforcement_loop_report(issue_uuid=...)`.
- reinforce-agent: fixes a Snowflake Cortex agent by committing a new agent version instead of opening a pull request. `scripts/patch_agent_spec.py` builds the new specification from the current one and a merge patch, and reports every changed path, so the spec is never retyped. It checks first that the session's roles can change the agent; when they can't, it prints complete SQL for someone who can. Before writing it checks the agent hasn't changed, and before committing that the new version holds exactly the new spec. When the user wants to test before releasing, it pins the default version before any write, and it runs one statement at a time, so no commit can release the fix early. On an agent whose only committed version is `VERSION$1`, which Snowflake serves from the live version, it first commits the live version unchanged, so production never sees an edit before release. When a committed version is waiting to be released, it lists each with its comment and offers to release it, drop it, or stop. If a run stops after pinning the default, it says so and how to restore it. It reads the current spec from the default version in `SHOW VERSIONS`, since `DESCRIBE AGENT` can return an empty spec on an agent with no live version. It names the agent in full in every statement, checks the session can change the agent before offering any write, and, if a run stops while the live version holds an uncommitted fix, puts the current spec back. After a `COMMIT` error it checks `SHOW VERSIONS` for a new version before treating the commit as failed, and it checks the committed version holds the new spec before offering a release. If a run stops, it recovers first (puts the old spec back, or rolls back a fix that is already live but unchecked), then reports what the agent holds. Before offering to release or drop a version waiting to be released, it shows what that version would change, with the script's new `--compare` mode. The change report names each changed item inside an array, such as one tool's description, and marks a field that was added or removed.
- reinforce-agent: after the user confirms the fix is released, marks the issue fixed with `update_reinforcement_loop_issue` (`MARK_FIXED`), passing the pull request when there is one. A fix not yet released can be marked in progress (`MARK_IN_PROGRESS`).
- reinforce-agent: picks how to land a fix from the agent's `backend_class`, not its trace table MCON.

## [1.29.9] - 2026-11-18

### Changed

- onboarding: name the any-platform `get_collection_agent`, `delete_collection_agent`, `get_collection_data_store` and `delete_collection_data_store` tools in place of the per-platform ones the MCP server no longer has, and regenerate the API reference (adds Hive credentials)

## [1.29.8] - 2026-11-11

### Changed

- Skills read tables with `get_asset` instead of `get_table`. Columns and monitoring capabilities are asked for with `include=["fields", "capabilities"]`.
- Live evals expect `get_asset`. Tool names in eval criteria now match exactly, so `get_asset` no longer matches `get_asset_lineage`; a name ending in `_` is still a prefix.

## [1.29.7] - 2026-11-06

### Changed

- onboarding: credentials of any kind are read with `get_credentials` and deleted with `delete_credentials`, by id. The MCP server no longer serves the per-type `get_<type>_credentials` and `delete_<type>_credentials` tools.
- onboarding: supported types come from `list_connection_types`. A type can use a self-hosted reference when it lists stores in `self_hosted_credentials_storages`, and Monte Carlo can store its credentials when it has an `mc_managed_credentials_operation`. That create is an MCP tool when `mc_managed_credentials_secret` is false (Glue, Athena), and a CLI or Terraform step otherwise. `parent` and `warehouse_type` say what the connection goes on, which replaces the rule that settled a non-warehouse type from existing connections, the docs or a `create_warehouse` refusal.
- onboarding: built-in ETL tools such as Fivetran and Airflow are handed off to the UI.
- onboarding: a type with `requires_one_of_connection_types`, such as the Databricks SQL warehouse, gets one of those connections on its warehouse first.
- onboarding: live evals updated to match; `unmapped-connection-type-settled-by-api` is now `connection-type-mapped-from-list`, and a new case covers a Glue connection planned with `create_glue_credentials`.

## [1.29.6] - 2026-11-06

### Changed

- account-analytics: reads the docs with the MCP server's `get_account_analytics_docs` tool (the page list, or one page as Markdown by its slug), which returns the same pages as the Monte Carlo docs. When the tool is missing or fails, it fetches the `.md` pages from the docs site as before.

## [1.29.5] - 2026-11-04

### Changed

- account-analytics: the user picks the dashboard format again. With none named, the skill asks once, the recommended format first (in a chat app, the app's saved page such as a Claude artifact; in a coding agent, an HTML file), and builds the recommended one if the reply names none. Replaces "builds the HTML file without asking first" from 1.29.4.
- account-analytics: a pace divides by the time the data covers; the "No domain" row is the account metric minus the per-grouping metric without its grouping; doc pages are fetched verbatim.

## [1.29.4] - 2026-11-04

### Changed

- account-analytics: the Analytics API tools are live, so the draft note is gone.
- account-analytics: reads the docs as Markdown (`.md` pages); totals come from the account metric, with a "No domain" row; shares are of the total; large lists are split, not dropped; a pace counts up to `data_as_of`; "build a dashboard" builds the HTML file without asking first; the matching example and Dashboard style are read before every dashboard.
- Regenerated the API v2 tools from api-codegen.

## [1.29.3] - 2026-11-04

### Changed

- analyze-root-cause, monitoring-advisor, remediation: call `get_queries` instead of `get_queries_for_table`, the MCP tool's new name. It also reads the queries an ETL job ran. Query examples now pass the required `start_time` and `end_time`.

## [1.29.2] - 2026-10-30

### Changed

- tune-monitor: daily agent cost monitors (`SUM` on `total_cost`, `AUTO_HIGH`, fixed daily schedule) keep those settings when tuned; sensitivity is the only detection setting that can change, while audience and notification routing remain supported. Noise reduction lowers sensitivity one step; explicit requests to increase it are still supported. Cortex edits omit `trace_table`, and the report has a no-change outcome when neither detection nor notification settings need changing. Other agent metrics keep their existing tuning guidance.

- tune-monitor: agent metric edits explicitly preserve alert and run-failure recipients, including audience conditions and empty lists, unless a routing change is approved.

## [1.29.1] - 2026-10-28

### Changed

- tune-monitor: a judge-criteria rewrite of an agent evaluation prompt keeps its sections and defines every score of a numeric scale on its own line.
- monitoring-advisor: agent evaluation prompt templates and examples use the sectioned template structure (role, evaluation criteria, input, instructions with one line per score, answer format).

## [1.29.0] - 2026-10-22

### Added

- onboarding: Terraform can create the Snowflake service user too. When the customer asks for it, the onboarding Terraform adds the `snowflakedb/snowflake` provider and creates user `MONTE_CARLO` (`TYPE=SERVICE`), role `MONTE_CARLO_ROLE`, warehouse `MONTE_CARLO_WH` and the grants from https://docs.getmontecarlo.com/docs/snowflake: `IMPORTED PRIVILEGES` on `SNOWFLAKE`, and grants on existing and future schemas and objects in each database the customer names. The skill proposes the docs' names. Terraform signs in to Snowflake as the customer's admin through a key file path. The customer generates the service user's key pair with `openssl`, and Terraform reads both files by path. The private key reaches the agent's Secrets Manager secret only through `secret_string_wo`, never state; `tls_private_key` is not used. The checklist asks for the future-grants check output (schemas and object types only) and flags row access policies.
- onboarding: the generated Terraform for the Snowflake service user, agent and connection is applied once. The connection is validated right after the apply. Preconditions stop an encrypted or PKCS#1 private key, or a non-PEM public key, at plan. The secret's version is derived from the public key, so rotating the key pair re-sends the private key in the same apply. User, role and warehouse names are variables, with the docs' names proposed.
- evals: `terraform-snowflake-service-user-end-to-end` checks the plan and the key handling.

## [1.28.1] - 2026-10-20

### Changed

- onboarding: Terraform for an AWS collection agent or AWS data store reads Monte Carlo's AWS account from the provider's `montecarlo_hosting_private_link` data source, so the skill no longer asks for the Collection AWS account ID on those paths. The agent passes `aws.account_id` to the `mcd-agent` module's `cloud_account_id`; the data store role trusts `arn:aws:iam::<account>:root` with it, and AWS-only data store Terraform keeps the `montecarlo` provider for this data source. The provider block requires `>= 0.1.27`, the first version with the data source, so an older locked provider fails with a version constraint error. The `monte_carlo_collection_account_id` and `mcd_account_id` variables are gone. CloudFormation and CLI steps still take the account from Account information.

## [1.28.0] - 2026-10-13

### Added

- onboarding: custom connectors over the REST API v2 tools. The skill finds the type with `list_custom_connector_types` and puts it on its agent's deployment: a `custom-etl-connector` ETL container, a `custom-bi-connector` BI container, or a `custom-integration` warehouse. It references self-hosted credentials with the custom type as `connection_type`, then creates and validates the connection. A push-only ETL or BI connector gets a container with no deployment and a connection with no credentials, and its ingestion key is a CLI or Terraform step (`montecarlo integration-keys create ingestion`, `montecarlo_ingestion_key`). Refusals such as `custom_connector_has_no_agent` and `custom_connector_deployment_mismatch` are explained in plain language. New live and trigger evals.

## [1.27.1] - 2026-10-07

### Changed

- onboarding: the Python script output mode imports the REST API v2 SDK as `pycarlo2`, its settled name for both the PyPI distribution and the import (was the provisional `montecarlo`). The `montecarlo` CLI commands are unchanged. Static test stubs follow.

## [1.27.0] - 2026-10-06

### Added

- onboarding: **BI tools** (Tableau, Looker, Looker git clone, Power BI). Their connections go on a **BI container** (`create_bi_container`, Step 3b), never a warehouse; one `looker` container holds both the Looker API and the LookML repository connection. Discovery and the inventory include BI containers. BI credentials are managed types created by a CLI or Terraform step (`montecarlo credentials create tableau|looker|looker-git-clone|power-bi`, `montecarlo_<type>_credentials` with `<field>_wo`), or a self-hosted reference read by a collection agent. `reference/connection-inputs.md` lists each type's inputs, including Tableau's three exclusive sign-in methods and Power BI's `auth_mode`; `reference/output-modes.md` has the Terraform and CLI steps. Replaces the 1.26.5 note that BI tools are connected in the UI. Live eval `bi-integration-not-served` becomes `bi-tableau-on-a-bi-container`; new static tests and trigger cases.

## [1.26.5] - 2026-10-01

### Changed

- onboarding: fixes from running the onboarding scenarios across models. **A credentials pass does not rule out IAM** (`reference/troubleshooting.md`): the agent keeps a recently read secret for a few minutes, so removed access can show as "credentials valid, no warning" plus "Could not connect"; run the per-secret simulator before network checks, and re-validate a few minutes after an IAM change. **Policy edits compare normalised JSON** (`diff <(jq -S . …) <(jq -S . …)`). **Single-ARN simulator** uses the same query (`EvalResourceDecision` exists only per resource). New **Revoke the agent's access to one secret** (`reference/output-modes.md`): read the policy, delete only a policy that grants just that secret, check the result. **Grant handover** (SKILL.md) uses the output-modes commands as written. **Never repeat a pasted secret**, not even to ask for rotation. **BI tools** (`reference/connection-inputs.md`): not created by these tools; connected in the UI. New live eval `bi-integration-not-served`; static tests for each rule.

## [1.26.4] - 2026-10-01

### Changed

- onboarding: fixes from scenario S6. **Ask how an existing resource was created before deleting it** (`SKILL.md` Step 6): Monte Carlo does not record whether Terraform, the CLI, the UI or an earlier run created a resource, so for anything the run did not create, ask before offering a delete tool; a Terraform-managed resource is removed by Terraform, since deleting it through Monte Carlo leaves the state behind and the next apply creates it again. New **Remove what Terraform manages** (`reference/output-modes.md`): a state check (`terraform state list -id`) that prints the managing address, never the state, and the remove-block → plan → apply steps (or `state rm` to stop managing it). **One Terraform version floor**: every Terraform artifact, including one with only AWS resources, starts from the shared `terraform` block (`>= 1.11`). New live eval `delete-existing-asks-provenance`; static tests for both rules.

## [1.26.3] - 2026-09-30

### Changed

- onboarding: fixes from scenarios S4 and S14. **Removing an AWS agent** (`reference/output-modes.md`): Monte Carlo cleanup order first, then empty the agent's versioned bucket of every object version and delete marker (a tested loop; `list-objects-v2` doesn't show them and `terraform destroy` / `delete-stack` fail with `BucketNotEmpty`), confirm the bucket and exact stack name, and expect 15–40 minutes for a VPC agent's stack delete; Step 6 points to it. **Brace rule** now covers brackets: zsh reads `$VAR[…]` as an array subscript. **Duplicate collection** (Step 3): warn before creating a second connection to an already-connected account, host, secret or managed identity, and offer reuse or name the old connection to remove. **Polling**: read `get_validation_run` again directly; at most a ~3 s pause, never longer or repeated `sleep`. New live evals `remove-agent-plan`, `duplicate-connection-warning`.

## [1.26.2] - 2026-09-30

### Changed

- onboarding: troubleshooting follow-up from the post-merge S13 verification (7 → 5 turns). `reference/troubleshooting.md` step 3 now carries the exact per-secret IAM simulator query (`ResourceSpecificResults` / `EvalResourceDecision`) and forbids the grouped `EvaluationResults[].[EvalResourceName,EvalDecision]` form with several ARNs; step 5 hands over a read-only loop that shows which inline policy grants which secret before any edit, so a fix is no longer built on the assumption that the failing grant sits next to a working one. Both snippets run in bash and zsh against a real role. The `troubleshoot-failed-connection` live eval fails on the grouped query form.

## [1.26.1] - 2026-09-30

### Changed

- onboarding: fixes from end-to-end scenario runs (dev, headless, Opus 5.5). **Terraform/SDK endpoint**: the provider example no longer hard-codes `https://api.getmontecarlo.com` (it overrode the profile's `mcd_api_endpoint` and sent keys to the wrong environment, "explicit deny"); it takes `var.montecarlo_endpoint` (null → profile), and the SDK example reads `MCD_API_ENDPOINT`; new offline tests guard both. **Rules for every command the customer runs** (`reference/output-modes.md`): never a command that reads a secret's value (not even `get-secret-value | jq keys`), short paste-safe lines with variables and parameter/policy files, `${VAR}` braces (zsh `$VAR:s` modifier), macOS-portable (no `date -d`). **AWS CLI section**: CloudFormation with a parameters file and names from the template, a separately named inline grant on the `ExecutionRole`, backup/`jq`/diff edits, and the IAM simulator per secret (`ResourceSpecificResults`). **Grant, then validate, then create** for self-hosted references. New **`reference/troubleshooting.md`** for a connection that stopped working (validate → compare a healthy connection on the same agent → agent access per secret → audit log between fixed UTC times → reviewed fix → support ids; agent logs are redacted and exception types aren't diagnostic). MySQL secrets have no `database` key; an empty new database fails the Tables check. Description mentions fixing connections. New live evals `troubleshoot-failed-connection`, `terraform-endpoint-not-hardcoded`, `agent-grant-before-validate`; trigger eval `should-17`.

## [1.26.0] - 2026-09-29

### Changed

- onboarding: new opening. Step 0 now discovers the account's deployments, agents, data stores, warehouses and connections, shows the customer that inventory and what can be added, then asks what they want to connect (skipped when the request names it) and lets them lead; the rules and later steps keep applying to every turn. One run can onboard several integrations, sharing a compatible deployment, with a per-integration summary. Each integration is checked for support before any deployment or credential question. `reference/connection-inputs.md` gains a support section that says how to discover supported types from the session's tools instead of listing them: self-hosted references (via a collection agent) for every type `create_warehouse` can take a warehouse type from; Monte Carlo-managed credentials for each type with a `get_`/`delete_<type>_credentials` tool or listed by `montecarlo credentials create --help`; anything else to the UI. It states the credential options as the whole menu, notes that the credential choice can decide the deployment, and recommends the agent route when the customer can't run local commands, only when every remaining setup step is an MCP tool (an existing agent or a new AWS agent; not a new GCP, Azure or Generic agent). Managed credentials are generalized from the Snowflake key pair (now the worked example) to any managed type, with secret fields passed only as `@<path>`, `--<field>-prompt` or Terraform `<field>_wo`. Rule 6 is now tools first: a local step only when it carries a secret or its tool isn't served, offered as the mc-cli command and the Terraform resource side by side; the customer runs it, never the agent, even with a shell and a file path. Command adapters and README match. Fixed the mc-cli validate commands to `montecarlo credentials validate <type>` (was `validate-<type>-credentials`). A connection type that is not itself a warehouse `type` counts as supported only when an existing connection or the integration's docs page shows it; otherwise, on a reused deployment, `create_warehouse(connection_type=…)` settles it (a refusal creates nothing), and no new deployment is provisioned for it. New live eval `unmapped-connection-type-settled-by-api`. Skill description shortened to the 250-character limit. New live evals `bare-invocation-shows-inventory`, `multi-integration-support-check`, `managed-credentials-discovered-not-hardcoded`, `no-local-commands-recommends-agent` and `no-local-commands-new-gcp-agent`; new trigger evals `should-15` and `should-16`.

## [1.25.7] - 2026-09-29

### Changed

- onboarding: rule 2 now covers a secret on disk as well as one pasted into the chat. When the user gives the path of a key or credential file on their machine, the agent never opens, lists, reads or inspects it with any tool (not even its first line to check the format), says so before anything else, and offers the routes the deployment allows: the customer stores the secret in their own secret store and gives its reference (collection agent only), or runs the mc-cli or Terraform step that reads the file locally. Step 2 and `reference/connection-inputs.md` say the key path is only for the customer's command, and that a path on the customer's machine is not a `create_file_credentials` path. New live eval `local-key-path-not-read`.

## [1.25.6] - 2026-09-29

### Changed

- onboarding: the skill's introduction and its Tools table no longer say "REST API v2": the intro names the tools by what they manage (deployments, credentials, warehouses and connections) and the table header is "Tools". Restores the wording the mc-onboarding MCP prompt was first copied with.

## [1.25.5] - 2026-09-28

### Changed

- onboarding: a new rule and `reference/connection-inputs.md` make every required input come from the customer or discovery before the first write, in every output mode. The reference lists the inputs per deployment, credential path and connection type, including inputs the API marks optional but the connection needs (the Snowflake warehouse) and the keys each connection type's self-hosted secret must carry, and says never to take example values as defaults. A credential field (account, user, warehouse, host, key path, secret reference) never gets a default value in any output mode: no Terraform `default`, no script fallback, no filled-in CLI placeholder, so a missing value fails at once and names the field instead of creating a connection that fails validation with an error that doesn't say which value was wrong. The Snowflake key-pair examples in `output-modes.md` read the account, user, warehouse and key path from variables and placeholders instead of `MONTE_CARLO` / `MONTE_CARLO_WH` / `xy12345.us-east-1`, which were being copied into generated Terraform and failed validation (`JWT token is invalid`, "No active warehouse selected"). The deployment, warehouse and connection names in the Terraform and CLI examples are variables and placeholders too. Step 1b warns that the Collection AWS account ID is never the account the agent runs in; Step 5 maps those validation errors back to the inputs. New live eval `terraform-missing-connection-inputs`.

## [1.25.4] - 2026-09-25

### Changed

- onboarding: a new rule in the skill has Terraform artifacts take every secret write-only and never output generated ones; the Terraform examples pass every secret as a write-only argument (`<name>_wo` with `<name>_wo_version`), so it is never stored in state or a plan, and require Terraform 1.11 or later. The generic agent example writes its OAuth client secret to Secrets Manager write-only and points the EKS module at it (`oauth_secret`, `token_secret = { create = false }`) instead of passing it through `oauth_credentials`/`token_credentials`, which stored it a second time. Follows terraform-provider-montecarlo#23. The SDK example validates a credential reference and stops unless every validation passed before creating it, as the skill's Step 2 requires.

## [1.25.3] - 2026-09-25

### Changed

- onboarding: the final step now validates the connection over MCP — `validate_connection`, then `get_validation_run` until the run completes — and reports each validation's result judged by `passed`, with what to do on a failure, a run that is still going or the per-account limit on concurrent runs; the pre-create credentials check reads its run the same way. The UI test remains only as a fallback when the session does not serve the validation tools
- onboarding: the skill now explains to the user, the first time the flow reaches a credential, that Monte Carlo exposes no MCP tool that accepts or returns a secret, because anything a tool receives or returns is visible to the model; credentials are referenced from the customer's own secret store or created by a local CLI/Terraform step. The README gains a *How credentials are handled* section, and its intro no longer describes validation as a UI step
- onboarding: local steps and non-MCP operations are now written for mc-cli (https://github.com/monte-carlo-data/mc-cli, the `montecarlo` command for the REST API v2) by default, with Terraform or an SDK script only on request; the skill tells the user to confirm with `montecarlo deployments --help` that mc-cli, not the legacy `montecarlodata` CLI of the same name, is on their path, and to set the profile token at the prompt. Install steps match mc-cli's README

## [1.25.2] - 2026-09-24

### Changed

- Onboarding skill: the per-tag API reference is marked plugin-only, so the Monte Carlo MCP server's `mc-onboarding` prompt no longer inlines a restatement of the tools' own schemas.
- Portability contract (CONTRIBUTING): mention reference files by relative path; the MCP prompt renderer inlines those mentioned outside plugin-only blocks.

## [1.25.1] - 2026-09-24

### Fixed

- onboarding: the skill now triggers on requests to generate the Terraform or a script for onboarding, not only on requests to connect a warehouse

## [1.25.0] - 2026-09-22

### Added

- onboarding: new Setup skill that connects a warehouse to Monte Carlo over the REST API v2 MCP tools — discover existing resources and resolve connection origin, credential custody and sample storage, then reuse a suitable deployment or provision one for a collection agent or a customer-owned data store (never one with nothing behind it), credentials by reference (no secret through the chat; Snowflake key pairs and generic-agent tokens become a CLI/Terraform step), warehouse, connection, "validate in the UI", and a summary of created ids on every run. Guided tool/local-handoff execution by default, or requested Terraform (`terraform-provider-montecarlo` + `mcd-agent` modules), or an SDK/CLI script. Registered as `/monte-carlo-onboarding` with trigger evals
- skills: `<!-- plugin-only:start -->` / `<!-- plugin-only:end -->` portability markers for plugin-only sections, so the MCP server can render prompts from the same SKILL.md (documented in CONTRIBUTING and the skill-author guidance)

## [1.24.2] - 2026-09-08

### Fixed

- performance-diagnosis: replace the hallucinated `get_top_slow_queries` tool with the real `get_query_perf_profile` and its actual parameters (`start_time` required, `query_type` read/write)
- asset-health, prevent: call `get_asset_lineage` with the published `mcons` list parameter and uppercase `direction` values; the singular/lowercase forms fail schema validation
- monitoring-advisor: document metric and custom-SQL monitor alert-condition fields in their real camelCase form (`thresholdValue`, `baselineAggFunction`, ...); the snake_case names previously shown are rejected with `extra_forbidden` validation errors

## [1.24.1] - 2026-08-10

### Changed

- tune-monitor: check every recommended lever against the configuration read in
  Phase 2c before naming it — a setting the monitor is already on is a report
  that the user's change did not take, not a recommendation (AI-872)

## [1.24.0] - 2026-08-02

### Added

- tune-monitor: agent evaluation / trajectory / validation monitor support — new `references/agent-{evaluation,trajectory,validation}-monitor.md` (judge-criteria verbatim-prompt rule, transforms/sampling and condition-tree re-pass traps, lookback-vs-schedule axis), Phase 1.5 dispatch rows, and the `create_or_update_agent_{evaluation,trajectory,validation}_monitor` apply flows (AI-781)

## [1.23.0] - 2026-07-29

### Added

- tune-monitor: agent metric monitor support — new `references/agent-metric-monitor.md` (agent-reference verbatim rule, span-filter write-shape traps, trace-aggregation exclusivity), Phase 1.5 dispatch row, and the `create_or_update_agent_metric_monitor` apply flow (AI-780)

## [1.22.3] - 2026-07-29

### Changed

- monitoring-advisor: judge model selection via `modelName` on LLM-based eval transforms; `modelConnectionId` is BigQuery-only (AI-771)

## [1.22.2] - 2026-07-27

### Changed

- reinforce-agent: renamed the Monte Carlo tools the skill calls to their reinforcement loop names — `get_agent_health_summaries` → `get_reinforcement_loop_summaries` and `get_agent_health` → `get_reinforcement_loop_report` — and rebranded the skill guidance from "agent-health" to "reinforcement loop" (ORB-444).

## [1.22.1] - 2026-07-26

### Fixed

- troubleshoot-agent-traces: document that `get_agent_trace` (single-trace span tree)
  reads only the Monte Carlo–managed OTel store (`ao_clickhouse_otel`) and errors on
  the Cortex, Genie, customer-OTel, and MLflow backends. Backend guides, alert
  playbooks, direct-trace intake, and the tool tables now route span-grain drill-down
  on those backends through `run_troubleshooting_agent` (AI-710).

## [1.22.0] - 2026-07-22

### Added

- reinforce-agent: new skill that turns an AI agent's Monte Carlo agent-health diagnosis into code fixes — ranks diagnosed issues per workflow via `get_agent_health_summaries`, deep-dives a user-chosen workflow via `get_agent_health`, proposes fixes, and opens a PR. User-gated at each fan-out (which workflow, which issue, and before pushing).

## [1.21.0] - 2026-07-22

### Changed

- monitoring-advisor: conversation evals can now see tool calls — `includeToolCalls` (default ON at conversation grain) documented across the eval reference: TOOL entries in the judged `{{conversation}}`, action-aware checks (right tool, right config, did it error; query-before-answer), template library and Output-pillar packs updated, span-grain rejection noted

## [1.20.3] - 2026-07-22

### Changed

- troubleshoot-agent-traces: platform-agent conversation clustering (AI-677) — backend references updated for the server's Cortex/Genie clustering coverage: ClickHouse "only backend with conversation-grain eval monitors" drift fixed, clustering signal bullets + cluster-first localization steps added to Cortex/Genie, customer-OTel/MLflow-SDK "managed-store-only" claims rescoped, eval-alert grain rules now name Cortex/Genie as conversation-grain capable

## [1.20.2] - 2026-07-22

### Changed

- troubleshoot-agent-traces: follow-up to the AI-629 breaching-side guidance — the flag-eval side-resolution rule is now symmetric across `true_*`/`false_*` metrics and both breach directions (a rising `false_rate`, e.g. `content_safe`, breaches at the BOTTOM of the score range), quality scores breaching high are enumerated explicitly, and the Cortex backend reference defers to the shared side resolution instead of "worst-first" sampling.

## [1.20.1] - 2026-07-22

### Changed

- troubleshoot-agent-traces: the agent-alert-evaluation reference is now breaching-side aware (AI-629) — the breaching set follows the monitor's metric polarity + breach direction (flag evals breaching on a true-count sit at the TOP scores), replacing the direction-blind "worst-scoring / bottom 10" guidance; step-4 verification and a new common-mistakes row call out the wrong-side sampling trap.

## [1.20.0] - 2026-07-22

### Changed

- monitoring-advisor: Context pillar upgraded from a recommendation to an executable flow — user-named upstream tables → tagged freshness/schema/volume table monitors → optional `Context for {AGENT_NAME}` data product wrapper (dry-run footprint preview first; Data Mesh rejection keeps the monitors) → field-level depth via the data-monitor references; `create_or_update_data_product` added to the skill tool tables (AI-650)

## [1.19.0] - 2026-07-21

### Changed

- monitoring-advisor: agent-onboarding monitor conventions (AI-651) — every
  monitor in the POBC playbook (agent monitors and Context-pillar data-quality
  monitors) carries the `agent:{AGENT_NAME}` footprint tag; audiences are asked
  once and applied to every create (with `failure_audiences` defaulting to the
  same selection); one domain across the footprint; audit/teardown via
  `get_monitors(monitor_tags=["agent:<AGENT_NAME>"])`
- agent-validation-monitor reference: documented the `tags` parameter
- data-monitor-creation reference: agent-onboarding conditional for tagging
  warehouse DQ monitors created for an agent

## [1.18.1] - 2026-07-21

### Added

- monitoring-advisor: Behavior pillar (AI-648) — agent-understanding investigation summary before proposing monitors (purpose, dominant tool span, healthy trajectory shape, intents, failure modes); runaway-loop trajectory playbook with thresholds derived from observed trace history (max observed + headroom; zero historical matches by design — a regression guardrail, proven with a pre-create breach preview); ungrounded-in-data pattern created as a draft with a breach preview and an LLM-judge upgrade path; `preview` / `is_draft` documented on the trajectory reference with the `agent:<AGENT_NAME>` tag convention

## [1.18.0] - 2026-07-21

### Added

- monitoring-advisor: custom-prompt template library (`frustration_free_score`, `answer_attempt_score`, `user_correction`) and Output-pillar eval packs — baseline pack for every agent, analytics pack for Snowflake Cortex / Databricks Genie — in `agent-evaluation-monitor.md`, with pack routing in `agent-monitor-creation.md` and a starting-packs pointer in the POBC walkthrough's Output row (AI-647)
- monitoring-advisor: documented the `tags` parameter on `create_or_update_agent_evaluation_monitor` (name/value shape) and the tag-every-monitor `agent:<AGENT_NAME>` default (AI-647)

## [1.17.0] - 2026-07-21

### Added

- monitoring-advisor: Performance pillar baseline monitor set in the agent-metric-monitor reference — p50+p95 latency anomaly, p50+p95 token anomaly, daily token SUM, status_code error-level anomaly, and a measured-p95 latency SLO threshold, with per-backend gating and shared defaults (daily schedule, agent tag, draft-capable) (AI-646)
- monitoring-advisor: documented `tags` and `is_draft` (un-draft-on-edit footgun) on create_or_update_agent_metric_monitor; routing rows for performance-coverage asks

## [1.16.0] - 2026-07-21

### Changed

- monitoring-advisor: POBC proposal walkthrough in the agent monitor creation
  reference — open with the Performance/Output/Behavior/Context framing, walk
  the user through the plan pillar by pillar (evidence → proposed monitors →
  confirm), Context as a recommendation-only pillar until lineage wiring
  lands. Global defaults: daily schedules (`interval_minutes=1440`) and
  count-based eval sampling (`{"count": 100}`). (AI-645)

## [1.15.2] - 2026-07-20

### Changed

- monitoring-advisor: conversation-grain evaluation guidance updated for the AI-636 backend change — Snowflake Cortex and Databricks Genie agents now support `is_agent_conversation_aggregation` (Databricks MLflow agents remain span-only); added Genie no-token/model caveats to the metric guidance and a `backend_class` capability note to agent-monitor-creation

## [1.15.1] - 2026-07-20

### Changed

- troubleshoot-agent-traces: the direct (no-alert) path resolves the exact backend from `get_agent_metadata`'s new `backend_class` field instead of asking the user / splitting on `sourceType` (AI-635; a null `backend_class` — older server or unclassifiable agent — still falls back to asking)
- monitoring-advisor, troubleshoot-agent-traces, instrument-agent: `get_agent_metadata` field docs gain `backend_class`

## [1.15.0] - 2026-07-19

### Added

- New `troubleshoot-agent-traces` skill (`/monte-carlo-troubleshoot-agent-traces`): investigates AI-agent alerts (evaluation, metric, trajectory, validation) and agent traces/conversations. Kicks off the trace troubleshooting agent in parallel (`run_troubleshooting_agent`), identifies the agent's backend exclusively from the new `get_alert_agent_classification` tool (server-side classification — never name/MCON heuristics), and routes to per-alert-type and per-backend investigation playbooks (ClickHouse OTel, Snowflake Cortex, Databricks Genie, customer OTel trace table, Databricks MLflow SDK, MLflow Knowledge Assistant).

### Changed

- analyze-root-cause, incident-response, and context-detection route agent-monitor alerts to the new skill; monitoring-advisor's "investigating agent traces" trigger moved there (it keeps monitor creation).

## [1.14.0] - 2026-07-03

### Changed

- Refresh agent monitor references to match the current tool contract: single `agent` reference source (no `dw_id`/`data_source`), required `warehouse` for metric/evaluation/validation, `schedule_type` limited to `fixed`/`manual` with per-type interval floors, and `agent_span_filters` capped at one filter object.
- Agent monitor warehouse is now sourced from `get_agent_metadata`'s `warehouse_uuid`/`warehouse_name` (show the name, pass the uuid; fall back to `get_warehouses` only when both are null).
- Evaluation reference: correct predefined transform functions (`output_length`, `json_validity`, `keywords`), typed custom transforms (`custom_prompt`/`custom_sql` with camelCase `outputType`/`sqlExpression`), boolean-output alerting via `TRUE_RATE`/`FALSE_RATE`, and removal of unsupported `classification`/`sentiment`.
- Metric reference: full agent metric catalog, `NEQ` operator, operator/threshold rules, `ROW_COUNT_CHANGE` and trace-aggregation constraints.
- Validation reference: `negated`-flag negation (no `not_equal`/`not_null`), UNARY `value` vs BINARY `left`/`right`, numeric `status_code`.
- Trajectory reference: `SPAN_OCCURRENCE` and `SPAN_RELATION` conditions, OR-only combination, occurrence count floors, `spanField` hierarchy, and the negated-relation pattern for a missing step.
- Span-field reference: add `parent_span_id`, `model_name`, `status_code`, `is_tool_call`, `is_llm_call`, `has_prompts`, `has_completions` and the platform-vs-OpenTelemetry availability caveat.

## [1.13.3] - 2026-06-23

### Changed

- Authenticated Monte Carlo MCP requests now carry the toolkit's anonymous install id (`x-mcd-toolkit-install-id`) and version (`x-mcd-toolkit-version`) as HTTP headers, so the anonymous usage-beacon stream can be joined to authenticated MCP activity server-side — no new user- or account-level identifier is introduced. Headers are injected by whatever mechanism each editor supports: a runtime headers helper in Claude Code and Cortex Code (which also send a per-session `x-mcd-toolkit-session-id`), and install-time MCP registration for Cursor, Codex, Copilot, and OpenCode. Fail-open and honors `MC_AGENT_TOOLKIT_TELEMETRY_DISABLED=1`.

## [1.13.2] - 2026-06-19

### Changed

- Skills now route Monte Carlo MCP tool calls explicitly to the plugin-bundled server. Every skill that uses Monte Carlo MCP tools carries a standard routing rule directing the model to the fully-qualified `mcp__plugin_mc-agent-toolkit_monte-carlo-mcp__<tool>` names, so a separately-configured server of the same name can no longer shadow the bundled one. Soft (model-compliance) enforcement, with the canonical rule documented as the single source of truth in `.claude/rules/skills.md`.

### Fixed

- Corrected the MCP pre-approval grant in Claude Code and Cortex Code `settings.json` (`…_monte-carlo__*` → `…_monte-carlo-mcp__*`) so it matches the bundled server's actual tool namespace and suppresses permission prompts as intended.
- Replaced obsolete Monte Carlo tool-namespace examples (`mcp__monte_carlo__getAlerts`, `mcp__mc__search`) in the remediation skill's tool-discovery reference with current plugin-bundled, snake_case names.

## [1.13.1] - 2026-06-18

### Added

- `Toolkit Installed` telemetry beacon, fired once per machine+editor **per toolkit version** — on first install and after each version change — independent of skill usage, closing the gap where an install that never invoked a skill was invisible and adding version-adoption signal. Deduped by a per-editor `beacon_sent_version` marker. Wired across all six editor plugins (Claude Code, Cortex Code, Cursor, Codex, Copilot, OpenCode). Fail-open and non-blocking; honors `MC_AGENT_TOOLKIT_TELEMETRY_DISABLED=1` and the `MCD_TOOLKIT_BEACON_URL` override.

### Changed

- Shared hook logic now also covers telemetry: the canonical install beacon lives in `plugins/shared/telemetry/lib/` and is synced into each editor plugin by `./scripts/bump-version.sh --sync-only`, with a CI check enforcing it stays in sync — mirroring the existing `prevent/lib` convention.

## [1.13.0] - 2026-06-15

### Added

- Snowflake Cortex Code plugin (`plugins/cortex-code/`) — the 6th supported editor. Cortex Code wraps Claude Code, so it ships all 17 skills, the full prevent hook lifecycle, slash commands, and the Monte Carlo MCP server; install via `plugins/cortex-code/scripts/install.sh`.

### Changed

- Hardened the prevent impact-check gate: the pre-edit deny reason no longer contains a string that satisfies its own marker scanner, closing a latent self-unlock on harnesses that persist hook output back into the scanned transcript. Added `table_name` path sanitization for the `/tmp` cache, an unknown-transcript-format fail-closed guard, and tolerance for stray bytes when scanning Cortex's `.history.jsonl`. These shared-lib changes apply to all editor plugins.
- Skill-usage telemetry beacon now carries a `harness` field (`claude-code`) so the telemetry sink can distinguish Claude Code installs from other editors (e.g. Cortex Code).

## [1.12.1] - 2026-06-17

### Changed

- monitoring-advisor: align coverage and data-monitor-creation guidance with the internal Monte Carlo coverage agent — default to HIGH+MEDIUM scope (don't ask) with action-bias batching, "create a use case" handling, importance-score-is-not-business-criticality caveat, dedup + no-fabricated-credit-cost guidance, description(title)/notes(reasoning) split, a profiling-before-thresholds matrix, the field-monitor-requires-a-live-table-monitor prerequisite, and view fixed-schedule rule.

## [1.12.0] - 2026-05-20

### Added

- New `/manage-mac` skill: create, edit, validate, and import Monitors-as-Code YAML files — CLI-first: uses `montecarlo monitors compile` to validate and `apply` to deploy; falls back to MC MCP tools then manual validation
- Schema validation gates injected into `monitoring-advisor` and `tune-monitor` — agents now validate generated YAML against the published schema before presenting it to the user

## [1.11.1] - 2026-05-13

### Added

- Add `MC_PREVENT_HOOKS_DISABLED=1` env var to disable prevent hooks (block-edit, pre-commit, turn-end) for users who want the skills without the gating behavior.

### Changed

- Clarify telemetry disclosure in plugin README: explicit opt-out instructions and confirmation that no prompts/arguments/code are sent.
- Polish `plugin.json` metadata for Anthropic plugin directory submission (expanded description, `author.email`, `homepage`).
- Add `"category": "monitoring"` to the marketplace.json entry.

## [1.11.0] - 2026-05-07

### Added

- **Instrument Agent skill** — walks Monte Carlo Agent Observability customers through instrumenting a new Python AI agent for Monte Carlo. Detects AI libraries in the codebase, proposes the Monte Carlo OpenTelemetry SDK install with matching instrumentors, generates tracing setup tailored to serverless or long-running runtimes, suggests where workflow and task decorators belong, and verifies traces appear in Monte Carlo. Always asks before editing any file.
  - Invoke via the `/instrument-agent` slash command or by asking to "instrument my agent" / "set up Monte Carlo tracing".

## [1.10.5] - 2026-05-11

### Changed

- 1b2f114 fix(hooks): replace lib symlinks with real file copies (#82)
- 39c4dd6 AI-256: analyze-root-cause runs TSA first when an incident UUID is present (#79)

## [1.10.4] - 2026-05-08

### Fixed

- Skill-usage telemetry hook now only beacons for `mc-agent-toolkit` skills. Previously it fired for every Skill tool invocation, including skills from other plugins.

## [1.10.3] - 2026-05-06

### Changed

- Internal tracking only: anonymous skill-usage telemetry and MCP route updated to `/mcp/toolkit`. No prompts, args, or file paths sent. Disable telemetry with `MC_AGENT_TOOLKIT_TELEMETRY_DISABLED=1`. See the plugin README for details.

## [1.10.2] - 2026-05-05

### Changed

- Correct `alert_assessment` output field descriptions in automated-triage skill: replace the stale "natural-language summary" reference with explicit `alert_description` (what happened) and `triage_summary` (scoring reasoning) fields, and clarify that `alert_description` is used in triage comments for untroubleshot alerts.

## [1.10.1] - 2026-04-30

### Removed

- SessionStart welcome hook — reported as too noisy.

## [1.10.0] - 2026-04-28

### Added

- **`/mc-validate run` subcommand** — extends the Monte Carlo Prevent skill's validation workflow to actually execute the generated queries. `/mc-validate` alone still generates the validation SQL as before; `/mc-validate run` additionally builds the changed model into your dev database (`dbt build --select <model>`) and runs the validation queries through the Snowflake MCP, reporting per-query verdicts against each query's "What to look for" guidance.
- **Workflow 4 (sandbox build)** in the Prevent skill — parses `profiles.yml`, classifies the active database as personal/dev/shared-dev/prod/unknown, detects hard-coded `database:` kwargs in model `{{ config() }}` blocks, and runs `dbt build --select <model>`. Hard-stops against shared prod. Skipped automatically for YAML-only diffs.
- **Workflow 5 (execute validation)** in the Prevent skill — substitutes `<YOUR_DEV_DATABASE>` with the user-confirmed value, shows the full execution plan (including any literal prod databases referenced for parity checks), enforces read-only before execution, runs each query via Snowflake MCP, and produces ✅/⚠️/🔴 per-query verdicts plus a consolidated summary.
- **Five new sandbox helper scripts** under `skills/prevent/scripts/sandbox/`: `parse_profiles.py`, `classify_sandbox.py`, `detect_hardcoded_db.py`, `substitute_placeholders.py`, `readonly_check.py`. All independently tested (48 pytest cases) and composable via CLI-emitted JSON.
- **Session markers** `MC_BUILD_RAN` and `MC_VALIDATE_RAN` for hook coordination across the new workflows.

### Changed

- Workflow 3 (generate validation queries) now always ends by offering `/mc-validate run` as the next step, regardless of how it was triggered.

## [1.9.0] - 2026-04-27

### Changed

- Slim the prevent skill: delegate Workflow 1 (table health check) to `monte-carlo-asset-health` and Workflow 6 (add monitor) to `monte-carlo-monitoring-advisor`. Remove the alert-triage workflow entirely.
- Renumber the impact-assessment and validation-query workflows to W2 and W3. Workflow numbers 4 and 5 are reserved for sandbox-build and execute-validation steps from the in-flight `mc-validate run` work.
- Single-line `description` field in `skills/prevent/SKILL.md` per the ≤250-char authoring rule.
- Drop alert-mutation tools (`updateAlert`, `setAlertOwner`, `createOrUpdateAlertComment`) from the prevent skill's MCP tool table — those belong to the incident-response peer skill.

### Fixed

- Clear the `MC_MONITOR_GAP` cache marker after the post-edit / pre-commit prompt has been delivered, so subsequent prompts don't re-nag for the same gap (Python hooks and OpenCode TS hooks).

## [1.8.2] - 2026-04-23

### Changed

- `monitoring-advisor`: hardened the `create_*_monitor_mac` guidance against the top failure modes seen in production over the last 7 days (70 events across 14 categories). Changes span `data-monitor-creation.md` (domain-uuid resolution, warehouse-UUID requirement, column-verification gate, enum discipline, table existence check) and the per-type references (`alert_condition` shape constraints in `data-validation-monitor`, metric-name and operator-enum corrections in `data-metric-monitor` / `data-custom-sql-monitor`, `change`-threshold documentation in `data-custom-sql-monitor`, datetime-type requirement for `aggregate_time_field`, arg-shape constraints in `data-table-monitor` and `data-validation-monitor`, predicate/field-type semantics in `data-validation-monitor`, `threshold_value` requirement clarification in `data-comparison-monitor`). See [PR #66](https://github.com/monte-carlo-data/mc-agent-toolkit/pull/66) for the full error → fix mapping.

### Fixed

- `scripts/bump-version.sh` normalizes drifted plugin versions. Before this release, claude-code was at 1.8.1 while codex/copilot/cursor/opencode were stuck at 1.7.0 because the script's sed only matched the claude-code version. The non-monotonic 1.7.0 → 1.8.2 jump on those four plugins is intentional — they caught up to the canonical version in this PR. Future bumps stay in sync automatically.

## [1.8.1] - 2026-04-20

### Fixed

- Plugin update failed on 1.8.0 with `commands path not found` for `incident-response` and `proactive-monitoring`. The 1.8.0 manifest declared these command paths but the directories were never committed. Added the missing `/monte-carlo-incident-response` and `/monte-carlo-proactive-monitoring` slash-command files so the paths resolve and the workflows documented in `/mc` are actually invokable.

## [1.8.0] - 2026-04-20

### Added

- `context-detection` skill that routes ambiguous data-related asks to the right workflow by probing available MCP tools
- `incident-response` workflow skill that runs a root-cause investigation for a reported alert or incident
- `proactive-monitoring` workflow skill that walks users from "what should I monitor?" to concrete monitor creation
- `/mc` catalog command
- SessionStart welcome hook — a minimal one-line greeting triggered only when a dbt project or `montecarlo.yml` is detected in the workspace
- `when_to_use` frontmatter on the new workflow skills so the router has explicit trigger examples

## [1.7.1] - 2026-04-17

### Changed

- feat(automated-triage): add mark_event_as_normal guidance and scope interactive triage by domain/audience

## [1.7.0] - 2026-04-17

### Changed

- Add tune-monitor skill for monitor noise reduction analysis

## [1.6.1] - 2026-04-16

### Changed

- Add connection-auth-rules skill for building Connection Auth Rules configs

## [1.6.0] - 2026-04-16

### Changed

- Consolidate `monitor-creation`, `agent-monitoring`, and `monitoring-advisor` into a single `monitoring-advisor` skill
- Add `data-monitor-creation.md` and `agent-monitor-creation.md` mid-level creation procedures
- Move per-type references with `data-`/`agent-` prefixes and distribute constraints
- Fix MCP tool names to snake_case across all skill docs
- Update trigger evals: direct monitor creation and agent monitoring now trigger this skill

## [1.5.0] - 2026-04-15

### Changed

- Add asset-health skill (#33)
- Add AI agent monitoring to monitoring-advisor skill (#48)

## [1.4.0] - 2026-04-14

### Changed

- c4842c4 fix: add missing skill registrations — READMEs, symlinks, and sync rules (#46)
- 647669a feat: add automated-triage skill (#40)
- 9477ae1 feat: add analyze-root-cause skill for incident investigation (#37)

## [1.3.0] - 2026-04-14

### Changed

- f46cdfb Add remediation skill for investigating and fixing data quality alerts (#39)
- c5dd6a5 feat: add agent-monitoring skill and plugin (AI-167) (#35)
- 9884442 feat: add storage cost analysis and performance diagnosis skills (#36)

## [1.2.0] - 2026-04-13

### Changed

- f40f262 fix: add --force flag to release script to skip branch check
- 9155214 fix: release script PR flow + awk multiline bug
- ad388c7 fix: register monitoring-advisor as plugin command + add trigger evals (#38)
- 9147282 K2-287: add monitoring-advisor skill (#34)
- 930a745 feat: add prevent trigger evals and shared eval runner (#29)
- cf09cb8 fix: add missing name field to generate-validation-notebook SKILL.md (#32)
- 44f85ab Add monitor-creation skill and wire into all editor plugins (#31)
- 6bc245d fix: correct marketplace add command to use repo name (#30)
- e8597c9 fix: improve release script post-run message (#28)

## [1.1.0] - 2026-04-08

### Added

- Monitor Creation skill — guides AI agents through creating Monte Carlo monitors correctly with validation, field-type compatibility checks, and monitors-as-code YAML generation. Covers metric, validation, custom SQL, comparison, and table monitors.

## [1.0.0] - 2026-04-07

### Changed

- Restructure from three separate plugins (`mc-prevent`, `mc-generate-validation-notebook`, `mc-push-ingestion`) to unified `mc-agent-toolkit` plugin
- All skills, commands, hooks, and config merged into a single plugin directory
- Hooks namespaced under `hooks/prevent/` for multi-skill support
- Commands namespaced under `commands/<skill>/`
- MCP server and permissions configured once at plugin root

### Upgrade instructions

Claude Code treats this as a new plugin. Existing users must uninstall old plugins and install the new one:

```bash
# 1. Uninstall old plugins
claude plugin remove mc-prevent
claude plugin remove mc-generate-validation-notebook
claude plugin remove mc-push-ingestion

# 2. Install the unified plugin
/plugin install mc-agent-toolkit@mc-marketplace
```

---

_History prior to the unified toolkit restructure (mc-prevent plugin only):_

## [1.0.0-prevent] - 2026-04-01

### Changed

- Rename plugin from `mc-safe-change` to `mc-prevent`
- Rename skill from `monte-carlo-safe-change` to `monte-carlo-prevent`
- Reset version to 1.0.0 as a fresh identity

---

_Entries below predate the rename from `mc-safe-change` to `mc-prevent`._

## [1.1.2] - 2026-03-30

### Changed

- Migrate MCP server from header-based auth (`npx mcp-remote` + env vars) to zero-config HTTP/OAuth
- Plugin now bundles `.mcp.json` with HTTP transport — no manual key setup required
- Auto-approve MCP tool calls via `permissions.allow` for both plugin-bundled and standalone server prefixes
- Update all setup docs to OAuth-first flow; legacy header-based auth moved to collapsible fallback sections

### Fixed

- Use `permissions.allow` instead of `allowedTools` in `settings.json` (was silently ignored)
- Restore `commands` field in `plugin.json` (accidentally removed in initial branch)
- Track plugin `.mcp.json` in git via `.gitignore` negation rule

## [1.1.1] - 2026-03-30

### Fixed

- Session cache is now keyed per Claude Code session ID, preventing state from leaking across sessions

## [1.1.0] - 2026-03-26

### Added

- Hook-based enforcement for dbt model edits (pre-edit gate, post-edit accumulator, turn-end validation prompt, commit gate)
- `/mc-validate` slash command for explicit validation
- Shared lib: dbt model detection, session cache, fail-open decorator
- Monte Carlo MCP server wiring

## [1.0.0-initial] - 2026-03-22

- Initial plugin shell with skill file and manifest
