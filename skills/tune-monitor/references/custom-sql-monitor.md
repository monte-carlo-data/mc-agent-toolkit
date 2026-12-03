# Tuning Custom SQL Monitors

This reference covers type-specific tuning guidance for custom SQL monitors (custom rules).
Read this file after determining the monitor type in Phase 1.5.

## Config fields to extract

Extract these from the `get_monitors` config response for your Phase 2 analysis:

- SQL query text (`sql` or `custom_sql`)
- Alert conditions — each has an `operator` and either a `threshold_value` (explicit) or ML
  threshold configuration
- Warehouse name
- Schedule interval

**IMPORTANT:** Determine whether the monitor uses **ML thresholds** or **explicit thresholds**.
This affects which tuning levers are available. ML-threshold monitors support sensitivity tuning
(covered in Phase 3 of SKILL.md). Explicit-threshold monitors require direct threshold adjustment
(covered below).

---

## Threshold adjustment (explicit thresholds)

For monitors with explicit thresholds (`GT`, `LT`, `GTE`, `LTE`, `EQ`, `NE`):

**When to recommend loosening a threshold:**
- Anomalies are consistently marginal — the observed value just barely crosses the threshold
- The margin between observed and threshold is small relative to the metric's natural variance
- Most alerts are assessed as normal variation, not genuine issues

**CRITICAL:** Always explain what the threshold value represents in business terms before
recommending a change. The user needs to understand what "changing GT 0 to GT 5" means for their
data quality.

**Common pattern:** If the query returns a count of "bad" rows and the threshold is 0, but normal
operations produce 1-3 rows that match the condition (e.g., stale records, delayed updates),
recommend raising the threshold to a reasonable floor based on observed values.

**Examples:**
```yaml
# Before: fires on any bad row
alert_conditions:
  - operator: GT
    threshold_value: 0

# After: tolerates up to 5 (based on observed noise floor of 1-3)
alert_conditions:
  - operator: GT
    threshold_value: 5
```

**NEVER** recommend a threshold change without citing the observed anomaly values from the report.

---

## SQL query modifications

When the SQL itself contributes to noise, recommend targeted modifications:

**When to recommend SQL changes:**
- The query lacks time-window filters and picks up stale data
- Certain dimensions or categories are known-noisy and should be excluded
- NULL handling is missing and causes spurious results
- The query could benefit from a more targeted WHERE clause

**NEVER** rewrite the full SQL without showing a diff. Present the original query and the proposed
change side by side so the user can review exactly what changed.

**IMPORTANT:** SQL syntax varies by warehouse. When suggesting modifications, match the warehouse
dialect:

| Warehouse | Date arithmetic example |
|-----------|------------------------|
| Snowflake | `DATEADD('day', -7, CURRENT_TIMESTAMP())` |
| BigQuery | `TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)` |
| Redshift | `DATEADD(day, -7, GETDATE())` |
| Databricks | `DATE_SUB(CURRENT_TIMESTAMP(), 7)` |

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
no other lever. A query that checks a fixed list of values (an `IN` / `NOT IN` list) breaching
on a stable new value is never a rollup case: add the value to the list instead.

---

## Applying changes

Use `create_or_update_sql_monitor` to update the monitor in place.

1. **Always pass `monitor_uuid=<uuid>`** so the tool updates the existing monitor rather than
   creating a new one. Use the monitor UUID from Phase 1.
2. **Always dry-run first** (`dry_run=True`, the default) — show the user the YAML preview
   returned in `result.yaml` and ask for confirmation before applying.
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
- **CRITICAL: PUT semantics.** `create_or_update_sql_monitor` with `monitor_uuid` fully replaces
  the monitor's configuration — fields you omit revert to tool defaults, they are NOT left
  untouched. The full config from Phase 1's `get_monitors(monitor_ids=[<uuid>],
  include_fields=["config"])` call is your source of truth: re-pass every field you want to
  keep (sql, all alert_conditions with their `is_percentage_threshold` /
  `percentage_baseline_sql`, schedule, warehouse, audiences, notes, priority, tags,
  `event_rollup_count` / `event_rollup_until_changed` / `alert_grouping`, etc.) alongside the
  ones you're changing. Omitting a rollup or grouping field clears it; omitting the percentage
  fields turns percentage mode off.
- **Diff the preview against the original.** Before running `dry_run=False`, compare the
  rendered YAML returned in `result.yaml` against the original config — if anything you meant to
  preserve is missing or changed, fix the call before committing.
- **CRITICAL:** When modifying the SQL query, ensure the query still returns a single numeric
  value. A query that returns multiple rows or non-numeric data will break the monitor.
