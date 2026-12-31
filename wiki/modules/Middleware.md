---
type: module
path: apps/web/app/middleware/
status: active
language: typescript
purpose: React Router middleware
created: 2026-04-20
updated: 2026-12-31
tags: [module, middleware]
---

# Middleware

`apps/web/app/middleware/` is for [React Router middleware](https://reactrouter.com/how-to/middleware).

## Hook point, not a feature surface

Middleware is the right home for per-request setup that loaders shouldn't have to repeat; i18n is the canonical example. Add new middleware here when a concern needs to run on every request before any loader executes. A request that matches no route runs no middleware.

`root.tsx` registers three on the server, in this order:

1. `sameOriginMiddleware` refuses a direct post from another origin to a route with no component: `apps/web/.claude/rules/routes.md` (`## Posts to a route with no component`).
2. `trailingSlashMiddleware` redirects a GET or HEAD for `/about/` to `/about` with a 301, keeping the query string, resource routes included. A path `resolveLocalRedirect` refuses, such as `//example.com/`, gets no redirect.
3. `i18nextMiddleware` (`i18next.ts`) attaches the i18next instance and language to `context`. Loaders read them with `getLanguage(context)` and `getInstance(context)`; see [[i18n]].

The app does not redirect `www.`: configure the canonical host at the host or CDN.

It registers one client middleware, `keepPageMiddleware`: [[Data Loading#When a request fails]].

For the current file inventory and signatures, read `apps/web/app/middleware/`.

## `request.url` is not the page's URL

A client-side navigation or fetcher asks for its data at a rewritten URL: `/about.data` for `/about`, `/about/_.data` for `/about/`. Middleware sees that raw URL as `request.url`, and the page's own URL as the `url` argument. The trailing-slash redirect reads `request.url` on purpose, so it never answers a data request: a fetcher that receives a redirect navigates the whole page.
