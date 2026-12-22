---
type: dependency
status: active
package: remix-utils
role: utility-belt
created: 2026-06-25
updated: 2026-12-22
tags: [dependency, claude, decision-map]
---

# remix-utils

A decision map for the bundled `remix-utils` belt: *when* to reach for a utility instead of hand-rolling a primitive that is redundant or subtly wrong. For *how* each one works, see the package's README (`node_modules/remix-utils/README.md`, under `apps/web`), cited below by section title.

## Decision map

Risk-sorted, footguns first. Each row pairs a trap to hand-roll with the resolvable subpath that solves it safely and the README section that documents it.

| DIY trap | Reach for | Why safer | README section |
|---|---|---|---|
| Hand-rolled client-only / hydration guard (`useState` + `useEffect` flag) | `remix-utils/use-hydrated` (component-wrapper sibling: `remix-utils/client-only`) | `useSyncExternalStore`-based, no provider, avoids hydration mismatch; in-repo usage: `apps/web/app/components/document/meta-hydrated/index.tsx` | `### useHydrated` (and `### ClientOnly`) |
| Hand-rolled SSE hook / `EventSource` wiring | `remix-utils/sse/react` (server emitter: `remix-utils/sse/server`) | Manages the connection lifecycle and cleanup; a hand-rolled hook leaks connections | `### Server-Sent Events` |
| Hand-rolled CSRF check or token | First see `## CSRF` below. Origin check: `remix-utils/middleware/csrf`. Token: `remix-utils/middleware/csrf-token` (classic split `remix-utils/csrf/server` + `remix-utils/csrf/react` for non-middleware routes) | Battle-tested origin check, token generation and verification; rolling your own is a security footgun | `#### CSRF Middleware`, `#### CSRF Token Middleware` (classic: `### CSRF`) |
| Hand-rolled bot/spam honeypot field | `remix-utils/middleware/honeypot` (classic split `remix-utils/honeypot/server` + `remix-utils/honeypot/react` for non-middleware routes) | Rejects a filled hidden field, and a valid-from value that is missing, invalid or in the future. It does not reject a fast submission, and it skips a post with both honeypot fields absent unless `strict: true` is set | `#### Honeypot Middleware` (classic: `### Form Honeypot`) |
| Hand-rolled safe-redirect check | `remix-utils/safe-redirect` | Blocks `//` and `/\` protocol-relative escapes; naive checks miss them. In this app's code, see the redirect divergence below: use `resolveLocalRedirect` | `### Safe Redirects` |

**Surface choice (CSRF and honeypot).** The app runs a middleware stack (`middleware` in `apps/web/app/root.tsx`), so each of those rows points at the middleware subpaths as the canonical surface for new code, with the classic split named in parentheses for routes that do not run through middleware. They are a different mechanism, not a fallback: middleware wires the check into the request pipeline; the classic split is the per-route hook plus server helper.

**Install the peers first.** These helpers import optional peers GAIA does not install, so importing one without its peers fails. Add each to `apps/web` at the exact version the installed `remix-utils` pins in its `peerDependencies`:

- CSRF tokens (`middleware/csrf-token`, `csrf/server`): `@sdxc/crypto` and `@sdxc/result`.
- Honeypot (`middleware/honeypot`, `honeypot/server`): `@sdxc/crypto`.

## CSRF

Use the first of these that covers the route:

1. **React Router's own check, nothing to add.** It rejects a mutation whose `Origin` header does not match the request's origin, for document requests and single-fetch data requests; `allowedActionOrigins` in `react-router.config.ts` lists other hosts to accept, without a scheme (`www.example.com`). A request with no `Origin` header passes. A direct post to a resource route (no default export or `ErrorBoundary`) is never checked.
2. **`remix-utils/middleware/csrf`, for direct posts to resource routes.** By default it allows a mutation only when `Sec-Fetch-Site` is `same-origin` or `same-site` (a sibling subdomain), and answers 403 otherwise, a missing header included; its `origin` option accepts listed cross-site origins, scheme included (`https://www.example.com`), matched on `Origin`, then `Referer`. It needs no token and no peer. On the root route it covers every route, so put it on a layout route that leaves out routes meant to take cross-site posts, such as webhooks.
3. **`remix-utils/middleware/csrf-token`, when an origin check is not enough.** It checks form bodies only (`multipart/form-data`, `application/x-www-form-urlencoded`): any other mutation, JSON included, passes without a token, so keep the origin check on routes that accept one.

## Considered but excluded

Second-tier candidates weighed against the risk axis (likelihood-of-hand-rolling times cost-of-getting-it-wrong) and cut:

- `cache-assets` (`remix-utils/cache-assets`): lower-stakes perf convenience.
- `preload-route-assets` (`remix-utils/preload-route-assets`): lower-stakes perf convenience.
- `use-global-navigation-state` (`remix-utils/use-global-navigation-state`): lower-stakes convenience reinvention.

## Deliberate divergences

Where the app intentionally does not reach for remix-utils, with the reason:

- **locale** → The app uses `remix-i18next` (full i18next: namespaces, SSR `Accept-Language`), more robust than remix-utils locales. See [[remix-i18next]].
- **redirect** → The app parses the target with `LocalRedirectSchema` (`apps/web/app/utils/http.ts`), a Zod `.transform()` over `resolveLocalRedirect`: it resolves the target against a fixed origin with `new URL()`, rejects any target that resolves elsewhere, and the action redirects to the resolved path, never the raw input. Resolve-and-reject fits the app's Conform/Zod architecture better than safe-redirect's sanitize-and-fallback.
- **responses** → The app uses native React Router `data()`, the modern idiom over remix-utils `responses`.
- **cookie** → The app uses native `createCookie`; locale is a known string, so a typed-cookie wrapper is low value.

## Where each layer lives

The package's README, under `apps/web`, is the API reference; this page is the decision map. Two surfaces point here: the `react-code` skill's platform-first ladder and the `react-router-docs` path-scoped rule.
