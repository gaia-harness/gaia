---
type: dependency
status: active
package: '@playwright/test'
role: e2e-testing
created: 2026-04-20
updated: 2026-12-23
tags: [dependency, testing, e2e]
---

# Playwright

Live-stack testing on two surfaces: real-server tests drive the server through the request fixture and open no page, browser tests drive a real page. Which test goes on which layer is owned by `.claude/doctrine/testing-react.md` (`## Layers`). Tests live in `apps/web/.playwright/e2e/`. Config in `apps/web/playwright.config.ts`.

## Architecture

Playwright tests run against this tree's `pnpm dev` server, on the port `bash .gaia/scripts/ports.sh` prints (5173 in the main checkout). Playwright refuses to reuse a server on that port that is not this tree's own, and an unprovisioned linked worktree refuses to run (see [[Worktrees]]). With `MSW_ENABLED=true` the dev server mocks both browser and SSR requests, so tests exercise the full React Router loader/action stack with MSW intercepting API calls (see [[MSW]]); no separate mock server required.

Per-worker MSW stores and the Given builders that seed them are in `apps/web/.playwright/fixtures.ts`.

## Relationship to the story tests

Component and page behavior is tested by story `.test()` behaviors under Vitest ([[Stories as Tests]]). Playwright keeps the real-server checks and browser tests against the running app, plus the Storybook specs, which run against the built Storybook. Axe over every story, light and dark, is the `storybook` and `storybook-dark` Vitest projects.

## Hydration helper

> [!key-insight] React Router SSR + Playwright timing
> Pages are rendered server-side first; Playwright sees them before JS hydrates. The `hydration()` helper in `apps/web/.playwright/utils.ts` waits for `<meta name="hydrated" content="true">` before any interaction proceeds.

```ts
import {hydration} from '../utils';

await page.goto('/');
await hydration(page); // must come before any interaction
```

`hydration()` self-heals the cold dev-server race: the first browser hit of a route after a cold start triggers Vite's dep-optimize mid-flight, which can fail the dynamic import of `entry.client.tsx` so the page never hydrates. The helper probes briefly for the hydrated meta; on a cold miss it reloads once onto the now-optimized bundle and waits with a generous window. On a warm server it returns within the probe and skips the reload.

A `globalSetup` (`apps/web/playwright.config.ts` → `apps/web/.playwright/global-setup.ts`) fires a serial `/` navigation after the dev server boots, front-loading the initial dep-optimize before the parallel specs race for it. Together these two mechanisms eliminate the need for local retries: `retries: 0` locally, `retries: 2` in CI as general flake insurance.

## Asserting on errors, watch both channels

React reports its failures through two separate channels, and a spec that
watches only one silently guards nothing. An attribute mismatch is a direct
`console.error`, but a throw-path failure (`Hydration failed because the
server rendered…`) goes through `window.reportError`, which Chromium delivers
to Playwright's `pageerror` event and never to the console.

Collect both and assert on the union:

```ts
const errors: string[] = [];

page.on('console', (message) => {
  if (message.type() === 'error') {
    errors.push(message.text());
  }
});
page.on('pageerror', (error) => {
  errors.push(error.message);
});

// Absorb the cold dev-server race, then assert on a second, clean load.
await page.goto('/');
await hydration(page);

errors.length = 0;

await page.reload();
const selfHealed = await hydration(page);

expect(selfHealed).toBe(false);
expect(errors).toEqual([]);
```

Once both channels are watched, filtering by message text is unnecessary and
costs coverage: any error during a page load is a failure. The split applies
to every uncaught runtime error, not only hydration. In an app carrying
third-party scripts (analytics, a CSP reporter, anything an ad blocker
interferes with), scope the **collector** to same-origin or a named allowlist
rather than weakening the **assertion**; deleting the assertion gives back the
whole coverage this pattern buys. Scoping is asymmetric across the two
channels, so plan for both: a console message carries a structured
`message.location().url` and filters directly, while `pageerror` hands the
listener a bare `Error` whose only origin handle is the string in
`error.stack`. That stack stays readable even for a cross-origin script
loaded without CORS, because Playwright feeds `pageerror` from the
inspector's exception channel rather than the page's `error` event, so it
never sees the `Script error.` sanitization that blinds an in-page
`window.onerror`. Fail on an error whose stack will not parse rather than
dropping it; an unattributable error during a page load is exactly what the
broad assertion is for.

