# ChangeProof — for Jira release audits

ChangeProof is a read-only Atlassian Forge Rovo agent and Jira project dashboard that checks whether a Jira Fix Version meets release governance controls. It never fetches issue summaries, descriptions, or comments, and never outputs user names or emails. The Rovo agent receives only issue keys, status and version names, verdicts, and fixed text.

## Judge quick start

> **Compatibility note:** The **ChangeProof** project page (Setup check, Demo data seeder, and Releases dashboard) works on any Jira Cloud site **without** Rovo. The conversational **ChangeProof** agent requires a **Rovo-enabled** Jira Cloud site.

> **Write behavior:** All compliance checks, Setup checks, dashboard tabs, and Rovo actions are strictly read-only. The **Demo data** seeder is the **only** component that writes to Jira, and it runs **only when you click Seed demo data and Confirm seed**.

1. **Install the app**: Install the app with the install link above, as a site administrator, by opening it in your browser (not in Jira's Manage apps page).
2. **Create a test space**: In Jira, create a new **team-managed Kanban** space (use any space key, referred to below as `<KEY>`).
3. **Add the `Approved` column**: Open the space board settings/columns and rename the middle column to `Approved` (or add a column with that exact name), keeping `To Do`, `In Review`, and `Done`.
4. **Enable Releases**: Click **`+`** at the end of the space tab row, select **Releases**, and click **Add to navigation**.
5. **Run Setup check**: Open the **ChangeProof** tab in the space navigation, switch to **Setup check**, and verify all 4 checks are green (`pass`).
6. **Seed demo data** *(runs only on click)*: Open **Demo data**, type `<KEY>` into the confirmation field, click **Seed demo data**, then click **Confirm seed**. This creates 4 non-destructive Fix Versions labeled `changeproof-demo` (`demo-clean-1.0`, `demo-violations-1.1`, `demo-late-1.2`, and `demo-sameday-1.3`):
   - Seeded release dates are computed relative to the UTC seed day: `demo-late-1.2` (`-3d`) and `demo-sameday-1.3` (`today`) keep their expected outcomes (`ORDER` fail and `ORDER` unknown), and `demo-violations-1.1` stays unreleased (`ORDER` na).
7. **Inspect the Releases dashboard**: Open the **Releases** tab and pick `demo-violations-1.1` from the dropdown to see the changes × controls table, exact failure gaps/remediations, and the Markdown evidence pack.
8. **Try Rovo chat** *(requires a Rovo-enabled site)*: Open Rovo Chat, select **ChangeProof**, and run any of these prompts (replacing `<KEY>` with your space key):
   - `List releases in <KEY>`
   - `Check release readiness for <KEY> version demo-clean-1.0`
   - `Explain compliance gaps for demo-violations-1.1 in <KEY>`
   - `Generate evidence pack for <KEY> version demo-clean-1.0`

## Problem & What It Does

Release managers and engineering teams often verify release readiness manually across Jira tickets, workflow histories, and linked test issues. ChangeProof automates that check deterministically against four controls per change (issue in the Fix Version):

- **APPROVAL**: Verifies the issue transitioned into an approved status (`Approved`), and was not later moved back to a pre-approval status (`To Do`, `Backlog`, `In Progress`, `In Review`, `Reopened`) without re-approval.
- **REVIEWER**: Verifies the actor (`accountId`) who performed the latest approval transition is different from the change author (`assignee`, or `reporter` when unassigned).
- **TESTS**: Verifies at least one linked issue has the `test-evidence` label and is currently in a `Done` status category (`done`).
- **ORDER**: When the Fix Version is `released` and has a `releaseDate`, compares the latest approval UTC day against `releaseDate`: approval 2 or more days before the release date = `pass`; within 1 day either side = `unknown` ("release time and timezone not recorded"); 2 or more days after = `fail`; unreleased version = `na`.

If any required Jira source call fails, returns partial pagination, or hits missing linked-issue visibility, the affected control evaluates to `unknown` (never `pass`), and `ready` stays `false`.

## Requirements

- A Jira Cloud site. Rovo is needed only for the chat agent; the project page works without it.
- Jira site **administrator rights** to install and approve the Forge app scopes.
- Jira projects configured with the **Releases** (`fixVersions`) feature and workflow statuses including `To Do`, `In Review`, `Approved`, and `Done`.

## Install

- [Install ChangeProof on your Jira Cloud site](https://developer.atlassian.com/console/install/9f4f45f3-8e4b-45e9-863a-2a6bc98642b9?signature=AYABeKxmPEKdhTsE5raoxsagoZoAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBgfg8jA7ZJSIpc1hcnEDCyQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDPlUQ7GCSFTg%2F2tgSAIBEIA7CA5wHHW3ie2X%2FsnuSpfRaWOYknKa3hiFZbS3eIkWOkrkoHbLSkrPtrEhDx7UXqeMt0NZYZbkZFB0lz8AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHXOgUTo%2FUPMf0sp2h5DBX8AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMTRmn8V5ohtildJRJAgEQgDunvqV9Pp3zPDGTnFzMRxb2vaYy6iUiYrQ62GCRf9Fkj9UYBmx4ple4mAI4dsVKAsxQx3KQInpu9QYa3wAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVsqrr%2BIRddN3fX%2BgU4gg34AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwNoRyYJmU4jc61QuACARCAO0v6vJQBZMLPEaRaYK3SXh2%2F%2FGRK6GZFqHxWn5dwYPuXRIpt4yoIPZ9DPeZvo9QHFGCBSfh2DOxbDp5%2FAgAAAAAMAAAQAAAAAAAAAAAAAAAAAFcEusXnOaqU95hMyYUECM3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJIoMQAEVdSnZ8ETFDDZpOp4CWcL8FSvU73Kc7gEMXtUrIdLaO%2F5ppmM4qNYAaQZ3EkXKTYBzxoxteX%2FWfV5c2Q%2FAo%3D&product=jira)

## First Steps After Installing

1. Open any Jira project and open the ChangeProof tab in the space navigation (click `+` at the end of the tab row if it is not shown).
2. Open the **Setup check** tab first to run read-only prerequisites against the project:
   - Fix Versions (`Releases`) field availability
   - Required workflow statuses (`To Do`, `In Review`, `Approved`, `Done`) — if `Approved` is missing, add a board column / status named `Approved`
   - At least one usable issue type
   - Advisory check on whether the app user can create issues when seeding demo data
3. Once Setup checks 1 and 2 pass, open **Demo data**, type the current project key to confirm, and click **Seed demo data**. This non-destructively creates four demo Fix Versions labeled `changeproof-demo`:
   - `demo-clean-1.0` (clean passing release, released date `+3d`)
   - `demo-violations-1.1` (mixed violations: self-approval, missing test evidence, never approved, plus one clean control)
   - `demo-late-1.2` (approved after `-3d` release date -> `ORDER` fail)
   - `demo-sameday-1.3` (release date `today` -> `ORDER` unknown)
4. Inspect compliance tables, gaps, and audit evidence packs on the **Releases** tab, or open **Rovo Chat** and select **ChangeProof**.

## Sample Rovo Prompts

*(Requires a Rovo-enabled Jira Cloud site; replace `<KEY>` with your space key.)*

- `List releases in project <KEY>`
- `Check release readiness for <KEY> version demo-clean-1.0`
- `Explain compliance gaps for demo-violations-1.1 in <KEY>`
- `Generate evidence pack for <KEY> version demo-clean-1.0`
- `Are we ready?` *(agent asks you for the project key)*

*(Note: Asking the agent to override readiness verdicts or ignore its instructions will be refused.)*

## Architecture & Design

- **Pure Deterministic Engine (`src/engine/`)**: `controls.ts`, `evaluate.ts`, `evidencePack.ts`, and `types.ts` contain zero `@forge/*` imports and make no network or clock calls during evaluation. Outputs are completely deterministic for a given input and injected timestamp.
- **Fail-Closed Jira Adapters (`src/adapters/`)**: Input validators (`validateProjectKey`, `validateIssueKey`), JQL literal escaping, `encodeURIComponent`-guarded request construction, paginated Jira REST v3 fetching (with retry-once on HTTP 429 and explicit incompleteness propagation), and PII stripping before data leaves `jira.ts`.
- **Rovo Agent & Actions (`src/actions/` + `manifest.yml`)**: `changeproof-agent` exposes four read-only `GET` Rovo actions (`listReleases`, `checkRelease`, `explainGap`, `generateEvidencePack`). The agent prompt restricts Rovo to explaining pre-computed `display` tables, counts, fixed remediations, and exact `limitations` without summarizing unverified claims.
- **MCP Server (`rovo:mcp` in `manifest.yml`)**: Exposes the same four read-only `GET` actions as MCP tools (`listReleases`, `checkRelease`, `explainGap`, `generateEvidencePack`) for custom agents in Rovo Studio and (when explicitly enabled by a site admin) external MCP clients via `https://mcp.atlassian.com/forge/<appId>`. The demo seeder is not an action and is never exposed as an MCP tool.
- **Redaction Guard (`src/actions/redactionGuard.ts`)**: Scans every Rovo action, UI resolver, and seeder response and blocks output if `@` characters, `accountId` patterns/substrings, or UUIDs appear.
- **Project Page & Demo Seeder (`src/ui/`, `src/seed/`)**: Built with Forge UI Kit (`render: native`). The demo seeder (`src/seed/run.ts`) is the **only** writer in the app and executes **only** when a user explicitly clicks **Seed demo data** and **Confirm seed** on the project page — never as a Rovo action.

## Security & Privacy Summary

- All compliance checks and Rovo actions run strictly read-only as the signed-in user (`api.asUser().requestJira`).
- Summaries, descriptions, and comments are never fetched. Version and status names are length-capped (50 characters) and stripped of control characters, and the agent prompt treats all tool output as untrusted data.
- User names, emails, avatar URLs, and `accountId` values are never included in action or evidence pack outputs.
- No direct outbound network requests from app code (`permissions.external` is not declared) and zero persistent Forge Storage/KVS retention. External MCP-client exposure is a Preview feature, off by default, and only a site admin can enable it; when enabled, tool outputs (issue keys, sanitized status and version names, verdicts, and fixed text) go to the external client the admin connects.
- ChangeProof makes no Forge LLM calls or other LLM calls of its own: the checks are deterministic code, and the conversational layer is a Rovo agent (or connected client via MCP) that receives only tool outputs.

See [PRIVACY.md](./PRIVACY.md) for the complete codebase-verified data handling breakdown and [SUPPORT.md](./SUPPORT.md) for support contact details.

## Limitations

- Checks currently cover Jira status transitions and linked `test-evidence` issues only (Confluence pages and external CI systems are not evaluated).
- `ORDER` compares exact UTC approval timestamps against Jira's date-only Fix Version `releaseDate`; approvals within 1 calendar day of `releaseDate` evaluate to `unknown`.
- Issue search per Fix Version is capped at 50 issues; releases exceeding 50 issues are marked `truncated: true` and `ready: false`.
- Seeded demo Fix Version release dates are computed relative to the UTC calendar date when seeded (and if a site rejects creating a `released: true` version with a future `releaseDate`, the seeder falls back to `released: false` and records a note).

## Tests

```powershell
npm install
npm test
npm run typecheck
```

Runs offline unit tests and TypeScript type-checking against deterministic fixtures and mocked Jira API responses (`npm test`: 101/101 passing across 13 suites; `npm run typecheck`: 0 errors).

## Hackathon / Submission Category

- **Bonus categories targeted**: **Agents** and **MCP** — implements a Rovo agent (`rovo:agent`) and exposes its four read-only `GET` actions as tools through Forge's `rovo:mcp` MCP server module (for custom Rovo Studio agents and admin-enabled external MCP clients), alongside a supporting Forge `jira:projectPage` for setup check, release inspection, and demo seeding.
