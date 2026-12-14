# `notifications` tools

<!-- Rendered from the REST API v2 OpenAPI document by api-codegen; do not edit. -->

Monte Carlo REST API v2 tools of the `notifications` tag, as the Monte Carlo MCP server exposes
them. Each section is one tool; its name is the tool to call.

## `list_notification_integrations`: List notification integrations

Lists where this account sends alerts: Slack workspaces, Microsoft Teams teams, and Jira, ServiceNow, Datadog, Azure DevOps, Webex, PagerDuty and Opsgenie integrations. Each has its id, kind, name, status and how many notification channels use it. Filter by `kind`, or by part of the name with `search`. Pipeline and BI tools such as Airflow, dbt or Fivetran are not here: use list_connections for those. No credential, key or URL is returned.

- **Effect:** read-only.
- **Pairs with:** `list_azure_devops_notification_projects`, `list_azure_devops_notification_work_item_types`, `list_datadog_notification_integration_incident_types`, `list_jira_notification_integration_issue_types`, `list_jira_notification_integration_projects`, `list_msteams_notification_integration_channels`, `list_servicenow_notification_integration_incident_fields`, `list_slack_notification_integration_channels`, `get_slack_notification_settings`, `get_notification_integration`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `kind` | one of `jira`, `servicenow`, `pagerduty`, `opsgenie`, `webex`, `datadog`, `azure_devops`, `slack`, `msteams` | no | Only integrations with the tool of this kind. |
| `search` | `str` | no | Only integrations whose name contains this text, ignoring case. |

### Response

Returns `items`. Response fields per item: id, kind, name, status, is_browser_installed, channel_count, created_time, updated_time.

| Field | Description |
|---|---|
| `id` | Unique identifier of the integration. |
| `kind` | The tool the integration delivers alerts to. |
| `name` | The integration's name. For Slack and Microsoft Teams, the workspace or team name. Null when Slack never sent a workspace name. |
| `status` | Whether the integration can deliver alerts. |
| `is_browser_installed` | True for Slack and Microsoft Teams, which are installed from the app in a browser. The API cannot create them. |
| `channel_count` | How many notification channels deliver alerts through the integration, including channels that belong to no audience. |
| `created_time` | When the integration was added. |
| `updated_time` | When Monte Carlo last updated the integration's record. Null for Slack, which keeps no such time. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `list_azure_devops_notification_projects`: List the projects an Azure DevOps integration can see

List the projects in the integration's Azure DevOps organization.

The list stops at a fixed number of items, or early when Azure DevOps is slow or fails
partway, and then `truncated` is true. Narrow it with `search`, or try again. A slow search can
stop before it finds a match, and then the list is empty and `truncated` is true.

If Azure DevOps times out, cannot be reached or answers with a server error before any matching
project is found, this returns 503. It also returns 503 when Monte Carlo cannot reach its secret
store, or when Microsoft's sign-in service fails to renew an OAuth connection's token.
Credentials Azure DevOps rejects, and an OAuth connection that must be authorized again, return
409 `integration_credentials_invalid`. A listing Azure DevOps refuses returns 422. An id
that names an integration of another kind, or no integration in your account, returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `search` | `str` | no | Only projects whose name contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `list_azure_devops_notification_work_item_types`: List the work item types in an Azure DevOps project

List the work item types in one project of the integration's Azure DevOps organization.

The list stops at a fixed number of items, and then `truncated` is true. If the request runs
short of time before Azure DevOps is asked, the list is empty and `truncated` is true. Try
again. Azure DevOps lists every type in one call, so when it cannot be reached, answers with a
server error or does not answer in time, this returns 503. It also returns 503 when Monte Carlo
cannot reach its secret store, or when Microsoft's sign-in service fails to renew an OAuth
connection's token. Credentials Azure DevOps rejects, and an OAuth connection that must be
authorized again, return 409 `integration_credentials_invalid`. A project Azure DevOps does not
show the integration returns 422. An id that names an integration of another kind, or no
integration in your account, returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `project` | `str` | yes | The project's name or id, as the projects list returns it. Between 1 and 200 characters. |
| `search` | `str` | no | Only work item types whose name contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `list_datadog_notification_integration_incident_types`: List a Datadog integration's incident types

