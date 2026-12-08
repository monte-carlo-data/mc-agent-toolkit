# `code-repositories` tools

<!-- Rendered from the REST API v2 OpenAPI document by api-codegen; do not edit. -->

Monte Carlo REST API v2 tools of the `code-repositories` tag, as the Monte Carlo MCP server exposes
them. Each section is one tool; its name is the tool to call.

## `list_code_repository_integrations`: List code repository integrations

List the code repository integrations in your account, on every code host.

Integrations are sorted oldest first. A `pending` integration was started in the app but
never finished connecting, and is listed too.

The list is not paged. An account holds a few integrations in normal use.

- **Effect:** read-only.
- **Pairs with:** `list_azure_devops_code_repository_projects`, `get_azure_devops_code_repository_settings`, `list_bitbucket_code_repository_repos`, `get_bitbucket_code_repository_settings`, `get_github_code_repository_settings`, `list_gitlab_code_repository_projects`, `get_gitlab_code_repository_settings`, `get_code_repository_integration`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `type` | one of `github`, `gitlab`, `bitbucket`, `azure_devops` | no | Only integrations on this code host. |

### Response

Returns `items`. Response fields per item: id, type, name, organization, host, status, created_by, created_time, updated_time.

| Field | Description |
|---|---|
| `id` | Unique identifier of the integration. |
| `type` | The code host the integration connects to. |
| `name` | The integration's name. Null when none was set. |
| `organization` | Set for GitHub and Azure DevOps. Null for GitLab, Bitbucket and a pending GitHub Enterprise Server integration. |
| `host` | The code host's address, such as `github.com`. |
| `status` | Whether the integration finished connecting to the code host. |
| `created_by` | Email of the person who added the integration. Null when that user no longer exists. |
| `created_time` | When the integration was added. |
| `updated_time` | When Monte Carlo last updated the integration's record. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- An unexpected error prevented the request from being processed.

## `list_azure_devops_code_repository_projects`: List the Azure DevOps repositories an integration can see

List the repositories in each Azure DevOps project the integration can see.

Use an item's `repository` or `project_id` in the settings.

The list stops at a fixed number of items, or early when Azure DevOps is slow, and then
`truncated` is true. Narrow it with `search`. Azure DevOps lists every repository in one
call, so when it cannot be reached, rate-limits (429), answers with a server error or does
not answer in
time, this returns 503. Credentials Azure DevOps rejects return 409
`integration_credentials_invalid`. An integration that has not finished connecting returns
409.

- **Effect:** read-only.
- **Pairs with:** `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `search` | `str` | no | Only repositories whose name, or whose project's name, contains this text, ignoring case. Up to 200 characters. |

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

## `get_azure_devops_code_repository_settings`: Get an Azure DevOps integration's settings

Get the projects and repositories an Azure DevOps integration covers.

Monte Carlo reads them from the integration's service hooks on Azure DevOps. Credentials
Azure DevOps rejects return 409 `integration_credentials_invalid`.

- **Effect:** read-only.
- **Pairs with:** `update_azure_devops_code_repository_settings`, `delete_azure_devops_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Response fields: project_ids, repositories.

| Field | Description |
|---|---|
| `project_ids` | Azure DevOps projects whose every repository is selected. Sorted. |
| `repositories` | Azure DevOps repositories selected one by one, as `<project id>/<repository id>`. Sorted. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `update_azure_devops_code_repository_settings`: Update an Azure DevOps integration's settings

Change the projects and repositories an Azure DevOps integration reads pull requests from. Use the integration id list_code_repository_integrations returns for type `azure_devops`. Only the fields you send change. A list you send replaces the current one whole, so read the current lists with get_azure_devops_code_repository_settings first and send every entry to keep. Take project_ids and repositories entries from the project_id and repository of list_azure_devops_code_repository_projects items. Monte Carlo adds and removes service hooks on Azure DevOps to match. A project or repository Azure DevOps does not have returns 422 and nothing changes. So does adding a project whose repositories are also selected, or a repository whose project is. A pair already stored together is allowed. Credentials Azure DevOps rejects return 409 integration_credentials_invalid. The user replaces the integration's personal access token with the CLI or Terraform, or reconnects it in the Monte Carlo app. An integration that has not finished connecting returns 409.

