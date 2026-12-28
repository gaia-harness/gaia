---
type: flow
status: active
created: 2026-04-20
updated: 2026-12-28
tags: [flow, i18n, language]
---

# Language Flow

How a user's language preference flows through the request lifecycle.

1. **i18next middleware** (`apps/web/app/middleware/i18next.ts`): runs on every request that matches a route, attaches an i18next instance and resolved language to `context`.
2. **Loader** (`root.tsx`):
   - `getLanguage(context)` reads the resolved language
   - Writes the `lng` cookie only when the request's cookie does not already hold the resolved language, so a load that answers after a language save cannot put the old language back
   - Renders `<html lang={i18n.language}>` so the client can pick up the SSR language
3. **Client init** (`apps/web/app/entry.client.tsx`): i18next inits with `initReactI18next`, `lng: document.documentElement.lang`, and `ns: Object.keys(i18n.resources[DEFAULT_LOCALE])`, so the client reads the language from the `<html lang>` attribute rather than the cookie or navigator. The `App` effect then calls `i18n.changeLanguage(language)` to keep client-side i18next in sync on navigation.
4. **Switcher**: `LanguageSelect` component → `POST /actions/set-language` (`apps/web/app/routes/actions.set-language.ts`) validates the language and `redirectUrl`, sets the `lng` cookie, and returns a `replace()` redirect to that URL so loaders rerun with the new language. With JavaScript, the component sends it through `apps/web/app/hooks/use-save-preference.ts`, which does not follow the redirect and revalidates instead; a failed save keeps the page and shows a message. On a URL with `?lng=`, which wins over the cookie, the component leaves `lng` out of `redirectUrl` and, after a stored save, replaces the URL without it rather than revalidating, keeping the scroll position. When a page is still loading as the save ends and its URL carries `?lng=`, the component loads that page without it instead, unless a non-GET form submission opened it. Otherwise, a user who has left or is leaving the page gets a revalidation. These reloads assume the select is still mounted: after a stored save, one that has unmounted loads the page still loading, or else the current URL, without `?lng=`, keeping the scroll position on the current URL. It revalidates when that URL carries none or a non-GET form submission is pending, which a load would abort.

API requests that need the resolved language pass it per call as `headers: {'Accept-Language': language}`; there is no global API language state. See [[API Service Pattern]].

## Detection order

The middleware sets no custom `order`, so remix-i18next applies its default server-side detection order: a `?lng=<code>` query param wins first (overriding a stored cookie for that request), then the `lng` cookie, then the `Accept-Language` header (parsed by remix-i18next's built-in Accept-Language parser), then the `en` fallback. The full default order also includes a `session` step between cookie and header; it is a silent no-op here because the middleware configures no `sessionStorage`.

## Cookie

The persisted cookie is named `lng` (`createCookie('lng', ...)` in `apps/web/app/sessions.server/language.ts`): `httpOnly`, `maxAge` one year, `sameSite: 'lax'`, and `secure` only when `NODE_ENV` is `production` (Safari rejects a `secure` cookie over plain HTTP in dev).

See [[i18n]], [[Middleware]], [[Sessions]].
