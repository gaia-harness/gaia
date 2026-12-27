---
type: module
path: apps/web/app/state/
status: active
language: typescript
purpose: Composition point for app-wide state and providers
created: 2026-04-20
updated: 2026-12-28
tags: [module, state]
---

# State

`apps/web/app/state/index.tsx` defines a single `<State>` component that `root.tsx` renders around `<App />`. It is the designated composition point: consumers nest their own providers inside `<State>` as they add slices. Which mechanism holds a piece of state is in the `react-code` skill (`apps/web/.claude/skills/react-code/SKILL.md`, `## State`).

## What the template ships

`<State>` provides one value, `PendingThemeContext` (`apps/web/app/state/pending-theme.ts`): the theme choice being saved. It is the hook point where consumers register their own providers (auth, feature flags, etc.) without touching `root.tsx`.

When TanStack Query is on (`gaia init configure-data-layer --query true`), `<State>` wraps its children in `QueryProvider` (`query-provider.tsx` in `apps/web/app/state/`, written by that command), which obtains the QueryClient once per render tree. That provider is server data, not a state slice; see [[Data Loading]].

> [!key-insight] Theme is loader-derived, not state
> The stored theme is **not** a state slice. It's derived in the loader on every render from the `__theme` cookie, falling back to the OS preference on the client, so no React state holds it; only the choice in flight does. See [[Theme Flow]] and [[Dark Mode Modernization]].

## See also

- [[Theme Flow]]: full SSR→client theme lifecycle