List the incident types configured in the Datadog account, by name.

Use a type's `id` as `default_incident_type_id`. The list stops at a fixed number of items,
or early when Datadog is slow, and then `truncated` is true. Narrow it with `search`. If
Datadog times out, cannot be reached or answers with a server error, this returns 503. Keys
Datadog rejects, or an application key without the `incident_settings_read` scope, return
409 `integration_credentials_invalid`. Another refusal from Datadog returns 422.

An id that names an integration of another kind, or no integration in your account,
returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `search` | `str` | no | Only incident types whose name contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `list_jira_notification_integration_issue_types`: List the issue types of a Jira project

List the issue types a ticket in one Jira project can have, by name. Subtask types are
left out.

Use a type's `id` in `default_ticket_fields`. The list stops at a fixed number of items, or
early when Jira is slow, and then `truncated` is true. A project the integration cannot see,
a server URL Jira does not answer at, or another refusal from Jira, returns 422. If Jira
times out, cannot be reached or answers with a server error, this returns 503. Credentials
Jira rejects return 409 `integration_credentials_invalid`. If the Jira site's IP allowlist
blocks Monte Carlo, this returns 422 with a message that says so.

An id that names an integration of another kind, or no integration in your account,
returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `project_id` | `str` | yes | The project whose issue types to list, by the `id` `list_jira_notification_integration_projects` returns. |
| `search` | `str` | no | Only issue types whose name contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `list_jira_notification_integration_projects`: List the projects a Jira integration can see

List the Jira projects the integration's user can see, by name.

Use a project's `id` in `default_ticket_fields`, or to list its issue types. The list stops
at a fixed number of items, or early when Jira is slow, and then `truncated` is true. Narrow
it with `search`. If Jira times out, cannot be reached or answers with a server error, this
returns 503. Credentials Jira rejects return 409 `integration_credentials_invalid`. If the
Jira site's IP allowlist blocks Monte Carlo, this returns 422 with a message that says so. A
server URL Jira does not answer at, or another refusal from Jira, returns 422.

An id that names an integration of another kind, or no integration in your account,
returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `search` | `str` | no | Only projects whose name contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `list_msteams_notification_integration_channels`: List a Microsoft Teams team's channels

List the channels in a Microsoft Teams team that alerts can be sent to, by name.

The list stops at a fixed number of channels, and then `truncated` is true. Narrow it with
`search`. When the request runs out of time before Teams answers, the list is empty and
`truncated` is true; try again. If Teams times out, cannot be reached or answers with a
server error, this returns 503. When Teams refuses Monte Carlo's app access to the team or
no longer finds it, this returns 409 `integration_credentials_invalid`: add the app to the
team again.

An id that names no Microsoft Teams integration in your account returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `search` | `str` | no | Only channels whose name contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `list_servicenow_notification_integration_incident_fields`: List the incident fields a ServiceNow integration can fill in

List the incident fields Monte Carlo can fill in on the ServiceNow instance, by label.

Use a field's `id` as a key in `default_incident_fields`. Read-only fields are left out. An
integration with `supports_fetch_fields` off returns an empty list. The list stops at a
fixed number of items, or early when ServiceNow is slow, and then `truncated` is true.
Narrow it with `search`. If ServiceNow times out, cannot be reached, is offline or answers
with a server error, this returns 503. Credentials ServiceNow rejects, or a user without
access to the field tables, return 409 `integration_credentials_invalid`. A hibernating
instance, or another refusal from ServiceNow, returns 422.

An id that names an integration of another kind, or no integration in your account,
returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `search` | `str` | no | Only fields whose label contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `get_slack_notification_integration_by_workspace`: Find a Slack notification integration by workspace

Find a Slack workspace Monte Carlo's alerting app is installed in, by its Slack ids.

Send exactly one of `team_id` and `enterprise_id`. A reinstall gives the workspace a new
id, and this finds it again.

Returns 404 when none of your Slack integrations matches. Returns 409
`slack_workspace_ambiguous` when more than one does, and the detail names their ids.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `team_id` | `str` | no | The Slack workspace id, such as `T0123ABCD`. Up to 32 characters. |
| `enterprise_id` | `str` | no | The Enterprise Grid organization id, for an app installed across the whole organization. Up to 32 characters. |

