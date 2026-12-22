---
type: dependency
status: active
package: tailwindcss
role: styling
created: 2026-04-20
updated: 2026-12-22
tags: [dependency, styling]
---

# Tailwind

Utility-first CSS framework. GAIA ships **Tailwind v4** with the Vite plugin.

## Companion packages

- `@tailwindcss/vite`: v4 Vite plugin
- `tw-animate-css`: animation utilities shadcn components can use ([[shadcn]])
- `cn`: runtime class composition and conflict merging (see `package.json`)

Tailwind-aware tooling ships via [[gaia-lint]] (`@gaia-harness/lint`), not as direct dependencies:

- `prettier-plugin-tailwindcss`: class auto-sort, loaded by `@gaia-harness/lint/prettier`, which owns the sorting configuration
- `eslint-plugin-better-tailwindcss`: `better-tailwindcss/*` rules, wired via `lint.betterTailwind()` in `apps/web/eslint.config.mjs`
- `stylelint-config-tailwindcss`: extended by `@gaia-harness/lint/stylelint`

## Conventions

The rule for colors is in `apps/web/.claude/skills/react-code/SKILL.md` (`## Components`); the class rules lint enforces are in [[gaia-lint]]. The `.dark` token block in `theme.css`, selected through the `dark` custom variant, powers the [[Theme Flow]]. Token values live in `apps/web/app/styles/theme.css` ([[shadcn Component Layer]]).