- **Effect:** updates in place; idempotent.
- **Pairs with:** `get_azure_devops_code_repository_settings`, `delete_azure_devops_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `project_ids` | `list[str]` | no | Azure DevOps projects whose every repository is selected. Replaces the whole list, and reads return it sorted. Left out, the list is kept. Null or `[]` empties it. Up to 1000 items. |
| `repositories` | `list[str]` | no | Azure DevOps repositories selected one by one, as `<project id>/<repository id>`. Replaces the whole list, and reads return it sorted. Left out, the list is kept. Null or `[]` empties it. Up to 1000 items. |

### Response

Returns the integration after the change. Response fields: project_ids, repositories.

| Field | Description |
|---|---|
| `project_ids` | Azure DevOps projects whose every repository is selected. Sorted. |
| `repositories` | Azure DevOps repositories selected one by one, as `<project id>/<repository id>`. Sorted. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `delete_azure_devops_code_repository_settings`: Reset an Azure DevOps integration's settings

Select no projects or repositories on an Azure DevOps integration. Monte Carlo removes its service hooks on Azure DevOps. The integration stays connected. To disconnect it, use delete_code_repository_integration.

- **Effect:** deletes; destructive and idempotent.
- **Pairs with:** `get_azure_devops_code_repository_settings`, `update_azure_devops_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Returns `integration_id` and `deleted: true` once the integration is gone.

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; try again after a moment.

## `list_bitbucket_code_repository_repos`: List the repositories in a Bitbucket workspace

List the repositories in one Bitbucket workspace.

Use an item's `repository` in the settings. A workspace Bitbucket does not show the
integration returns 422.

The list stops at a fixed number of items, or early when Bitbucket is slow or fails
partway, and then `truncated` is true. Narrow it with `search`, or try again. If Bitbucket
times out, cannot be reached, rate-limits (429) or answers with a server error before any
repository is read,
this returns 503. Credentials Bitbucket rejects return 409 `integration_credentials_invalid`.
An integration that has not finished connecting returns 409.

- **Effect:** read-only.
- **Pairs with:** `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `workspace` | `str` | yes | The workspace's slug, as in its Bitbucket address, such as `acme`. |
| `search` | `str` | no | Only repositories whose name contains this text, ignoring case. Up to 200 characters. |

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

## `get_bitbucket_code_repository_settings`: Get a Bitbucket integration's settings

Get the repositories a Bitbucket integration covers.

An integration that has not finished connecting returns 409.

- **Effect:** read-only.
- **Pairs with:** `update_bitbucket_code_repository_settings`, `delete_bitbucket_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Response fields: repositories.

| Field | Description |
|---|---|
| `repositories` | Bitbucket repositories, as `<workspace>/<repository uuid>` with the uuid in braces, such as `acme/{3f1c0d9e-2b74-4856-9a1f-0c2d4e6f8a10}`. Sorted. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.

## `update_bitbucket_code_repository_settings`: Update a Bitbucket integration's settings

Replace the repositories a Bitbucket integration reads pull requests from. Use the integration id list_code_repository_integrations returns for type `bitbucket`. The repositories list replaces the current one whole, so read the current list with get_bitbucket_code_repository_settings first and send every entry to keep. Take entries from the repository of list_bitbucket_code_repository_repos items. That picker takes the workspace's slug from its Bitbucket address: ask the user, or reuse one from the stored repositories. A repository or workspace Bitbucket does not show the integration returns 422 and nothing changes. Monte Carlo adds a webhook to each newly selected repository and removes those of repositories no longer selected. A webhook Bitbucket refuses is not reported: the repository stays selected, this still returns 200, and sending the settings again retries it. Credentials Bitbucket rejects return 409 integration_credentials_invalid. The user reconnects the integration in the Monte Carlo app. An integration that has not finished connecting returns 409.

