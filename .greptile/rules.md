# Review Guidelines

Be concise and direct. Stay quiet on clean PRs. Skip formatting, lint, or type issues that CI already checks.

Severity mapping:

- P0/P1 (blocking): bugs, data loss, broken upgrades/migrations, security flaws, broken tests, stale in-repo `docs/`, or violations of the repo invariants below.
- P2 (non-blocking): refactoring, duplication cleanup, or minor maintainability improvements.

Repo invariants:

- **Migrations:** Never edit already-applied migrations in `src/lib/server/db/migrations/`. New schema changes must be in a new migration and safe for non-empty SQLite tables.
- **Svelte & TypeScript:** Use Svelte 5 without runes. Read page state from `#stores/page.ts`, never `$app/state` (it does not update in non-runes components). Do not use `any`. Use shared UI components (`docs/frontend/ui.md`) instead of raw interactive HTML elements.
- **Public API:** Extend `/api/v1/*` for public API work, update OpenAPI YAML first, and regenerate committed API artifacts (`docs/backend/api.md`).
- **In-repo docs:** Check whether changed behavior, defaults, or limits contradict files under `docs/` (indexed by `docs/ARCHITECTURE.md`), even if the PR description claims no doc updates are needed. Docs describe how the system works now, not history or before/after measurements.
- **Copy:** Do not use em dashes in docs, comments, or user-facing strings.
