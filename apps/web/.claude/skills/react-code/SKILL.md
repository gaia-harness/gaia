---
name: react-code
description: GAIA's conventions for React components, hooks, pages, routes, forms, state and data loading. Use before planning, writing or reviewing any code under `app/`, services, utils and middleware included, and when a manual memo or "use no memo" seems needed or a hook reads stale values or loops.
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
- Data a component owns, or that polls: `useQuery`. Data a route shows and a component keeps fresh: the `clientLoader` awaits `getQueryClient().query(options)` and the page reads `useSuspenseQuery(options)`. To turn Query on: `./.gaia/cli/gaia init configure-data-layer --query true`.
- Never hold a `QueryClient` in a module: on the server it would share one user's data with another.
- On sign-in, sign-out or account switch, call `queryClient.clear()` or load a full document.
- Never return a token or secret from the root loader's `ENV`.
- Parse data where it enters (the `schema` option of `api()`, `parseWithZod` in an action), never during render.
- Call `invalidateQueries` only from a `clientAction`, a mutation callback or a server-push handler.

Reasons and examples: `wiki/concepts/Data Loading.md`.

## Routes

A route file holds only its data exports and one component that renders the page. UI, hooks, state and the form's schema go in the page folder.

## References

- `references/hook-patterns.md`, Read when writing any Effect, or when debugging stale closures, double-firing effects, or infinite re-renders.
- `references/conform-forms.md`, Read before writing or editing a form: the Conform + Zod wiring for each ui control.
- `references/query-patterns.md`, Read when Query is installed and you write a query key, `useQuery`, `select`, a dependent or paged query, a mutation's error handling, or an optimistic `useMutation`.
- `references/translation-patterns.md`, Read when a translation needs `keyPrefix`, a cross-namespace override, a dynamic key, the `Trans` component, or plurals.
