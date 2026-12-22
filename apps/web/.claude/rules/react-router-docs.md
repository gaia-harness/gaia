---
paths:
  - 'app/routes/**/*'
  - 'app/pages/**/*'
  - 'app/root.tsx'
  - 'app/middleware/**/*'
  - 'react-router.config.ts'
---

# React Router Docs

For React Router framework-mode work, read the docs shipped with the **installed** React Router, not the web; they match the pinned version (7.17.0+ ships them as markdown):

```bash
ls apps/web/node_modules/react-router/docs   # explanation/ how-to/ start/ upgrading/ index.md
```

Reach for the online docs (`reactrouter.com/docs`) only when the local copy is absent (older React Router) or a topic is missing.

Before hand-rolling a server-side primitive such as csrf or a honeypot, check `wiki/dependencies/remix-utils.md`. For a redirect target that comes from a request, use `resolveLocalRedirect` from `~/utils/http`.
