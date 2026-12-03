# Tuning Validation Monitors

This reference covers type-specific tuning guidance for validation monitors. Read this file after
determining the monitor type in Phase 1.5.

## Config fields to extract

Extract these from the `get_monitors` config response for your Phase 2 analysis:

- Alert condition tree (`alert_condition`) — a FilterGroup with UNARY, BINARY, SQL, and/or
  nested GROUP nodes
- Table being validated
- Schedule interval
- Whether conditions use simple predicates or SQL expressions

---

## Key constraint: limited incident detail

Validation incidents only report **invalid row counts** — not what the rows contained. Condition
changes need row-level evidence: a troubleshooting analysis (TSA) or the breached rows. Read the
breached rows with `get_breached_rows(monitor_ids=[<uuid>], start_time=<30 days ago>)`, the same
window as the report. It returns a stored sample of failing rows from the 10 most recent breaches,
so use the report's incident history to see when a value first appeared. If it returns none (no
sample stored, or the account opted out of sampling) or the tool isn't available, TSA is the only
source.

**Without row-level evidence:** You cannot determine _why_ rows are invalid or whether the alert
condition itself is too broad. Only schedule or notification-rollup changes are safe to recommend.

**With row-level evidence:** If TSA or the breached rows identify specific values, patterns, or
root causes for the invalid rows, you can recommend alert condition modifications.

---

## Schedule tuning

Change the schedule only when the monitor runs at the wrong rhythm for its data. Check the
schedule type first:

- **FIXED:** to run once a day after the data lands (for example, after a daily partition or
  ETL job), set a daily interval and anchor its start time to that time of day.
- **DYNAMIC (triggered by table or job updates):** if the trigger fires at the wrong rhythm
  (for example, every 10 minutes when the data only changes daily), convert to FIXED with an
  interval that matches how often the data changes. You lose the trigger link, so only do this
  when the trigger genuinely doesn't predict when the data changes.
- **Don't change the schedule** when the rhythm is right and the noise comes from somewhere
  else, or when the monitor repeats on an unchanged breach. Never change the fallback interval
  to reduce noise: it only caps staleness when triggers stop.

---

## Notification rollup (last resort)

`event_rollup_until_changed=true` keeps the monitor running and detecting as-is, but notifies
once per breach value and stays quiet until the value changes. It only helps when the value is
identical run to run; a drifting value keeps notifying. Use it only when the evidence supports
no other lever. A closed-set condition (`in_set` / NOT `in_set`) breaching on a stable new value
is never a rollup case: widen the set instead (see Widen a stale allowed set).

---

## Alert condition modifications (requires row-level evidence)

**IMPORTANT:** Do NOT recommend alert condition changes unless TSA or the breached rows identify
the root cause of the invalid rows. Without knowing _what_ the invalid data looks like, condition
changes risk masking real issues.

The alert condition is a FilterGroup tree. When tuning:

### Widen a stale allowed set

If breaches trace to a value that is new, has stayed stable since it first appeared, and was
never actioned, and the condition's fixed allowed set (for example an `in_set` list) predates
it, the monitor's expectation is stale, not the data. Add the value to the set and keep every
existing value, so unknown values still alert. This preserves the monitor's signal; it is not
loosening.

Widening the set normally needs a sustained run of breaches on that value. However, if the TSA
also says why the value is valid (for example, a new carrier started shipping orders), one
breach is enough.
Never add a value that the breached rows or TSA don't show.

### Add exclusions

Add SQL conditions or additional predicates to exclude known-valid edge cases that trigger
false positives:

```json
{
  "type": "GROUP",
  "operator": "AND",
  "conditions": [
    // ... existing conditions ...
    {
      "type": "SQL",
      "sql": "category != 'legacy_import'"
    }
  ]
}
```

### Tighten or loosen existing predicates

- If a BINARY condition threshold is too tight (e.g., `greater_than 0` but 1-3 invalid rows
  is normal) → loosen the threshold based on observed values from TSA or the breached rows.
- If a UNARY null check fires on a column that is legitimately nullable for certain record
  types → add an exclusion condition rather than removing the null check.

### Produce the full FilterGroup tree

When recommending changes, always output the **complete** `alert_condition` tree — not just the
modified node. The tool replaces the full condition, not individual nodes.

**NEVER** simplify or restructure the condition tree beyond the targeted change. Preserve the
existing structure and only modify what's needed.

---

## What NOT to recommend without row-level evidence

- Removing conditions from the alert condition tree
- Changing predicate logic (e.g., `null` to `not_null`, `in_set` to different values)
- Adding new conditions based on speculation about what the invalid data might look like

If neither TSA nor breached rows are available and the monitor is noisy, say so explicitly:

> This validation monitor is firing frequently, but without troubleshooting analysis or a sample
> of the breached rows I cannot determine what the invalid rows contain. I can only recommend
> schedule or notification-rollup changes. To enable deeper tuning, run troubleshooting on recent
> incidents to identify the root cause.

---

## Applying changes

Use `create_or_update_validation_monitor` to update the monitor in place.

1. **Always pass `monitor_uuid=<uuid>`** so the tool updates the existing monitor rather than
   creating a new one. Use the monitor UUID from Phase 1.
2. **Always dry-run first** (`dry_run=True`, the default) — show the user the YAML preview
   returned in `result.yaml`, including the full updated `alert_condition` tree, and ask for
   confirmation before applying.
3. **On confirmation**, call again with `dry_run=False` (and the same `monitor_uuid` plus the
   same other parameters). The response carries the monitor's UUID in `result.monitor_uuid` and
   a deep link in `result.instructions` — surface that to the user. `result.yaml` is `None` on
   the live call by design.
4. **Stale-uuid handling.** If the monitor was deleted between read and write, the tool raises a
   clear error instructing you to retry without `monitor_uuid` (turning the intent from "update"
   into "create"). Confirm with the user before recreating.

### Common mistakes

- **NEVER** omit `monitor_uuid` — this creates a duplicate monitor instead of updating.
- **NEVER** apply changes without showing the dry-run preview first.
- **CRITICAL: PUT semantics.** `create_or_update_validation_monitor` with `monitor_uuid` fully
  replaces the monitor's configuration — fields you omit revert to tool defaults, they are NOT
  left untouched. The full config from Phase 1's `get_monitors(monitor_ids=[<uuid>],
  include_fields=["config"])` call is your source of truth: re-pass every field you want to
  keep (the full alert_condition tree, schedule, table, audiences, notes, priority, tags,
  `percentage_threshold` / `percentage_operator`, `event_rollup_count` /
  `event_rollup_until_changed` / `alert_grouping`, etc.) alongside the ones you're changing.
  Omitting a rollup or grouping field clears it; omitting the percentage fields silently
  switches the monitor to any-row mode.
- **Diff the preview against the original.** Before running `dry_run=False`, compare the
  rendered YAML returned in `result.yaml` against the original config — if anything you meant to
  preserve is missing or changed, fix the call before committing.
- **CRITICAL:** The `alert_condition` must be a dict (JSON object), never a JSON-encoded string.
- **IMPORTANT:** Always produce the full `alert_condition` tree, not just the changed node.
  The tool replaces the entire condition tree.
- **NEVER** recommend condition changes without row-level evidence (TSA or breached rows) —
  schedule or notification-rollup changes are the only safe levers without it.