**Reset the collector before the load you assert on, then prove that load did
not self-heal.** `hydration()` self-heals a cold dev server by calling
`page.reload()`, listeners registered on the `Page` survive that reload, and
the requests that lost the race push errors that say nothing about the app.
Asserting on the first load makes a successful self-heal fail the test.
Resetting alone only moves the exposure, because the asserted load can
self-heal too, so `hydration()` returns whether it did: assert it did not, and
a recovered load fails on that fact instead of on the noise it produced.
`apps/web/.playwright/e2e/hydration.spec.ts` is the worked example.

One gap remains: the flag describes the asserted load's own hydration probe,
not which load each collected error came from. The previous document stays live with both
listeners attached until the reload commits, so anything it emits between the
reset and that moment lands in the collector while the flag is legitimately
`false`. The failure is directional: it can only produce a false failure
attributed to the wrong load, never a false pass with respect to the reset,
because a real error on the asserted load always lands after it. The other end
of the window holds too, at least for the hydration errors this spec targets:
React emits them before `useHydrated()` flips the meta tag `hydration()` waits
on, so the assertion runs after they have landed. Closing the gap needs
per-load provenance (tag each error with a generation counter bumped on
`framenavigated` for the main frame only, since it fires for subframes as
well), which is not worth doing until it actually flakes.

## Selectors

Prefer ARIA roles and accessible names; fall back to `page.locator()` with text/attribute filters. Never use CSS class selectors or XPath.

## Parallelism and CI

`fullyParallel: true`; CI uses `workers: '100%'` (one per runner core), `retries: 2`. Locally, `retries: 0`: the global-setup warm-up and the `hydration()` probe-then-reload self-heal the cold dep-optimize race, so a real flake fails instead of being masked. Multi-browser (webkit, Firefox, mobile) is opt-in via `TEST_ALL_BROWSERS`.

## Traces

`trace: 'retain-on-failure'`: traces saved to `apps/web/.playwright/output/` on test failure. Use the Playwright trace viewer (`pnpm exec playwright show-trace`) to inspect.

## Scripts

```
pnpm pw                # headless run
pnpm pw-ui             # interactive UI mode
pnpm install:browsers  # provision every browser + OS deps (run once locally; Vitest's browser projects need Chromium from it)
```

One of `pnpm pw`, `pnpm pw-ui` and `pnpm build-storybook` runs per checkout at a time (`apps/web/.playwright/storybook-run.ts`), because a Storybook build deletes `apps/web/storybook-static` under a run that serves it. A second one is refused, naming the PID of the run in progress. A killed run's lock ends with its process. Each of them also refuses while this tree's Storybook server is listening, which a `playwright test` started without these scripts has, and which a run can leave behind when it is killed outright, its terminal is closed, or its process group gets a SIGTERM. A run killed during its Storybook build can leave that build going, and the next run is then let in, not refused: stop the leftover `storybook build` process first, or both write `storybook-static`. Killing only the `pnpm` process can leave the run itself going. A `pnpm storybook` of your own does not trigger a refusal; a run then stops on the shared Storybook port.

`pnpm pw` builds Storybook first, except when its arguments select only specs that do not use the build (`apps/web/.playwright/storybook-selection.ts`). It asks Playwright for the selected spec files and follows their imports, and it builds when a selected project's options, such as `baseURL`, name the Storybook port. Anything unclear builds: no arguments, `pnpm pw-ui`, a flag Playwright rejects, an import it cannot find, an `import()` or `require()` of a computed path, a project whose `baseURL` is unset or a function, a global setup or teardown that the config does not give as one quoted path. A run that skips the build deletes `storybook-static`, so a Storybook test it missed fails instead of passing on old code. Run `pnpm build-storybook` again before you use that folder.

## Companion packages

- `@vitest/browser-playwright`: Vitest's browser provider reuses the Playwright browsers `pnpm install:browsers` provisions, so the `browser` and `storybook` Vitest projects run in the same Chromium ([[Stories as Tests]])
- Playwright lint rules come from `eslint-plugin-playwright`, supplied transitively by the shared `@gaia-harness/lint` config (spread as `...lint.playwright` in `apps/web/eslint.config.mjs`) rather than declared directly here.
- `pnpm install:browsers` runs `playwright install --with-deps` to provision browsers; local developers run it on demand. CI splits it: Chromium's OS dependencies install through the bounded, cached apt helper in `.github/actions/gaia-apt-cache/`, so a slow Ubuntu mirror retries instead of stalling the job, then `playwright install chromium` fetches the browser. `/gaia-init` and `/setup-gaia` install Chromium alone (`playwright install chromium`, no OS dependencies, so no `sudo`), enough for the Vitest browser projects
