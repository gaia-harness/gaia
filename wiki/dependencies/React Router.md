---
type: dependency
status: active
package: react-router
role: framework
created: 2026-04-20
updated: 2026-10-05
tags: [dependency, framework]
---

# React Router

The full-stack web framework GAIA is built on. Provides SSR, file-based routing, loaders, actions, middleware. Web routing primitives live in `react-router` directly; there is no separate `react-router-dom` package. Middleware, route-module splitting, and the Vite Environment API are built-in defaults with no future-flag opt-ins required.

## Companion packages (kept in version lockstep)

- `@react-router/node`
- `@react-router/express`
- `@react-router/dev`
- `@react-router/fs-routes`

The `/update-deps` command upgrades all of these together when react-router is selected.

`apps/web/server.ts` is the production server that `pnpm start` and the Docker image run, on Express through `@react-router/express`.

## Used by

- [[Routing]] (route discovery through [[fs-routes]])
- [[Middleware]]
- [[Sessions]] (`createCookie`)

## Related

- [[fs-routes]], [[remix-i18next]], [[remix-toast]]
- React Compiler runs in this pipeline; see [[React Compiler]].
