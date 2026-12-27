---
type: flow
status: active
created: 2026-04-20
updated: 2026-12-28
tags: [flow, theme, dark-mode]
---

# Theme Flow (Dark Mode)

Dark mode is wired through cookie + OS `matchMedia`. The cookie is the source of truth; SSR renders `<html class="dark">` directly. A synchronous pre-paint inline script handles the first-ever visit so the page renders once with the correct theme.

## Pipeline

1. **Cookie**: `apps/web/app/utils/theme.server.ts` reads/writes the `__theme` cookie (httpOnly) via the plain `cookie` package. Values: `'light'`, `'dark'`, or absent (= follow OS). An explicit theme sets the cookie with a one-year `maxAge` (`31_536_000`); selecting `'system'` clears it (`maxAge: -1`, same `httpOnly`/`sameSite: 'lax'`/`secure` attributes), so following the OS is represented by the cookie's absence.
2. **Pre-paint script**: `apps/web/app/components/document/index.tsx` renders a synchronous inline `<script>` in `<head>` when no explicit cookie preference exists. The script calls `window.matchMedia('(prefers-color-scheme: dark)')` and adds the `dark` class to `<html>` before first paint; no reload, no flash.
3. **Loader**: `apps/web/app/root.tsx` returns `requestInfo: {origin, path, userPreferences: {theme}}`.
4. **Document**: `apps/web/app/components/document/index.tsx` calls `useOptionalTheme()` and renders `<html className={theme === 'dark' && 'dark'}>` with `suppressHydrationWarning`. The pre-paint script owns the `dark` class during hydration; React takes over post-hydration without a flash.
5. **System theme hook**: `apps/web/app/hooks/use-theme.ts` exports `useSystemTheme()` via `useSyncExternalStore`. Returns `undefined` on the server/first-hydration render (matching SSR) then resolves to the live `matchMedia` value on the client. Tracks OS changes reactively.
6. **Switcher**: `apps/web/app/components/theme-switch/index.tsx` is the switcher component. `apps/web/app/hooks/use-theme.ts` exports `useOptionalTheme`, `useSystemTheme`, and `useOptimisticThemeMode`. `apps/web/app/routes/resources.theme-switch.tsx` exports `ThemeFormSchema` and the `action` that writes the cookie.
7. **Storybook**: the `theme` global, set from the toolbar, drives a decorator that toggles the same `dark` class on `<html>`. See [[Storybook Stories]].

## Theme priority (`useOptionalTheme` resolver)

```text
optimistic in-flight save ('light' | 'dark' | 'system')
  → user cookie preference
    → OS matchMedia via useSyncExternalStore
```

`useOptimisticThemeMode()` returns the choice `ThemeSwitch` holds in `PendingThemeContext` (`apps/web/app/state/pending-theme.ts`) while it is being saved. `'system'` falls through to the OS `matchMedia` value.

## Hydration safety

- The cookie is `httpOnly`; JavaScript cannot read it. The inline script runs only when there is no explicit preference.
- During hydration `useSyncExternalStore` returns `undefined` (server snapshot), so the hydration render matches SSR HTML.
- `suppressHydrationWarning` on `<html>` prevents React from patching the class set by the inline script.
- Immediately after hydration `useSyncExternalStore` re-renders with the real `matchMedia` value; no flash.

## No-JS path

The switcher is a plain `<form>`, so without JavaScript it is a normal HTML POST. With JavaScript, `apps/web/app/hooks/use-save-preference.ts` sends it with `fetch` and revalidates, so a failed save keeps the page and shows a message. The shipped `ThemeSwitch` posts only the `theme` field, so the action returns a `data()` response with the `set-cookie` header and no navigation.

See [[State]], [[Sessions]], [[Storybook Stories]], [[Styles]], [[Dark Mode Modernization]].
