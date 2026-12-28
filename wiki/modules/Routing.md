---
type: module
path: apps/web/app/routes/
status: active
language: typescript
purpose: File-based routing using @react-router/fs-routes on top of React Router
depends_on:
  - '[[fs-routes]]'
  - '[[React Router]]'
created: 2026-04-20
updated: 2026-12-28
tags: [module, routing]
---

# Routing

The app uses [[fs-routes]] (React Router's own file convention) configured in `apps/web/app/routes.ts`. You can switch to standard React Router routing if you prefer.

## Route group convention

Routes are flat, dot-delimited files directly in `apps/web/app/routes/`; there are no `+`-suffixed folders. A leading `_` marks a pathless layout: `_public.tsx` is the layout, `_public.<name>.tsx` its children, `_public._index.tsx` the index route under it. Group prefixes:

- `_public`: home, marketing, public content (no auth)
- `_session`: hook point for auth-guarded app (intentionally a stub)
- `actions`: root-level form actions (no UI), e.g. `actions.set-language.ts`
- `resources`: no-UI resource routes that handle a form submission and write a cookie or return data, e.g. `resources.theme-switch.tsx`

Both `actions.*` and `resources.*` hold no-UI server-side form endpoints. Use `actions.*` for a route whose job is to mutate state and redirect; use `resources.*` for a route that also serves as a data/cookie endpoint a script posts to without navigating.

`apps/web/app/routes/_session/` ships only a `README.md`. The folder holds no `route.*` or `index.*` module, so fs-routes skips it entirely; it isn't a route. To guard the group, add a `_session.tsx` layout route to `apps/web/app/routes/` with a loader that throws `redirect('/login')` when the user isn't authenticated, and add children as `apps/web/app/routes/_session.<name>.tsx`; a parent loader guards neither a child's action nor a child's loader on a single-fetch request, so each write action guards itself and a protected read is guarded in its own loader or in middleware. Choose any auth provider: Supabase, Clerk, Auth0, custom sessions. The README walks through the setup.

## Error pages

Every layout route exports `ErrorBoundary = RouteError` (`apps/web/app/components/errors/route-error/`), which shows a failed page's error inside the layout. An error above every layout, such as a failed root loader or an address no route matches, shows the root's bare error page. `apps/web/test/route-error-boundary.test.ts` walks the route config and names each page with no `ErrorBoundary` between it and the root. A request that fails in the browser is handled first by [[Data Loading#When a request fails]].

`apps/web/app/routes.ts` fails loudly at startup if a leftover `+`-suffixed folder still exists under `apps/web/app/routes/`, naming the offending folder and pointing at the flat dot-delimited rename.

## Thin Routes Convention

> [!key-insight] Routes are thin
> Route files in `apps/web/app/routes/` handle only **loader, action, and rendering the page component**. All UI lives in `apps/web/app/pages/`. This keeps routes easy to scan and pages easy to test in isolation. See [[Thin Routes]].

`/new-route` scaffolds routes in this shape: route file, page folder, tests, story, i18n keys, all in one pass.

### Scaffold naming conventions

The page component is named `<PascalName>Page` and lives in `page.tsx` of a folder derived from the route path (e.g. `pages/dashboard/page.tsx`); the route imports it from `~/pages/<path>/page`. The route component exported from the route file is named `<PascalName>Route`. The two identifiers exist at different layers: `<PascalName>Route` is thin (loader, action and the page render only), `<PascalName>Page` holds the UI.

### Scaffold flags

Run `gaia scaffold route --help` for the flag set.

### Action paths

`apps/web/app/action-paths.ts` exports `ACTION_PATHS`, the single source of truth for every path the app posts to under `actions.*`/`resources.*` (e.g. `themeSwitch: '/resources/theme-switch'`). React Router derives each path from its route file's name, so a hand-copied literal at a call site goes stale silently the moment that file renames: the submission 404s. The components and the test router stub all read `ACTION_PATHS` instead of keeping their own copies, and `apps/web/test/action-paths.test.ts` resolves the app's real route config to assert every declared path still resolves to a served route.

## Server-side i18n in loaders

Use `getInstance()` from the i18next middleware to translate meta tags. See [[i18n]].

## Actions

Route modules export `loader`, `clientLoader`, `action`, `clientAction`, and `HydrateFallback` as the route needs them, plus a one-line default render; hooks live in the page. Which loader to export is the decision in [[Data Loading]]. See [[Thin Routes#Actions]].

## Where to look up the inventory

For the current set of routes and bundled `actions.*` endpoints, list `apps/web/app/routes/`.
