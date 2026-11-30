---
description: Rules for changing hook gates in mc-agent-toolkit
paths:
  - "plugins/shared/**"
  - "plugins/*/hooks/**"
  - "plugins/*/hooks.json"
  - "plugins/*/scripts/**"
  - "plugins/*/tests/**"
  - "plugins/opencode/src/**"
---

# Hook Gate Rules

## Test a gate against the real host, not just the parser

Hook gates parse an editor's tool input (an `apply_patch` body, a shell command, an edit tool's arguments) and allow or deny it. Quoting, heredoc variants, a `workdir` that differs from the hook's `cwd`, a crash, or a slow external call can each turn a deny into an allow.

- Test the gate on each supported host with its effective working directory, on permitted and blocked operations.
- An enforcing gate stops what it can't resolve, its own crash included. An advisory gate that fails open says so.
- Compare verdicts with the real program (the tool or shell that will run the input) and with `main`.
- For each operation newly allowed, verify that the gate's stated policy permits it and add a regression test.
- Bound each external call that blocks the user below the host's hook timeout. Cursor sets that timeout in `plugins/cursor/hooks/prevent/hooks.json`. Copilot sets it in `plugins/copilot/hooks.json` and `plugins/copilot/scripts/mc-prevent.json`.
- Check what each host does when it kills a hook at its timeout: allow or deny. If it allows, a timeout is a fail-open path, so an enforcing gate must deny before the host kills it.
- A hook's registration sets its matcher, `cwd` and timeout: each plugin's `hooks.json`, Copilot's `scripts/mc-prevent.json`, and the hooks that `scripts/install.sh` writes for Codex and Copilot. A change there changes the gate. Test it the same way.
