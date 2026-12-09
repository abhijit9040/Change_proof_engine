# Support — ChangeProof

**Maintainer:** `<COMPANY_NAME>`  
**Support Contact:** `<SUPPORT_EMAIL>`  

## Troubleshooting First Steps

Before reporting a bug, open the **ChangeProof** page in your Jira project's left sidebar and run the **Setup check** tab:

- **Releases / Fix versions check fails**: Enable the **Releases** feature / Fix Versions field in the project settings.
- **Workflow statuses check fails**: Ensure the project workflow includes statuses named `To Do`, `In Review`, `Approved`, and `Done` (case-insensitive). In team-managed projects, add a board column named `Approved`.
- **Rovo returns `unknown` for a control**: `unknown` indicates that required Jira data (changelog pages, linked issue labels, or exact `> 1 day` release-date ordering) could not be verified from available data. Check Jira permissions for the signed-in user and retry.

## Reporting an Issue

Send an email to `<SUPPORT_EMAIL>` with:

1. App version / build stamp shown at the bottom of the ChangeProof project page (for example, `phase-4d`).
2. Whether the issue occurred in **Rovo Chat** or on the **Jira Project Page** (`Releases`, `Setup check`, or `Demo data`).
3. The pass/fail results from the **Setup check** tab and any error `code` / `message` shown in the UI or Rovo response.
4. Steps to reproduce the issue (please do **not** send private issue content, emails, or credentials).
