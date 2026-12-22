---
type: module
path: apps/web/app/
status: active
language: typescript
purpose: Top-level folder layout of the app
created: 2026-04-20
updated: 2026-12-23
tags: [module, structure]
---

# Folder Structure

The repo is a monorepo. The harness (`.claude/`, `.gaia/`, `.githooks/`, `.github/`, `wiki/`) lives at the root and the React app lives in the `apps/web/` package, which holds its own `package.json`, build config, tests, Storybook, and `.claude/` skills and rules. Further workspace members, such as a library under `packages/` or another app under `apps/`, sit beside it and are registered the same way; the root `typecheck`, `lint` and `test:ci` scripts run across every member. [[Package Descriptor]] describes how the harness finds the packages.

`apps/web/app/` is organized by responsibility, not by feature. Each top-level folder owns one concern:

| Folder             | Concern                                    | Wiki page      |
| ------------------ | ------------------------------------------ | -------------- |
| `components/`      | Shared UI components                       | [[Components]] |
| `hooks/`           | Global custom hooks                        | [[Hooks]]      |
| `languages/`       | TypeScript-based i18n strings              | [[i18n]]       |
| `middleware/`      | React Router middleware                  | [[Middleware]] |
| `pages/`           | Page-specific UI, organized by route path  | [[Pages]]      |
| `routes/`          | Thin route files (data exports, render)    | [[Routing]]    |
| `services/`        | API wrapper + domain services              | [[Services]]   |
| `sessions.server/` | Server-only signed cookie for language      | [[Sessions]]   |
| `state/`           | App-wide state and providers               | [[State]]      |
| `styles/`          | Tailwind entry and theme tokens            | [[Styles]]     |
| `types/`           | Global TS types                            | -              |
| `utils/`           | Pure helpers                               | [[Utils]]      |

## Conventions

- The `pages/` vs `components/` split is load-bearing; see [[Thin Routes]] and [[Pages]] for the rationale
- `*.server` files and `.server/` directories stay out of the client bundle; a `<name>.server/` folder suffix does not (see [[Sessions]])
- Top-level files: `entry.client.tsx`, `entry.server.tsx`, `root.tsx` and `routes.ts` use React Router's required names; `i18n.ts`, `env.server.ts` and `action-paths.ts` are app-level modules; read them directly rather than mirroring their contents here.
