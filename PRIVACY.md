# Privacy Policy — ChangeProof

**Provider:** Independent developer (Abhijit Sahoo)  
**Support / Privacy Contact:** GitHub Issues: https://github.com/abhijit9040/Change_proof_engine/issues  

This document describes strictly what the ChangeProof Forge app reads, writes, processes, and stores, verified directly against the application source code (`manifest.yml` and `src/`).

## 1. Jira Data Read

When checking release compliance (via Rovo actions or the project page **Releases** tab), ChangeProof executes Jira REST API v3 `GET` requests in the signed-in user's context (`api.asUser().requestJira`):

- **Project versions & statuses**: Fix Version `name`, `released`, `releaseDate`, and `archived` flags (`/rest/api/3/project/{key}/versions`), plus project workflow status names (`/rest/api/3/project/{key}/statuses`).
- **Release issues & links**: JQL search (`/rest/api/3/search/jql`) explicitly requests only `fields=assignee,reporter,labels,status,fixVersions,issuelinks` for the selected project and Fix Version (capped at 50 issues). It does **not** request issue `summary`, `description`, or `comment` fields.
- **Linked `test-evidence` issues**: Batch JQL `key in (...)` lookup requests only `fields=labels,status` to verify whether a linked issue has the `test-evidence` label and is in a `Done` status category.
- **Issue changelog transitions**: `/rest/api/3/issue/{key}/changelog` reads status change timestamps (`created`), `fromString`/`toString` status names, and transition `author.accountId`.
- **Site base URL (optional UI/link formatting)**: `/rest/api/3/serverInfo` reads only the site `baseUrl` origin so Markdown evidence packs and UI links can link to issue keys.

When running the **Setup check** or **Demo data** seeder on the Jira project page (`src/seed/setupCheck.ts` and `src/seed/run.ts`), ChangeProof also reads:

- `/rest/api/3/field`, `/rest/api/3/issuetype/project`, `/rest/api/3/issueLinkType`, `/rest/api/3/project/{key}/role` (read-only setup diagnostics)
- `/rest/api/3/myself` and `/rest/api/3/user/assignable/search` (to determine distinct assignee/author `accountId`s when seeding demo changes)
- `/rest/api/3/issue/{key}/transitions` (to advance newly seeded demo issues through statuses)

## 2. Data Minimized & Never Output

- **In-memory PII stripping**: `src/adapters/jira.ts` maps Jira user objects (`assignee`, `reporter`, changelog transition `author`) to `{ accountId, displayName }` only and discards `emailAddress`, `avatarUrls`, `self`, and `timeZone` immediately inside the adapter.
- **Zero PII / free text in outputs**: Rovo actions (`src/actions/handlers.ts`), evidence packs (`src/engine/evidencePack.ts`), dashboard resolvers (`src/seed/dashboardResolvers.ts`), and seeder results never output Jira issue summaries, descriptions, comments, user display names, email addresses, or `accountId` values. Output strings include only project/issue keys, sanitized version names (capped at 50 characters, control characters stripped), sanitized status names, timestamps, control verdict counts, and fixed remediation/limitation text.
- **Fail-closed redaction guard**: `src/actions/redactionGuard.ts` validates every Rovo action, resolver, and seeder output before returning it, blocking any response that contains `@` characters, `accountId` strings/substrings, or UUID patterns.

## 3. Jira Data Written

- **Read-only compliance & Rovo path**: All Rovo actions (`listReleases`, `checkRelease`, `explainGap`, `generateEvidencePack`) and the **Releases** / **Setup check** dashboard tabs perform **zero writes**.
- **Demo data seeder is the only writer (`src/seed/run.ts`)**: `src/seed/run.ts` is the only code in the app that performs Jira writes, and it runs **only when a user clicks Seed demo data and Confirm seed** in the **Demo data** tab on the project page (after typing the project key confirmation). It never modifies or deletes pre-existing issues or Fix Versions; it only creates new demo Fix Versions (`POST /rest/api/3/version`), demo issues labeled `changeproof-demo` and linked `test-evidence` issues (`POST /rest/api/3/issue`), transitions on those newly created issues (`POST /rest/api/3/issue/{key}/transitions`), and issue links (`POST /rest/api/3/issueLink`) within that project.

## 4. Where Data Goes

By default (and unless a site admin enables external MCP-client exposure), data stays within Atlassian's Forge runtime (`nodejs24.x`) and your Jira Cloud site:

- `manifest.yml` declares **no** `permissions.external` block.
- Application code (`src/`) makes **no** `fetch()` or external HTTP calls to non-Atlassian hosts; all Jira API requests go exclusively through `@forge/api` (`requestJira`).
- Resolver timing logs (`console.log` in `src/seed/dashboardResolvers.ts` and `src/seed/forgeResolver.ts`) emit only `{ fn, durationMs, issueCount, truncated }` with no issue keys, account IDs, names, or emails.
- Action outputs (issue keys, sanitized status and version names, verdicts, and fixed text) are returned to the Rovo agent, which Atlassian operates. ChangeProof calls no other LLM and does not use Forge LLMs.
- **MCP tool exposure (Preview)**: The same four read-only `GET` actions (`listReleases`, `checkRelease`, `explainGap`, `generateEvidencePack`) are also exposed as MCP tools (`rovo:mcp`) for custom agents in Rovo Studio. External-client exposure (`https://mcp.atlassian.com/forge/<appId>`) is a Preview feature that is **off by default**, and **only a site admin can enable it** per site in Atlassian Administration (**Apps > Sites > your site > Connected apps**). When enabled, tool outputs (issue keys, sanitized status and version names, verdicts, and fixed text) are sent to the external MCP client the admin connects and the user authorizes; ChangeProof still calls no other LLM and does not use Forge LLMs.

## 5. Data Retention

**Zero persistent retention.** ChangeProof declares no Forge storage scopes and uses no `@forge/kvs`, `@forge/sql`, legacy Forge `storage`, or external databases. Every compliance evaluation and evidence pack is computed statelessly in memory per request and discarded immediately after returning the response.