- **Effect:** updates in place; idempotent.
- **Pairs with:** `get_bitbucket_code_repository_settings`, `delete_bitbucket_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `repositories` | `list[str]` | no | Bitbucket repositories, as `<workspace>/<repository uuid>` with the uuid in braces, such as `acme/{3f1c0d9e-2b74-4856-9a1f-0c2d4e6f8a10}`. Replaces the whole list, and reads return it sorted. Left out, the list is kept. Null or `[]` empties it. Bitbucket must show the integration each repository and its workspace. Up to 1000 items. |

### Response

Returns the integration after the change. Response fields: repositories.

| Field | Description |
|---|---|
| `repositories` | Bitbucket repositories, as `<workspace>/<repository uuid>` with the uuid in braces, such as `acme/{3f1c0d9e-2b74-4856-9a1f-0c2d4e6f8a10}`. Sorted. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `delete_bitbucket_code_repository_settings`: Reset a Bitbucket integration's settings

Select no repositories on a Bitbucket integration. Monte Carlo removes its webhooks from the repositories. The integration stays connected. To disconnect it, use delete_code_repository_integration.

- **Effect:** deletes; destructive and idempotent.
- **Pairs with:** `get_bitbucket_code_repository_settings`, `update_bitbucket_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Returns `integration_id` and `deleted: true` once the integration is gone.

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; try again after a moment.

## `update_github_code_repository_integration`: Update a GitHub integration

Rename a GitHub integration, by the id list_code_repository_integrations returns for an integration of type `github`. The name is the only field. Leave it out to change nothing. An id of another code host returns 404.

- **Effect:** updates in place; idempotent.
- **Pairs with:** `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `name` | `str` | no | The integration's name in Monte Carlo. Left out, the name is kept. Null clears it. Between 1 and 256 characters. |

### Response

Returns the integration after the change. Response fields: id, type, name, organization, host, status, created_by, created_time, updated_time.

| Field | Description |
|---|---|
| `id` | Unique identifier of the integration. |
| `type` | The code host the integration connects to. |
| `name` | The integration's name. Null when none was set. |
| `organization` | Set for GitHub and Azure DevOps. Null for GitLab, Bitbucket and a pending GitHub Enterprise Server integration. |
| `host` | The code host's address, such as `github.com`. |
| `status` | Whether the integration finished connecting to the code host. |
| `created_by` | Email of the person who added the integration. Null when that user no longer exists. |
| `created_time` | When the integration was added. |
| `updated_time` | When Monte Carlo last updated the integration's record. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.

## `get_github_code_repository_settings`: Get a GitHub integration's settings

Get a GitHub integration's settings.

An integration that has not finished connecting returns 409.

- **Effect:** read-only.
- **Pairs with:** `update_github_code_repository_settings`, `delete_github_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Response fields: show_impact_analysis.

| Field | Description |
|---|---|
| `show_impact_analysis` | Whether Monte Carlo comments on pull requests with the tables and reports they affect. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.

## `update_github_code_repository_settings`: Update a GitHub integration's settings

Change a GitHub integration's settings. Use the integration id list_code_repository_integrations returns for type `github`. The only setting is show_impact_analysis, Monte Carlo's pull request comments. Send false to stop them, true to turn them back on, or leave it out to change nothing. The repositories it covers are chosen in GitHub, not here. An integration that has not finished connecting returns 409.

- **Effect:** updates in place; idempotent.
- **Pairs with:** `get_github_code_repository_settings`, `delete_github_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `show_impact_analysis` | `bool` | no | Whether Monte Carlo comments on pull requests with the tables and reports they affect. Left out, it is kept. Null turns it on. |

### Response

Returns the integration after the change. Response fields: show_impact_analysis.

| Field | Description |
|---|---|
| `show_impact_analysis` | Whether Monte Carlo comments on pull requests with the tables and reports they affect. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.

## `delete_github_code_repository_settings`: Reset a GitHub integration's settings

Restore a GitHub integration's default settings: impact analysis on. The integration stays connected. To disconnect it, use delete_code_repository_integration.

- **Effect:** deletes; destructive and idempotent.
- **Pairs with:** `get_github_code_repository_settings`, `update_github_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Returns `integration_id` and `deleted: true` once the integration is gone.

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.

