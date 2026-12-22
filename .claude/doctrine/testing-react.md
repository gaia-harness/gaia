# React Testing Reference (Storybook stories + Vitest projects + MSW)

Contents: Layers; Components, pages and stories; Served HTML; Production start; Tools and locations; Component Tests via Stories; Hook Tests via `renderHook`; Service Tests via MSW; Route Tests; When to Mock; Testing Forms with Conform; Bad Tests; Worth Keeping: the Discriminator, Composition, and Platform Rules; Red Flags.

This file owns which layer a test of the web package, `apps/web/`, goes on, and how to write it there. Read `.claude/doctrine/testing.md` first: it owns what to test, the layer rule, the unit-test conditions, and how guards and security rows are proven. Paths other than `.claude/` and `wiki/` ones are relative to `apps/web/`.

## Layers

**Layer.** The web package has these layers:

- **Unit test**: a function or a hook, in the Vitest `node` or `browser` project.
- **Story**: a component or page given props, with each behavior a `.test()` attached to a story (`## Components, pages and stories`).
- **Route test**: a request taken in process by a route module's `loader` or `action`, with no server and no browser. It shows a status, a redirect, returned data, a validation error, an authorization outcome or a side effect.
- **Real-server check**: the live stack driven by Playwright's request fixture, opening no page. It shows what only the framework serves: middleware, the served status of a refusal, cookies and the session across requests, and served HTML (`## Served HTML`).
- **Browser test**: a real page, for a capability on the closed list below.

**Default.** The route layer is the default home for behavior.

**Assignment.** Rendered output of one component or page is a story; a request outcome is a route test; what only the framework serves is a real-server check; a closed-list capability is a browser test.

**Browser-only capabilities.** Write a browser test only for one of these, never for a check a cheaper layer proves:

- client JavaScript: behavior that runs in the page, such as an update without a reload or an optimistic change;
- layout or visual position: where an element sits relative to another, or whether it fits the viewport;
- focus or keyboard: where focus lands and how keys move it;
- rendered-DOM accessibility scan;
- browser-only navigation: history, back and forward, or a client-side transition no request shows.

Fold sibling browser tests that walk one flow into one journey.

**Path to layer.**

- `.playwright/**/*.spec.ts`: browser when the file opens a page anywhere, otherwise real-server.
- `app/route-tests/**/*.test.ts` and `test/**/*.server.test.ts`: route.
- `app/**/*.stories.tsx`: story.
- any other `app/**/*.test.ts(x)` and `test/**/*.test.ts(x)`: unit.

A harness self-check that opens no page is a Vitest `node` test, never a Playwright spec.

## Components, pages and stories

**Story.** Every component and page has a story, one story per visual state. A pure-utility component with no visual output (a context provider, a markup-less higher-order component) gets a Vitest test instead.

- Test a component's or page's behavior as a `.test()` on its story. A fresh render in a separate test file is for hooks only.
- A play function drives the UI into the state the snapshot shows and asserts nothing.
- A render-only story is complete only for a component with no interactive behavior.
- Every page story, an error page an error boundary renders included, carries the landmark check, one `.test()` asserting one level-1 heading and one `main` landmark; a row asserting a stated heading is that check only when it asserts the `main` landmark too. It is standing: its row cites the requirement that delivers the page, and no reviewer flags it as trivial.
- A vendored `ui` component gets render-only stories, plus a `.test()` only for behavior the app adds on top of it.

**Own key and focus code.** Code in the app's tree that handles keys or moves focus (a key handler, roving tabindex, focus moved on open, close or error), vendored code included. Its tests assert the keyboard path and the focus outcome.

- Library-supplied key and focus behavior gets no test.
- Native controls in DOM order get no keyboard or focus test, and a `required` attribute the browser renders from a literal prop gets no test. The wiring from a schema to `required` is the app's and is testable.

## Served HTML

**Served HTML.** Rendered HTML is a real-server check only when the HTML itself is the requirement. Example: a requirement that the served document carries a `<title>` and meta description, which crawlers read from the HTML before any script runs.

- A heading whose text is data the loader returns is a route test asserting the loader returns that text, beside the page story that renders it; a story given that text as a prop never shows the loader supplies it.
- A real-server row for a served error status (a 404 for an unknown path or a missing record) asserts only the status and any `Location`, like a served check (`.claude/doctrine/testing.md`, `## Guards and security rows`); the heading and other page content served with it stay on its story or route test. Which route answers a path is shown by its route test and, for a guarded route, its served check (a signed-out request its guard redirects), never by a served heading.
- A refusal or error a direct `loader` or `action` call returns is a route test, even when a page or error boundary renders it.
- A native form post that must work without JavaScript is a real-server check, with the body built from the served form, never a page with JavaScript disabled.

