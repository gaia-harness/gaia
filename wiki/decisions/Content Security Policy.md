---
type: decision
status: active
priority: 2
date: 2026-05-21
created: 2026-05-21
updated: 2026-12-10
tags: [decision, security, csp]
---

# Decision: Content Security Policy

GAIA serves a per-request nonce-based Content Security Policy. `handleRequest`
(`apps/web/app/entry.server.tsx`) generates a 16-byte hex nonce per request and threads
it through `NonceProvider` and `ServerRouter`; `getContentSecurityPolicy`
(`apps/web/app/utils/http.server.ts`) builds the policy string with that nonce.

## Enforced

The policy ships under the enforcing `Content-Security-Policy` header. Every
server-rendered and streamed script carries the per-request nonce, React
Router's single-fetch stream scripts and post-shell chunks included, so
enforcement does not block hydration. App-authored inline scripts read the
nonce through `useNonce()`: the `window.process` ENV bootstrap in
`apps/web/app/root.tsx`, and the dark-mode probe plus `ScrollRestoration` / `Scripts` /
`Links` in `apps/web/app/components/document`. The browser blanks a nonce attribute
after parsing, and React 19.3+ hydrates `nonce` against the element's `.nonce`
property, which keeps the real value. The client's empty-string default
therefore always differs from the server's real nonce, so every nonced element
handles that diff:

- React Router's `ScrollRestoration` and `Scripts` suppress it internally.
- App-authored nonced inline scripts (the theme probe, the ENV bootstrap) set
  `suppressHydrationWarning`.
- `Links` cannot suppress it, and `style-src` carries no nonce, so it renders
  `nonce=""` on both sides. Omitting the prop does not work: `Links` falls back
  to the server router's real nonce while the client renders none.

## Trade-offs

- **`style-src 'unsafe-inline'`.** React inline `style=` attributes and
  framework-injected inline styles cannot carry a nonce, so `style-src` keeps
  `'unsafe-inline'`. This forfeits CSP protection for styles. Dropping it means
  removing every inline style source, the path to take if style-level CSP
  protection becomes a requirement.
- **No reporting endpoint.** GAIA's shipped policy carries no `report-uri` / `report-to`
  directive. A violation-reporting pipeline is adopter-owned infrastructure,
  out of scope for the template.

## Code review

The pre-merge audit (`gaia audit run`, [[Audit Driver]]) reviews the branch diff, so a PR that touches
`apps/web/app/utils/http.server.ts` or `apps/web/app/entry.server.tsx` re-surfaces the
`'unsafe-inline'` and missing-`report-uri` observations; they sit in the diff
scope. Both are accepted trade-offs, recorded here and in code comments at the
directives themselves, not regressions.

See [[Dark Mode Modernization]].
