# ChangeProof Agent Rules

- **Architecture layering**: Keep `src/engine/` pure (no `@forge/*`, clock, or network); `src/adapters/` talks to Jira REST v3; `src/actions/` is a thin wrapper; `src/ui/` imports no adapters or `@forge/api`.
- **Workflow**: Write tests first before behavior changes; add no new dependencies without explicit user approval.
- **Privacy & redaction**: Never output Jira free text (`summary`, `description`, comments), user display names, emails, or `accountId`s from any action or resolver.
- **Access boundaries**: The Rovo agent (`changeproof-agent`) is strictly read-only; the UI demo data seeder (`src/seed/run.ts`) is the only writer.
- **Install stability**: Never alter `manifest.yml` scopes or modules after sharing the install link (major-version upgrades do not auto-reach installed sites).
- **Commands**: `npm test`, `npm run typecheck`, `forge lint`.
- **Human-only operations**: Never run `forge deploy` or `forge install`.