## `update_gitlab_code_repository_integration`: Update a GitLab integration

Rename a GitLab integration, by the id list_code_repository_integrations returns for an integration of type `gitlab`. The name is the only field. Leave it out to change nothing. An id of another code host returns 404.

- **Effect:** updates in place; idempotent.
- **Pairs with:** `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `name` | `str` | no | The integration's name in Monte Carlo. Left out, the name is kept. Null clears it. Between 1 and 256 characters. |

### Response

Returns the integration after the change. Response fields: id, type, name, organization, host, status, created_by, created_time, updated_time.

| Field | Description |
|---|---|
| `id` | Unique identifier of the integration. |
| `type` | The code host the integration connects to. |
| `name` | The integration's name. Null when none was set. |
| `organization` | Set for GitHub and Azure DevOps. Null for GitLab, Bitbucket and a pending GitHub Enterprise Server integration. |
| `host` | The code host's address, such as `github.com`. |
| `status` | Whether the integration finished connecting to the code host. |
| `created_by` | Email of the person who added the integration. Null when that user no longer exists. |
| `created_time` | When the integration was added. |
| `updated_time` | When Monte Carlo last updated the integration's record. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.

## `list_gitlab_code_repository_projects`: List the GitLab projects an integration can see

List the projects in each GitLab group the integration can see.

Use an item's `project` or `group_id` in the settings. Groups and projects come by name.

The list stops at a fixed number of items, or early when GitLab is slow or fails partway,
and then `truncated` is true. Narrow it with `search`, or try again. A slow search can stop
before it finds a match, and then the list is empty and `truncated` is true. If GitLab times
out, cannot be reached, rate-limits (429) or answers with a server error before any project
is read, this returns 503. Credentials GitLab rejects return 409
`integration_credentials_invalid`. An integration that has not finished connecting returns
409.

- **Effect:** read-only.
- **Pairs with:** `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `search` | `str` | no | Only projects whose name or path contains this text. Up to 200 characters. |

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

## `get_gitlab_code_repository_settings`: Get a GitLab integration's settings

Get a GitLab integration's settings, and the groups and projects it covers.

An integration that has not finished connecting returns 409.

- **Effect:** read-only.
- **Pairs with:** `update_gitlab_code_repository_settings`, `delete_gitlab_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Response fields: show_impact_analysis, group_ids, projects.

| Field | Description |
|---|---|
| `show_impact_analysis` | Whether Monte Carlo comments on pull requests with the tables and reports they affect. |
| `group_ids` | GitLab groups whose every project is selected, by group id, such as `4821`. Sorted. |
| `projects` | GitLab projects selected one by one, as `<group id>/<project id>`, such as `4821/77103`. A group is in `group_ids` or has projects here, not both. Sorted. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.

## `update_gitlab_code_repository_settings`: Update a GitLab integration's settings

Change a GitLab integration's settings and the groups and projects it reads pull requests from. Use the integration id list_code_repository_integrations returns for type `gitlab`. Only the fields you send change. A list you send replaces the current one whole, so read the current lists with get_gitlab_code_repository_settings first and send every entry to keep. Take group_ids and projects entries from the group_id and project of list_gitlab_code_repository_projects items. A group or project GitLab does not show the integration, or a project outside its entry's group, returns 422 and nothing changes. A group in group_ids that also has entries in projects, after merging with the stored lists, returns 422. Monte Carlo adds a webhook to each newly selected group and removes those of groups no longer selected. If GitLab refuses a webhook, this returns 422 webhook_refused, the selection is kept, and sending it again retries the missing webhooks. Credentials GitLab rejects return 409 integration_credentials_invalid. The user reconnects the integration in the Monte Carlo app. An integration that has not finished connecting returns 409.

- **Effect:** updates in place; idempotent.
- **Pairs with:** `get_gitlab_code_repository_settings`, `delete_gitlab_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |
| `show_impact_analysis` | `bool` | no | Whether Monte Carlo comments on pull requests with the tables and reports they affect. Left out, it is kept. Null turns it on. |
| `group_ids` | `list[str]` | no | GitLab groups whose every project is selected, by group id, such as `4821`. Replaces the whole list, and reads return it sorted. Left out, the list is kept. Null or `[]` empties it. Up to 1000 items. |
| `projects` | `list[str]` | no | GitLab projects selected one by one, as `<group id>/<project id>`, such as `4821/77103`. A group is in `group_ids` or has projects here, not both. Replaces the whole list, and reads return it sorted. Left out, the list is kept. Null or `[]` empties it. Up to 1000 items. |