## Production start

**Production start.** A test or check that starts the production server never reads the developer's `.env`: it sets `DOTENV_CONFIG_PATH=/dev/null` and passes every variable the start needs explicitly. When the start's parent already loaded `.env` (Playwright's config does), the start inherits those dev values and `DOTENV_CONFIG_PATH` cannot undo that, so it gets an environment built from scratch: `env -i` with `PATH`, `HOME` and the start's variables, or a spawn `env` object that lists them without spreading `process.env`. The server entry loads `.env` through dotenv, which fills every variable the shell leaves unset, so `env -u NAME` hands `NAME` to `.env` rather than removing it, and a `.env` holding the dev values `.env.example` ships (a `SESSION_SECRET` production refuses) fails the start locally while CI, which has no `.env`, passes.

## Tools and locations

The layers share one mocking foundation (`msw` + `@msw/data`). For real-server and browser tests, follow the shipped specs in `.playwright/e2e/` and the comments on the helpers beside them (`.playwright/*.ts`).

| Layer             | Tool                                  | Vitest project | File location                           | What to assert                                      |
| ----------------- | ------------------------------------- | -------------- | --------------------------------------- | --------------------------------------------------- |
| Component / page  | Storybook story with `.test()` behaviors | `storybook`    | `app/components/<name>/tests/*.stories.tsx` | rendered DOM, user interactions, props behavior, accessibility |
| Hook              | `renderHook` from `vitest-browser-react` | `browser`   | `app/hooks/tests/`                      | hook return values, state transitions, callbacks    |
| Pure / service    | MSW handlers + Zod                    | `node`         | `app/services/<name>/tests/`, `app/utils/tests/` | parsed response shape, request payload, error cases |
| Route             | `loader` / `action` called with a `Request` | `node`      | `app/route-tests/<feature>/tests/*.test.ts` | status, redirect, returned data, validation errors, authorization outcome, side effect |
| Real server       | Playwright request fixture + dev-server MSW | Playwright  | `.playwright/e2e/<flow>.spec.ts` | what the live server serves, with no page: middleware, refusal status, forged requests, rendered HTML, native form posts, with the body from `serializeForm` |
| Browser           | Playwright page + dev-server MSW         | Playwright     | `.playwright/e2e/<flow>.spec.ts` | a capability from the closed list (`## Layers`) |

One Vitest config (`vitest.config.ts`) holds the projects. `node` runs `*.test.ts` outside any `hooks/` folder; `browser` runs `*.test.tsx` and `hooks/**/*.test.ts` in headless Chromium; `storybook` runs every `*.stories.tsx` through `@storybook/addon-vitest`; `storybook-dark` runs the same stories in the dark theme with any-impact axe plus console, content and dark-class checks. There is no DOM emulation: component and hook code runs in a real browser, so install Chromium once with `pnpm install:browsers`. Run a subset with `pnpm test --run --project storybook <story-file>`.

## Component Tests via Stories

Before writing or editing a story or its `.test()`s, read `apps/web/.claude/rules/storybook.md`: it owns how, callback spies, the router stub and keyboard input included, and it does not load on its own for a new file.

## Hook Tests via `renderHook`

Hook tests run in the `browser` project in real Chromium. `renderHook` comes from `vitest-browser-react` and is async: `await` it, and `await` the `rerender` and `act` it returns.

```tsx
// app/hooks/tests/use-toggle.test.ts
import {describe, expect, test} from 'vitest';
import {renderHook} from 'vitest-browser-react';
import {useToggle} from '../use-toggle';

describe('useToggle', () => {
  test('starts with initial value', async () => {
    const {result} = await renderHook(() => useToggle(true));
    expect(result.current[0]).toBe(true);
  });
  test('toggles value', async () => {
    const {act, result} = await renderHook(() => useToggle(false));
    await act(() => result.current[1]());
    expect(result.current[0]).toBe(true);
  });
});
```

Assert on `result.current`, the observable hook surface.

## Service Tests via MSW

MSW handlers run inside the `node` Vitest project against the MSW node server, so a service test exercises the real `api()` wrapper, real schema validation, and real URL resolution. No `vi.mock('fetch')`.

```tsx
// app/services/<layer>/things/tests/requests.test.ts
import {afterEach, describe, expect, test} from 'vitest';
import database, {resetTestData} from 'test/mocks/database';
import {attempt} from '~/services/api/helpers';
import {getThings} from '../requests';

describe('getThings', () => {
  afterEach(() => resetTestData());

  test('returns Zod-parsed Things collection', async () => {
    const things = await getThings();
    expect(things).toHaveLength(3);
    expect(things[0]).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
    });
  });

  test('reports a malformed response as a 500', async () => {
    await database.things.create({id: 'x', name: null as unknown as string});
    const result = await attempt(() => getThings());
    expect(result).toEqual([
      {status: 500, statusText: expect.any(String)},
      undefined,
    ]);
  });
});
```

## Route Tests

A route test calls a route module's `loader` or `action` with a `Request` in the `node` project. HTTP boundaries are mocked through MSW; the app's own store is real, and each Vitest worker holds its own store. A case table lives in `test.each`. Which behavior gets a route test is in `## Layers`; what a route test cannot prove about a guard is in `.claude/doctrine/testing.md` (`## Guards and security rows`).

Pass full route args (`context`, `params`, `pattern`, `request`, `url`) and run any context-providing middleware by hand, since stock loaders read what middleware populated; that hand-run provider does not prove a middleware guard. `test/root-toast.server.test.ts` is the shape:

```ts
import {RouterContextProvider} from 'react-router';
import {expect, test} from 'vitest';
import {i18nextMiddleware} from '~/middleware/i18next';
import {loader} from '~/root';

test('returns the loader data for an anonymous request', async () => {
  const url = new URL('http://localhost/');
  const request = new Request(url);
  const context = new RouterContextProvider();
  const args = {context, params: {}, pattern: '/', request, url};

  let result: Awaited<ReturnType<typeof loader>> | undefined;

  await i18nextMiddleware(args, async () => {
    result = await loader(args);

    return new Response();
  });

  expect(result?.data.toast).toBeUndefined();
});
```

## When to Mock

Mock at **system boundaries** only:

| Boundary                | Mock via                               | Example                                       |
| ----------------------- | -------------------------------------- | --------------------------------------------- |
| HTTP / external APIs    | MSW handlers in `test/mocks/`          | REST calls made by `app/services/`            |
| Database read/write     | `@msw/data` collections via `database` | `await database.things.create(...)` in a test |
| Time                    | `vi.useFakeTimers()`                   | Debounced handlers, TTL expiry                |
| Randomness              | `vi.spyOn` at boundary                 | IDs, crypto                                   |
| Navigation (story scope) | `stubs.reactRouter({destinations})`   | Buttons that push to `/done`                  |

**Run for real:**

- Your own services, hooks, components and utilities: a component using `useThings()` reads the real hook from real MSW.
- `react-router` and `react-i18next`, through `stubs.reactRouter()` / `stubs.state()` from `test/stubs` (i18n for stories is wired in `.storybook/i18next.ts`).
- Zod schemas: a parse failure is a real bug the test should surface.

**Mutating data in a test**: write to `database` directly; reset in `afterEach` via `resetTestData()` from `test/mocks/database`. The read-then-verify shape tests the interface end-to-end and survives schema renames as long as the public service contract holds.

The MSW server runs in the `node` Vitest project and Playwright browser and real-server tests run against the dev server, where MSW mocks both browser and SSR requests (`wiki/dependencies/MSW.md`). For handlers in a story: `apps/web/.claude/rules/storybook.md` (`## Test data`).

## Testing Forms with Conform

For components using `@conform-to/react`, create a story that wraps the component with `useForm`, then drive it with a `.test()`:

```tsx
export const Default = meta.story({
  render: () => {
    const [form, fields] = useForm({
      constraint: getZodConstraint(schema),
      onValidate: ({formData}) => parseWithZod(formData, {schema}),
    });

    return (
      <Form {...getFormProps(form)}>
        <MyFormComponent fields={fields} />
      </Form>
    );
  },
});
```

A requirement that validation messages come from the server is proven by a browser test with JavaScript on: submit invalid input, wait for the POST's response, then assert the server's message. A native form post with `serializeForm` skips the client validation that can cancel the submit, so it cannot prove this.

## Bad Tests

```tsx
// BAD: asserts on translation internals, not user output
export const GreetsTheUser = meta.story({
  render: () => <Greeting name="Ada" />, // with react-i18next mocked to a tSpy
});

GreetsTheUser.test('greets the user', async () => {
  await expect(tSpy).toHaveBeenCalledWith('greeting.hello', {name: 'Ada'});
});
```

Why bad: renaming the key (`greeting.hello` → `pages.home.greeting`) breaks the test even though the user still sees "Hello, Ada". Assert `getByText('Hello, Ada')`.

```tsx
// BAD: mocks react-router, tests the mock
vi.mock('react-router', () => ({useNavigate: () => mockNavigate}));
export const Default = meta.story({});

Default.test('navigates to done on submit', async ({canvas, userEvent}) => {
  await userEvent.click(canvas.getByRole('button'));
  await expect(mockNavigate).toHaveBeenCalledWith('/done');
});
```

Why bad: tests the mock, not the component. Use `stubs.reactRouter({destinations: ['/done']})` and assert on the resulting page (`findByText('Navigated to /done')`).

```tsx
// BAD: reads MSW internals
test('saveThing called POST', async () => {
  const handler = server
    .listHandlers()
    .find((h) => h.info.path.endsWith('/things'));
  expect(handler).toBeDefined();
});
```

Why bad: handler existence proves nothing. Assert on the effect, database state after the call, or the returned value.

## Worth Keeping: the Discriminator, Composition, and Platform Rules

A test that passes can still be worthless. The honesty rules ("Bad Tests" above) ask whether a test _can_ fail for a real reason; these rules ask whether the test is worth having at all. Tests that re-prove a dependency, re-prove a child component, or pin the byte output of a platform formatter add maintenance cost and break on unrelated upgrades while catching none of your bugs.

### The discriminator

Before keeping any test, ask:

> If this test failed, would the bug be in MY code or in the dependency? If the dependency, delete the test.

`date-fns`, `Intl`, Zod, `react-router`, `react-i18next` all have their own suites. A test whose only failure mode is "the library changed" tests the library, not you.

### The composition rule

A `.test()` on a story for component `C` asserts the **emergent behavior of its children together**: the seam where data and events flow through `C`. It never re-proves what the children's own stories already cover.

```tsx
// app/components/checkout/tests/index.stories.tsx
// GOOD - the seam: PriceTag + QuantityStepper feeding the running total in Checkout
Default.test('total updates when quantity changes', async ({canvas, userEvent}) => {
  await userEvent.click(canvas.getByRole('button', {name: 'Increase quantity'}));
  await expect(canvas.getByRole('status', {name: 'Order total'})).toHaveTextContent('$99.98');
});

// BAD - re-proves PriceTag's own stories; nothing here is about Checkout
Default.test('price renders with two decimals', async ({canvas}) => {
  await expect(canvas.getByText('$49.99')).toBeVisible(); // PriceTag's job, covered in PriceTag's stories
});
```

The composition rule compares a story's tests only with its own children's stories.

This is a judgment call, not a lint rule: applied bluntly it strips real integration regressions. An agent applies it **PROPOSE-only and NEVER auto-deletes a child-redundant test.** Any proposed delete must cite both the specific redundant sibling assertion AND the seam assertion that subsumes it, and the cited sibling assertion is machine-verified to contain a matching assertion before the proposal reaches a human. A security, escaping or data-integrity seam test is retired or folded only as `.claude/doctrine/testing.md` (`## Guards and security rows`) allows.

### The platform rule

When a helper delegates to a platform formatter (`Intl`, `date-fns`), test the logic you own, not the formatter's output bytes.

```tsx
// WORTHLESS - tests Intl, not you
// formatPrice = (n) => new Intl.NumberFormat('en-US',
//   {style: 'currency', currency: 'USD'}).format(n);
test('formats as USD', () => expect(formatPrice(49.99)).toBe('$49.99'));

// WORTHY - tests YOUR logic; Intl is just the boundary it delegates to
// formatPrice = (cents, currency) => {
//   if (cents == null) return '';
//   return new Intl.NumberFormat(LOCALE_BY_CURRENCY[currency],
//     {style: 'currency', currency}).format(cents / 100);
// };
test.each([
  {case: 'null amount', cents: null, currency: 'USD', match: /^$/},
  {case: 'cents to major units', cents: 4999, currency: 'USD', match: /^\$49\.99$/},
  // Tolerant matcher: Intl spacing varies by ICU version.
  {case: 'locale for the currency', cents: 4999, currency: 'EUR', match: /49,99.*€|€.*49,99/},
])('formatPrice applies its own logic: $case', ({cents, currency, match}) => {
  expect(formatPrice(cents, currency)).toMatch(match);
});
```

The null-amount guard and the cents-to-major conversion and the currency-to-locale selection are yours. The decimal separator, currency glyph, and spacing belong to `Intl`. Assert the first set; tolerate the second.

## Red Flags

- `vi.fn()` spy on a function the component uses internally
- `toHaveBeenCalled` as the only assertion (you're testing call-through, not behavior)
- Importing from `../internals` or `.server.ts` files the public consumer wouldn't touch
- Test names like "`useX` returns an object with `a`, `b`, `c`", that's testing shape, not behavior
- A fixture file larger than the code it tests
