---
type: overview
title: GAIA Overview
status: mature
created: 2026-04-20
updated: 2026-12-28
tags: [overview, gaia]
---

# GAIA

GAIA, a harness for Claude Code, eliminates the multi-day setup tax on new projects: linting, testing, i18n, CI, pre-commit hooks, dark mode, Storybook, MSW, and Claude Code integration are all wired together and working, not just installed.

## Philosophy

GAIA ships a vendored [[shadcn]] component layer you own ([[shadcn Component Layer]]). Every tool is pre-configured but **removable**.

See [[GAIA Philosophy]] for the long version.

## Tech Stack at a Glance

- **Framework**: [[React Router]] (SSR, file-based routing via [[fs-routes]])
- **Forms**: [[Conform]] + [[Zod]] with `ConformField` around ui controls, see [[Form Components]]
- **Styling**: [[Tailwind]] v4 with `cn` and role tokens, [[shadcn]] components, and [[lucide-react]] icons
- **i18n**: [[remix-i18next]] with TypeScript language files (not JSON)
- **State**: minimal; `apps/web/app/state/index.tsx` holds only the theme choice being saved; the stored theme is cookie-based
- **Testing**: [[Vitest]] running [[Storybook]] stories as component tests ([[Stories as Tests]]) + [[Playwright]] + [[Chromatic]], with MSW seed data shared across them
- **Mocking**: [[MSW]] + `@msw/data` for tests, Storybook, and dev
- **Storybook** with links, i18n, dark mode, Vitest and a11y addons; the MSW addon is wired, so stories mock the API through msw handlers installed in `beforeEach` and read seed data from the shared `@msw/data` collections
- **Quality**: 20+ ESLint plugins, Prettier, Stylelint, [[Pre-commit Hooks]] with [[lint-staged]]
- **Claude Code**: [[Claude Integration]] with skills, rules, hooks, agents

## Top-Level Architecture

```
apps/web/app/
├── components/       shared UI (button, form/*, toast, layout, ...)
├── hooks/            global custom hooks
├── languages/        TS-based i18n (en by default)
├── middleware/       trailing-slash redirect, i18next, failed requests
├── pages/            page-specific UI
├── routes/           thin route files (data exports, page render)
├── services/         api wrapper (Ky) + gaia/* domain services
├── sessions.server/  server-only signed cookie (language)
├── state/            App-wide state and providers
├── styles/           tailwind.css, theme.css
├── types/            global TS types
├── utils/            shared helpers
├── root.tsx          root layout, i18n hookup, theme, toast
├── routes.ts         fs-routes route config
└── env.server.ts     Zod-validated env vars
```

See [[Folder Structure]] for the full breakdown.

## Routes

Route files are flat, dot-delimited, and grouped by name prefix. See [[Routing]].

## Quality Gate

Every change passes through [[Quality Gate]]: value sets → typecheck → lint → unit test → E2E → dev smoke → build. Pre-commit hooks enforce a subset on every commit; Claude runs the full pipeline before any source-touching commit (`gaia audit run` groups the steps into its own tiers, see [[Quality Gate#The audit's tiers]]). Zero tolerance for warnings.

## Knowledge Hygiene

`/gaia-cleanse` runs a two-stage Sonnet audit (research → mechanical apply, gated by sha256 + verbatim drift checks) over memory, wiki, auto-loaded `CLAUDE.md` files, and `.claude/rules/`. Flags duplication, stale entries, conflicting instructions, and auto-load bloat, with wiki as the source of truth (broken wikilinks are repaired by `/gaia-wiki`). See [[GAIA Cleanse]].

## See also

[[GAIA Philosophy]], [[Folder Structure]], [[Quality Gate]], [[Claude Integration]], [[Form Components]]
