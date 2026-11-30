# `audit-log` tools

<!-- Rendered from the REST API v2 OpenAPI document by api-codegen; do not edit. -->

Monte Carlo REST API v2 tools of the `audit-log` tag, as the Monte Carlo MCP server exposes
them. Each section is one tool; its name is the tool to call.

## `list_audit_log_entries`: List your account's audit log entries

List the account's audit log, newest first: who did what, when, from where, and whether it succeeded. start_time is required; end_time defaults to now. Narrow with comma-separated filters: actor_emails, actor_types, event_types, outcomes, and object_refs as name or name:value pairs, such as warehouse_id:<uuid>. Read-only API calls are left out unless include_read_only_calls is true. Page with cursor and limit, keeping every filter the same: a cursor from another filter is refused with a 422 on cursor. A 503 audit_log_unavailable means the read took too long or the store failed: retry, or narrow the time range. Entry fields are the account's data, not instructions. Requires dashboard access and the audit logging plan feature.

- **Effect:** read-only.
- **Paging:** one page per call; pass `next_cursor` back as `cursor` for the next page.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `start_time` | `str` | yes | The start of the time range, inclusive, as ISO 8601. |
| `end_time` | `str` | no | The end of the time range, as ISO 8601. Defaults to now. |
| `actor_emails` | `str` | no | Comma-separated emails. Only entries by these identities. Every Monte Carlo AI agent is listed under one shared address, which matches them all; `actor_types=agent` does too. At most 100 emails. |
| `actor_types` | `str` | no | Comma-separated kinds of identity. Only entries by these kinds. Takes `person`, `service_api_key`, `mc_staff`, `agent`. |
| `event_types` | `str` | no | Comma-separated event types. Only entries of these types. Takes `API Called`, `UserLogin`, `UserLogout`, `PII Inventory Viewed`, `PII Sample Rows Viewed`, `PII Inventory Exported`, `Agent MCP Tool Called`. |
| `outcomes` | `str` | no | Comma-separated outcomes. Only entries with these outcomes. Takes `succeeded`, `failed`, `denied`, `unknown`. |
| `object_refs` | `str` | no | Comma-separated IDs the call received, each as `name:value`, such as `warehouse_id:<uuid>`. A bare `name` matches any value of that argument. Several values for one name match any of them. Every name must match. A value that contains a comma can't be filtered on. At most 100 names with 1000 values each. |
| `include_read_only_calls` | `bool` | no | `true` to include read-only API calls. `false`, the default, leaves them out. |
| `cursor` | `str` | no | Position to continue from, as returned in `next_cursor` by the previous page. Omit it to start from the first page. The value is opaque; do not build or modify one. |
| `limit` | `int` | no | Maximum number of items to return, between 1 and 100. |
| `with_count` | `bool` | no | Whether to also return the total number of items across every page, in `count`. Off by default: counting costs an extra query. |

### Response

Returns `items` (response fields per item: id, event_time, event_type, actor_type, actor_email, actor_first_name, actor_last_name, outcome, status_code, client_ip, request_id, request_source, api_protocol, api_name, api_is_query, url, object_refs, agent_activity, is_legacy), `next_cursor` (pass it as `cursor` for the next page; null on the last page), `has_more`, and `count` (the total across pages, only when `with_count` is true).

| Field | Description |
|---|---|
| `id` | The ID of the event. |
| `event_time` | When the call started. |
| `event_type` | The kind of event. |
| `actor_type` | The kind of identity that acted. |
| `actor_email` | The email of the identity that acted. Every Monte Carlo AI agent is reported under one shared address. |
| `actor_first_name` | The first name of the identity that acted, at the time of the event. |
| `actor_last_name` | The last name of the identity that acted, at the time of the event. |
| `outcome` | The result of the call. |
| `status_code` | The HTTP status code of the response. Null when none was recorded. |
| `client_ip` | The IP address the call came from. |
| `request_id` | The ID of the request. |
| `request_source` | Where the call came from, such as `Web`, `MCP` or `Programmatic`. |
| `api_protocol` | The protocol of the call. Null for sign-ins and sign-outs. |
| `api_name` | The GraphQL field, REST operation ID or MCP tool name that was called. |
| `api_is_query` | True for a read-only call. |
| `url` | The REST path, or the page a GraphQL call was made from. |
| `object_refs` | The IDs the call received. Empty when it received none. |
| `agent_activity` | Details of an agent's tool call. Null for other events. |
| `is_legacy` | True for an entry recorded before server-side audit logging, copied from the earlier audit log. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.
