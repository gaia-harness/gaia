---
type: module
path: apps/web/app/sessions.server/
status: active
language: typescript
purpose: Server-only signed cookie for the language preference
created: 2026-04-20
updated: 2026-11-15
tags: [module, sessions, cookies]
---

# Sessions

`apps/web/app/sessions.server/` holds server-only cookie code that needs `SESSION_SECRET` for signing. The folder's `.server` suffix does not exclude it from the client bundle, since React Router matches only `*.server` files and `.server/` directories; `language.ts` imports `~/env.server`, which React Router keeps out of the client bundle, so secrets never reach the browser.

The shipped file, `language.ts`, defines a signed `lng` cookie via React Router's `createCookie` to persist the language preference. The secret comes from `env.SESSION_SECRET` (Zod-validated; in production it must be at least 32 characters, or startup fails). For full session storage (auth, flash messages), swap in `createCookieSessionStorage`.

## Theme cookie is **not** a session

The `__theme` cookie is read/written as a plain cookie via `apps/web/app/utils/theme.server.ts` (using the `cookie` package directly), not session storage. It doesn't need signing; its value is non-sensitive (light/dark/system). See [[Theme Flow]] and [[Dark Mode Modernization]] for the full pipeline.

## Adding auth sessions

`_session` is the designated hook point for consumer auth. Add your own `createCookieSessionStorage` (or use Clerk, Supabase, Auth0 SDKs) in `apps/web/app/sessions.server/` and wire a loader into a `_session.tsx` layout route you add under `apps/web/app/routes/`. See [[Routing]] for the route group overview.

For the current bundled session files, list `apps/web/app/sessions.server/`.

## See also

- [[Theme Flow]]: full SSR→client theme lifecycle
- [[Language Flow]]: language detection + persistence
- [[Routing]]: `_session` hook point
