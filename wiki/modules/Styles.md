---
type: module
path: apps/web/app/styles/
status: active
language: css
purpose: Tailwind setup and shared utilities
depends_on: [[Tailwind]]
created: 2026-04-20
updated: 2026-12-28
tags: [module, styles, tailwind]
---

# Styles

`apps/web/app/styles/tailwind.css` is the entry point for [[Tailwind]] v4: it imports Tailwind, `tw-animate-css`, shadcn's Tailwind layer and `theme.css`, and holds `@theme inline`, the base `@layer`, and the few shared `@utility` blocks. `apps/web/app/styles/theme.css` holds the token values: the `:root` and `.dark` blocks and `color-scheme`. Components are styled with role-token utilities in their own class names; a component's own CSS file is the exception, not the rule.

## Color tokens

Each role token holds its light and dark values, so components write one utility, not a `dark:` pair. Which colors a component may use: `apps/web/.claude/skills/react-code/SKILL.md` (`## Components`). The token values are a replaceable placeholder ([[Design System]], [[shadcn Component Layer]]).

## Dark mode pipeline

> [!key-insight] Cookie + inline pre-paint script, not React state
> Dark mode is wired through a cookie read server-side and a synchronous inline script that sets `<html class="dark">` before first paint. `apps/web/app/hooks/use-theme.ts` tracks OS changes post-hydration via `useSyncExternalStore`. React state holds only the choice being saved; no flash of incorrect theme on hydration. See [[Theme Flow]].

The pipeline:

- `apps/web/app/utils/theme.ts`: owns the one `THEME_PREFERENCES` list; the `ThemePreference` type, the `isThemePreference` guard, the action schema, and the `ThemeSwitch` maps all derive from it
- `apps/web/app/utils/theme.server.ts`: reads/writes the `__theme` cookie
- `apps/web/app/hooks/use-theme.ts`: tracks OS `prefers-color-scheme` via `useSyncExternalStore` (`useSystemTheme`), reads the optimistic theme from `PendingThemeContext` (`useOptimisticThemeMode`), and resolves the effective theme (`useOptionalTheme`) from optimistic value, then the loader cookie preference, then OS
- `apps/web/app/routes/resources.theme-switch.tsx`: action + `ThemeFormSchema` only
- `apps/web/app/components/theme-switch/index.tsx`: the `ThemeSwitch` UI
- The `.dark` token block in `theme.css`, selected by the `.dark` class, and `@custom-variant dark` in `tailwind.css`, which drives the `dark:` utilities
- Storybook's `ThemeDecorator`, which sets the `dark` class from the `theme` global ([[Storybook Stories]])

For the current Tailwind plugin inventory, read `apps/web/package.json`.