### Response

Returns the integration after the change. Response fields: show_impact_analysis, group_ids, projects.

| Field | Description |
|---|---|
| `show_impact_analysis` | Whether Monte Carlo comments on pull requests with the tables and reports they affect. |
| `group_ids` | GitLab groups whose every project is selected, by group id, such as `4821`. Sorted. |
| `projects` | GitLab projects selected one by one, as `<group id>/<project id>`, such as `4821/77103`. A group is in `group_ids` or has projects here, not both. Sorted. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An argument is invalid; the error names the field.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; the tool retries once after the wait Monte Carlo asks for.

## `delete_gitlab_code_repository_settings`: Reset a GitLab integration's settings

Restore a GitLab integration's defaults: impact analysis on and no groups or projects selected. Monte Carlo removes its webhooks from the groups. The integration stays connected. To disconnect it, use delete_code_repository_integration.

- **Effect:** deletes; destructive and idempotent.
- **Pairs with:** `get_gitlab_code_repository_settings`, `update_gitlab_code_repository_settings`, `list_code_repository_integrations`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Returns `integration_id` and `deleted: true` once the integration is gone.

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- The change conflicts with the current state of the integration.
- An unexpected error prevented the request from being processed.
- Monte Carlo is busy or temporarily unavailable; try again after a moment.

## `get_code_repository_integration`: Get a code repository integration

Get one code repository integration, on any code host.

An id that names no integration in your account returns 404.

- **Effect:** read-only.
- **Pairs with:** `list_code_repository_integrations`, `delete_code_repository_integration`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Response fields: id, type, name, organization, host, status, created_by, created_time, updated_time.

| Field | Description |
|---|---|
| `id` | Unique identifier of the integration. |
| `type` | The code host the integration connects to. |
| `name` | The integration's name. Null when none was set. |
| `organization` | Set for GitHub and Azure DevOps. Null for GitLab, Bitbucket and a pending GitHub Enterprise Server integration. |
| `host` | The code host's address, such as `github.com`. |
| `status` | Whether the integration finished connecting to the code host. |
| `created_by` | Email of the person who added the integration. Null when that user no longer exists. |
| `created_time` | When the integration was added. |
| `updated_time` | When Monte Carlo last updated the integration's record. |

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- An unexpected error prevented the request from being processed.

## `delete_code_repository_integration`: Delete a code repository integration

Disconnect a code repository integration on any code host, by the id list_code_repository_integrations returns. Deletes it with its pull request history, its PR agent settings and the Reinforcement Loop code repositories that read through it. Monte Carlo also removes its webhooks, service hooks or GitHub app installation on the code host. That cleanup is best effort: the integration is deleted even when the code host cannot be reached or rejects its credentials. An Azure DevOps integration's webhook key is revoked. Nothing here connects an integration again: the user does that in the Monte Carlo app, or with the CLI or Terraform for an Azure DevOps personal access token.

- **Effect:** deletes; destructive and idempotent.
- **Pairs with:** `list_code_repository_integrations`, `get_code_repository_integration`.

### Arguments

| Argument | Type | Required | Description |
|---|---|---|---|
| `integration_id` | `str` | yes | Id of the code repository integration, as returned when it is created or listed. |

### Response

Returns `integration_id` and `deleted: true` once the integration is gone.

### What can fail

- Authentication credentials are missing or invalid.
- The request was authenticated, but the caller is not allowed to perform this operation. Read `code` to tell the reasons apart: `account_frozen` means the account is paused, rather than that the caller lacks permission.
- The integration does not exist, or is not visible to the caller.
- An unexpected error prevented the request from being processed.
