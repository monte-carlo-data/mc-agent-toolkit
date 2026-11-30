# Agent instructions

Repo rules for agents live in `.claude/rules/`. Each file's `paths` frontmatter lists the files it covers; before editing a file, read every rule file whose paths match it:

- `.claude/rules/skills.md`: skill authoring (`skills/**`).
- `.claude/rules/hooks.md`: hook gates (`plugins/shared/**`, `plugins/*/hooks/**`, `plugins/*/hooks.json`, `plugins/*/scripts/**`, `plugins/*/tests/**`, `plugins/opencode/src/**`).

[CONTRIBUTING.md](CONTRIBUTING.md) covers the repo layout, the hook pattern and releasing.
