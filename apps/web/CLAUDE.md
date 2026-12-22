# Frontend

- Paths in prose inside the rules and skills under `apps/web/.claude/` (`app/`, `test/`, `.playwright/`, `.storybook/`, `public/`, config files) are relative to `apps/web/`. Their shell commands are written to run from the repo root, so they carry the `apps/web/` prefix or use the root `pnpm` proxies.
- `.claude/`, `.gaia/`, and `wiki/` paths are repo-root paths; the frontend's own are spelled `apps/web/.claude/...`.
- Before planning or writing code under `app/`, load the `react-code` skill and read the rules in `apps/web/.claude/rules/` that match the files you will touch.
