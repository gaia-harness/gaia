---
name: react-code
description: GAIA's conventions for React components, hooks, pages, routes, forms, state and data loading. Use before planning, writing or reviewing any code under `app/`, services, utils and middleware included, and when a manual memo or "use no memo" seems needed.
---

# React Code

## State

Keep state in the URL, loader data, a cookie or `useState` when one of them fits. For client state that many components share and that changes often, use Zustand. It is not installed until the first store needs it: add it then, and never hand-write a store.

## Components

- Name handlers `handle{Action}{Element}`: `handleClickSave`, `handleChangeRole`, `handleCopyEmail`.
- One component per file. Move a self-contained section of about 60 lines or more into its own folder.
- One `useTranslation()` per component. Read another namespace with `t('email', {ns: 'common'})`; that returns the raw key under a `keyPrefix`, so leave the `keyPrefix` out then.
- To style part of a sentence, keep it one string and use `Trans` with a tag: `title: 'Your <accent>training plan</accent>'`. Never split it into two keys.
- Before adding a string, search `app/languages/en/` for an existing one.
- React Compiler memoizes. Write `useMemo`, `useCallback` or `memo` only for a value passed to code it does not compile, or for a component it skips whose cost you measured. Give the reason in the `eslint-disable`, and in a comment beside any `'use no memo'`.
- Color comes from the role tokens already in `app/styles/theme.css`. Add a color only when the user asks for that color, and tell them.

## Data Loading

- A server `loader` is the default. Use a `clientLoader` with a `HydrateFallback` only when an empty first paint is acceptable.
- Data a component owns, or that polls: `useQuery`. Data a route shows and a component keeps fresh: the `clientLoader` awaits `getQueryClient().query(options)` and returns `null`, and the page reads `useSuspenseQuery(options)`. To turn Query on: `./.gaia/cli/gaia init configure-data-layer --query true`.
- Never hold a `QueryClient` in a module: on the server it would share one user's data with another.
- On sign-in, sign-out or account switch, call `queryClient.clear()` or load a full document.
- Never return a token or secret from the root loader's `ENV`.
- Parse data where it enters (the `schema` option of `api()`, `parseWithZod` in an action), never during render.
- Call `invalidateQueries` only from a `clientAction`, a mutation callback or a server-push handler.

Reasons and examples: `wiki/concepts/Data Loading.md`.

## Failed Requests

`app/middleware/keep-page.ts` keeps the page and shows a message when a data request gets a 5xx or no answer. These cases are yours:

- A failed post ends with `actionData` or `fetcher.data` as `null`, not an error. Close a dialog, clear a form or show "saved" only on a result that says it worked, never because the state is `idle` again or there are no errors.
- Render `<PrepareFetcher path="/resources/search" />` (`~/components/prepare-fetcher`) for each path a fetcher loads from or posts to, `fetcher.Form` included. A route with a param needs one for each address, each with the route's pattern (`path="/items/1" routePattern="/items/:id"`), or code that never downloads reloads the page once per address. Without it, a failure at the fetcher's first use replaces the page and loses what the user typed. Put it in the page itself, never in a dialog that opens later.
- On a long list, do not prepare one address per row: React Router looks up none of a page's links once their paths pass its manifest URL limit. Page the list, or post to one address with the id in the form data.
- Do not export `clientMiddleware` from a fetcher's route, or from a layout only it uses: `PrepareFetcher` cannot download it ahead, so a failure at first use replaces the page.
- A failed `fetcher.load` leaves the fetcher `idle` with no new data. Load from an effect once per address, never whenever there is no data, or the effect requests again and again while the server fails.
- A loader with no data returns `null`, never nothing: a page whose loader returned nothing is lost when its reload fails.
- Let a `clientLoader` or `clientAction` throw. Catching its error and returning empty data hides the failure.
- Give `<Await>` an `errorElement` with a way to try again: its data can break off after the page has loaded.
- Export `ErrorBoundary` from every new layout route: `export const ErrorBoundary = RouteError;` (`~/components/errors/route-error`).

## References

- `references/conform-forms.md`, Read before writing or editing a form.
- `references/query-patterns.md`, Read when you write `useQuery` or `useMutation`.
