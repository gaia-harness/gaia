---
type: concept
status: active
created: 2026-10-06
updated: 2026-12-29
tags: [concept, services, routing, data-loading]
---

# Data Loading

How a route gets its data, and how the data layer behind it is wired. The rule text lives in `apps/web/.claude/skills/react-code/SKILL.md`; this page gives the reasons and short excerpts. The scaffold templates under `.gaia/cli/templates/` (`route/`, `service/`, `data-layer/`) are the authoritative code, so a full listing is never repeated here.

Related: [[API Service Pattern]], [[Services]], [[Thin Routes]], [[Routing]], [[Ky]], [[State]], [[Stories as Tests]], [[MSW Handlers]]

## clientLoader

A route that exports `clientLoader` and no `loader` renders only `HydrateFallback` on the server. The content then waits on the HTML, the JavaScript, hydration, and finally the fetch. That wait is the first-load cost, paid once per full page load; later in-app navigations call the `clientLoader` directly with no document round trip. The title and meta tags come from `HydrateFallback` and the page, since there is no server loader to resolve them.

Use it for authenticated or personalized data that gains nothing from server rendering.

```tsx
export const clientLoader = async ({
  request,
}: Route.ClientLoaderArgs): Promise<LoaderData> => ({
  items: await getAllItems(request.signal),
});

export const HydrateFallback = () => <ItemsHydrateFallback />;
```

The scaffold writes the fallback as a skeleton component in the page folder (`app/pages/<name>/hydrate-fallback/`), carrying the page's title and description, with bars that mirror the scaffolded data markup. The page story's `MatchesFallback` test compares the two.

Scaffold: `--data client`. A route that also takes `--action` keeps a server `action`.

## clientLoader + TanStack Query

Opt-in. The `clientLoader` awaits `getQueryClient().query(...)` and returns `null`; the page reads the same key with `useSuspenseQuery`, so navigation fetches once. A `clientAction` mutates, awaits `invalidateQueries` on the service's `all` key, and then redirects, so the list the user lands on is already fresh.

```tsx
export const clientLoader = async () => {
  await getQueryClient().query(itemsQuery());

  return null;
};
```

`invalidateQueries` with the default `refetchType` refetches only mounted queries. A query for an off-screen route is marked stale and fetched once by its `clientLoader` on the next navigation to it.

Scaffold: `gaia scaffold route items --group _public --data query --service items --shape list --action`. The route scaffold refuses `--data query` when Query is not installed, and when the bound service has no `queries.ts`; each refusal names the command that fixes it.

The imperative methods `ensureQueryData`, `fetchQuery`, and `prefetchQuery` (and the infinite variants) are banned in `app/**` by the lint rule `no-imperative-query-fetch/no-imperative-query-fetch`, which ships in `@gaia-harness/lint`'s `reactRouter` block. The lint rule exists so a route has one fetch idiom; `queryClient.query` is the supported call and the message says so.

## When a request fails

The root's loader runs in the same request as a page's, so a request that gets no answer, or a 5xx from a proxy, fails the root too, and React Router would show the root's bare error page. When only the page's loader throws, it would show the nearest `ErrorBoundary`. `keepPageMiddleware` (`apps/web/app/middleware/keep-page.ts`, a client middleware on the root) answers for both:

- **A load on the page already open** (search, paging, a reload) gets the data on screen back, and a message offers `Try again`.
- **A fetcher's load** gets no result, so the fetcher keeps what it had.
- **A post** gets `null`, and a message asks the user to check before sending it again: the server may have acted on it. A form that posts to another address goes back to its page.
- **A new page** keeps the root's data, so its error shows in the layout ([[Routing#Error pages]]).

For a fetcher's first load or post, this holds only on a page that renders `PrepareFetcher` for its path (below). On a route with a param, React Router looks up each address separately, so each needs its own, with the route's pattern as `routePattern` so that they share one failed-download marker.

A load's 4xx or redirect passes through. `useKeepPage` (`apps/web/app/hooks/use-keep-page.ts`), called in the root, tells the middleware what is on screen. The middleware reads `unstable_initiator`, a name React Router can change in any release: the typecheck then fails. Use no `UNSAFE_` export of React Router: adopters' Claude copies the template's patterns, and such an export is a last resort. React Router's docs call these results read-only in client middleware, so `apps/web/.playwright/e2e/keep-page.spec.ts` is what fails when an update stops honoring the changed ones. What a component still handles itself: the `react-code` skill, `## Failed Requests`.

At a fetcher's first use, React Router looks up its route and starts to download its code before any client middleware runs. The middleware sees neither failure: a failed lookup shows the `ErrorBoundary`, and failed code reloads the document. `PrepareFetcher` (`apps/web/app/components/prepare-fetcher/index.tsx`) does both while the page is open. Do not replace it with a bare `<Link>` and `<PrefetchPageLinks>`: on a page reached by a link inside the app that pair downloads nothing when the route is not known yet, and wherever it does download the code it also runs the route's and the root's loaders ahead of use.

<!-- gaia:maintainer-only:start -->
`apps/web/.playwright/e2e/fetcher-first-use.spec.ts` checks it against a production build of `apps/web/.playwright/fetcher-app/`, because the template has no fetcher of its own. Its reload cases fail when an update changes the tags `PrefetchPageLinks` renders.
<!-- gaia:maintainer-only:end -->

Known limits, accepted to keep the code small:

- The "could not load" message closes after any later load that succeeds, so with several fetchers it can close early or late.
- A loader that returns nothing loses the page when its reload fails: return `null`.
- An app whose root opts out of reloads with `shouldRevalidate` is not covered.
- `PrepareFetcher` does not help a fetcher used before its route was looked up and its code downloaded, or in a browser that asks to save data: React Router then looks nothing up ahead.
- When the code cannot be downloaded while `PrepareFetcher` prepares it, React Router reloads the document. A marker in `sessionStorage`, set when the download fails, then keeps `PrepareFetcher` from downloading the code for that `routePattern`, or else that `path`, again in that tab, so the document does not reload without end. In Firefox and Safari, a refresh during the download counts as a failure too. Where `sessionStorage` cannot be written, it looks up the route but does not download the code.
- That marker is set through the tags `PrefetchPageLinks` renders, and React Router does not promise their shape.
- React Router splits a route's `clientMiddleware` export into its own file, which `PrefetchPageLinks` does not download, and no public API gives its address. A fetcher whose route, or a layout not yet on screen, exports it can still lose the page at first use.
- React Router looks up all of a page's undiscovered links in one manifest request. When that URL is longer than 7,680 characters, it looks up none of them and reports no error, so a page with one `PrepareFetcher` per row of a long list may prepare nothing. Page the list, or post to one address with the id in the form data.

With no connection, a page whose code the browser never downloaded shows the browser's own offline page, because React Router reloads the document when a route's code cannot load.

## The service side

- `requests.ts` calls `api(URL, {schema: envelope(<schema>), signal, ...})` and returns the unwrapped `data`. `envelope` (in the domain layer's `api.ts`) wraps a schema as `{data: schema}`. Ky validates the body through `.json(schema)`. `signal` is the last parameter of every read, so a query's cancellation reaches the network request.
- `queries.ts` holds a key factory (`all`, `list`, `detail`) and `queryOptions` for the list and by-id reads. It exists only when Query is installed.
- `gaia scaffold service <name> --queries-only [--layer <folder>]` writes just `queries.ts` into an existing service folder, for a service created before Query was on. It refuses when Query is not installed, the folder is missing, or `requests.ts` has no list getter and by-id getter.

The templates are `.gaia/cli/templates/service/requests.ts.tmpl` and `queries.ts.tmpl`.

## QueryClient scope

`gaia init configure-data-layer --query true` writes `query-client.ts` into `apps/web/app/` and `query-provider.tsx` into `apps/web/app/state/`, from the templates in `.gaia/cli/templates/data-layer/`; neither file exists until Query is turned on. On the server, `getQueryClient()` from `query-client.ts` returns a fresh client on every call; in the browser it returns a lazily built singleton with `staleTime: 30_000`, long enough that a `clientLoader`'s fetch is still fresh when the page reads it. No module exports a client instance. Stories and browser tests, and nothing else, replace the browser singleton with `setBrowserQueryClient`, passing a client built by `createQueryClient`.

`query-provider.tsx` obtains its client once per render tree (`useState(getQueryClient)`) and is composed inside `<State>` ([[State]]). The provider never shares a cache between server requests, because the module-level singleton exists only when `window` does. A module-scope client on the server would serve one user's cached data into another user's HTML.

## Mutations

Route actions are the default for mutations: the form posts, the action runs the mutation request function, and the navigation revalidates. `useMutation` is for in-place widget mutations that need optimistic UI, where a navigation would be wrong.

## Gaps and costs

- `<Link prefetch>` never runs a `clientLoader`. A prefetch warms the route's JavaScript and a server `loader`'s data, not a `clientLoader`, so a `clientLoader` route always fetches on navigation.
- Every `clientAction` also revalidates the root server loader (`apps/web/app/root.tsx`), so a client-action submit still costs one server round trip.
- Opting into Query puts `@tanstack/react-query` in the root chunk, because the provider mounts in the root. The data-layer subcommand is the opt-in; Query-off projects ship no Query code.

## Security

The `clientLoader` and Query variants suit unauthenticated or cookie-authenticated APIs. The rest: the `react-code` skill, `## Data Loading`.

## Adopter recipe: server-side prefetch with dehydrate

GAIA does not ship this; it is a recipe for an adopter who wants server-rendered Query data. Build a request-scoped `QueryClient` (for example through React Router context), prefetch into it in the server `loader`, return `dehydrate(client)`, and wrap the component in `HydrationBoundary`. Do not use the shipped `getQueryClient()` accessor for it: the accessor's server branch makes a new client per call, so the client the loader fills is not the one the render reads.

## OpenAPI generators

For a large or fast-moving API, a generator such as Hey API or Orval can produce a typed client and Zod schemas from the OpenAPI document. Wrap the generated client in the service's request functions in place of `api`; the route and query wiring on this page is unchanged.

## Turning it on later, and reversing it

`/gaia-init` asks whether to use TanStack Query (see [[GAIA Init Workflow]]). After init has finished, `./.gaia/cli/gaia init configure-data-layer --query true` adds Query: it writes the dependency into `apps/web/package.json`, the runtime files, and one anchored edit in each of the provider, Storybook preview, and the two Vite configs, then prints the `next` commands (`pnpm install`, and `scaffold service <name> --queries-only` for each eligible existing service). It never runs pnpm.

The subcommand is additive and removes nothing. To remove Query, delete the three files it wrote, the `QueryProvider` wrapper, the Storybook decorator entry, the `optimizeDeps` entries, and the dependency by hand.

Ownership: `app/query-client.ts`, `app/state/query-provider.tsx`, and the Storybook Query decorator are adopter-owned from the moment they are written, so a later fix to them reaches adopters as CHANGELOG guidance, not as an `/update-gaia` merge.