### Response

Response fields: id, name, status, channel_count, team_id, enterprise_id, health, created_by, created_time.

| Field | Description |
|---|---|
| `id` | Unique identifier of the integration. |
| `name` | The workspace name. Null when Slack never sent one. Read-only. |
| `status` | Whether the integration can deliver alerts. |
| `channel_count` | How many notification channels deliver alerts through the integration, including channels that belong to no audience. |
| `team_id` | The Slack workspace id, such as `T0123ABCD`. Null for an app installed across a whole Enterprise Grid organization. |
| `enterprise_id` | The Enterprise Grid organization id. Null outside Enterprise Grid. |
| `health` | `OK`, or the reason Slack gave when the app's access stopped working. |
| `created_by` | The user who connected the workspace. |
| `created_time` | When the workspace was connected. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The notification does not exist, or is not visible to the caller.
- The change conflicts with the current state of the notification.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.

## `list_slack_notification_integration_channels`: List a Slack workspace's channels

List the channels in a Slack workspace that alerts can be sent to, by name.

The list is what Monte Carlo last read from Slack, so a channel created moments ago can be
missing. It stops at a fixed number of channels, and then `truncated` is true. Narrow it
with `search`.

An id that names no Slack integration in your account returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |
| `search` | `str` | no | Only channels whose name contains this text, ignoring case. Up to 200 characters. |

### Response

Response fields: items, truncated.

| Field | Description |
|---|---|
| `items` | The items returned, in the list's sort order. |
| `truncated` | True when the list may be incomplete: it hit its limit, ran short of time, or the service failed partway. Narrow it with search, or try again. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.

## `get_slack_notification_settings`: Get a Slack workspace's alert settings

Get how alerts behave in a Slack workspace.

A workspace whose settings can only be changed in the app returns 409
`slack_settings_unavailable`.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |

### Response

Response fields: reply_warning, broadcast_updates.

| Field | Description |
|---|---|
| `reply_warning` | Whether replies in an alert's thread carry a privacy warning. |
| `broadcast_updates` | Whether updates posted in an alert's thread are also sent to the channel. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.

## `get_notification_integration`: Get a notification integration

Get one notification integration, of any kind.

An id that names no integration in your account returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_notification_integrations`, `delete_notification_integration`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |

### Response

Response fields: id, kind, name, status, is_browser_installed, channel_count, created_time, updated_time.

| Field | Description |
|---|---|
| `id` | Unique identifier of the integration. |
| `kind` | The tool the integration delivers alerts to. |
| `name` | The integration's name. For Slack and Microsoft Teams, the workspace or team name. Null when Slack never sent a workspace name. |
| `status` | Whether the integration can deliver alerts. |
| `is_browser_installed` | True for Slack and Microsoft Teams, which are installed from the app in a browser. The API cannot create them. |
| `channel_count` | How many notification channels deliver alerts through the integration, including channels that belong to no audience. |
| `created_time` | When the integration was added. |
| `updated_time` | When Monte Carlo last updated the integration's record. Null for Slack, which keeps no such time. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `delete_notification_integration`: Delete a notification integration

Disconnect a notification integration of any kind, by the id list_notification_integrations returns. Its stored credentials are deleted. Returns 409 `integration_in_use` while any notification channel sends alerts through it, and the detail names those channels: the user removes them, or moves them to another integration, first. A Slack integration stops receiving alerts, and Monte Carlo's app stays in the workspace. A Slack app installed across an Enterprise Grid organization returns 409 `slack_organization_install`: the user disconnects it in the Monte Carlo app. A Microsoft Teams integration is unlinked, and the app stays in the team. Nothing here connects an integration again: the user does that in the Monte Carlo app, or with the CLI or Terraform.

- **Effect:** deletes; destructive and idempotent.
- **Pairs with:** `list_notification_integrations`, `get_notification_integration`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the notification integration, as returned when it is created or listed. |

### Response

Returns `integration_id` and `deleted: true` once the integration is gone.

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; try again after a moment.
