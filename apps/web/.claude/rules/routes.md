---
paths:
  - 'app/routes/**/*'
  - 'app/pages/**/*'
  - 'app/route-tests/**/*'
---

# Route & Page Conventions

When writing or editing a form, read `apps/web/.claude/skills/react-code/references/conform-forms.md` first.

When editing routes or pages, fetch `wiki/decisions/Thin Routes.md`. For group prefixes, `wiki/modules/Routing.md`.

Before choosing a route's data-loading variant, writing a loader or action, or parsing or caching data, read `apps/web/.claude/skills/react-code/SKILL.md` (`## Data Loading`).

## Posts to a route with no component

`sameOriginMiddleware` (`app/middleware/same-origin.server.ts`), on the root route, covers every route that exports neither a default component nor an `ErrorBoundary`: a direct post, `PUT`, `PATCH` or `DELETE` from anywhere but the app's own origin gets a 403, another subdomain and a sender that names no origin included. Add no origin check of your own.

A route that takes posts from elsewhere on purpose, such as a webhook, opts out in its own file:

```ts
import type {CrossOriginHandle} from '~/middleware/same-origin.server';

export const handle = {
  allowCrossOriginPosts: true,
} satisfies CrossOriginHandle;
```

Its action then verifies the sender itself, such as by a signature or a token, before it does anything else. Never opt out a route that acts on the visitor's cookies.

A Playwright `request.post` to a covered route sends `headers: {Origin: baseURL ?? ''}`.

## Route tests

Which tests a route needs, and how guards and security rows are proven: `.claude/doctrine/testing.md` (`## What to test`, `## Guards and security rows`). Which layer each goes on, and how to write a route test: `.claude/doctrine/testing-react.md`.
