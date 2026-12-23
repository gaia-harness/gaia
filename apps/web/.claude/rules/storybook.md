---
paths:
  - 'app/**/*.stories.tsx'
  - '.storybook/**/*'
---

# Storybook Conventions

Contents: Stories are the tests; When to write a story; Accessibility; Vitest and Chromatic; File location; Typing; Title convention; Decorator order; Padding / layout; Story variant naming; Dark-mode and Chromatic; i18n in stories; Test data.

The `new-component` skill scaffolds the canonical story shape. This rule covers what to do when authoring or extending a story beyond that scaffold.

## Stories are the tests

This rule owns how to write a story and its `.test()`s; the reasoning is in `wiki/decisions/Stories as Tests.md`. `@storybook/addon-vitest` runs every story in headless Chromium (run `pnpm install:browsers` once), and addon-a11y axe-checks each render, so a violation fails with no extra test. Import `expect`, `fn`, `waitFor`, `within` (and `fireEvent` when a native event has no `userEvent` equivalent) from `storybook/test`; it re-exports the jest-dom matchers. A `.test()` and a `play` also receive `canvas`, `canvasElement`, `args` and `userEvent` in their context.

```tsx
import {expect, fn} from 'storybook/test';
import preview from '#.storybook/preview';
import {Thing} from '..';

const meta = preview.meta({component: Thing, title: 'Components/Thing'});

export const Default = meta.story({args: {label: 'Save', onClick: fn()}});
export const Disabled = Default.extend({args: {isDisabled: true}});

Default.test('fires onClick once', async ({args, canvas, userEvent}) => {
  await userEvent.click(canvas.getByRole('button', {name: 'Save'}));
  await expect(args.onClick).toHaveBeenCalledOnce();
});
```

- Write every story as a direct `meta.story({...})` or `.extend({...})` export, never through a factory function: the indexer cannot attach `.test()` to one.
- Select by ARIA role, accessible name or visible text, not by class or test id, and `await` every `userEvent` call and every `expect`.
- A story with any `.test()` becomes a group: its own render and play run as `base story`, and each test is a separate run that repeats the play first. Put a step in `play` only when it builds the state every test and the snapshot need. Every story in the file inherits a `play` set on the meta.
- A story's display name comes from its export name (`WithError` is "With Error"); a string `name` overrides it.

### Driving input

- Pointer: `await userEvent.click(...)`, `await userEvent.selectOptions(select, 'ja')`.
- Keyboard: `await userEvent.keyboard('{Enter}')`, `await userEvent.tab()`; focus an element first with `element.focus()` when the path needs it. How a closed native `<select>` moves on an arrow key depends on the platform in Chromium, so drive it as `fireEvent.keyDown(select, {key: 'ArrowDown'})` followed by the `fireEvent.change` it causes.
- Settling: assert an asynchronous result with a `findBy*` query or `await waitFor(async () => { await expect(...)... })`. Assert that something did not happen only after a short delay, long enough for a stray call to arrive.

### Spying on a callback

Declare the spy in `args` (`args: {onChange: fn()}`) and read it in the test through `args`. A story with its own `render` must accept `args` and spread `{...args}` onto the component **last**, after any hardcoded prop. Otherwise the spy never reaches the component, and `not.toHaveBeenCalled()` passes even when the behavior it guards is broken.

```tsx
// GOOD: args is spread last, so the spy reaches the component
render: (args) => <Toggle label="Notifications" onChange={() => {}} {...args} />,

// BAD: the hardcoded callback replaces the spy
render: (args) => <Toggle label="Notifications" {...args} onChange={() => {}} />,
```

## When to write a story

Which stories and `.test()`s a component or page needs, including keyboard and focus code, render-only stories and the page landmark check: `.claude/doctrine/testing-react.md` (`## Components, pages and stories`). Name each `.test()` for the behavior (`'submits on Enter'`, not `'test 1'`). A story with no `.test()` still runs and is axe-checked, but an axe pass says nothing about focus order, keyboard operation or the accessible state of controls a user drives. When a keyboard or focus test is owed, assert the keyboard path (Tab, Enter, Escape, arrows as the widget requires) and the focus outcome (where focus lands, or that it returns to the trigger).

Configure a story through props and args (for example `LanguageSelect`'s `languages` prop, which its stories set to the default locale and one other language), not by mutating shared constants.

## Accessibility

addon-a11y runs on every story with the WCAG 2.0/2.1 A and AA tags and fails on a violation of any impact; only the `region` rule is off, because a story renders a fragment outside the page landmarks. The config is `.storybook/a11y.ts`, which `.storybook/preview.ts` sets as `parameters.a11y`. Before a story's own check, the preview waits up to 10 seconds for it to render, so the check covers content from a slow route loader. An `aria-busy="true"` region in the canvas counts as not yet rendered, so a route's `HydrateFallback` is waited out only when it carries one; a story that shows a busy region on purpose sets `storyScan: {rendersBusy: true}` and skips that wait. The check runs again for each attached `.test()`, without that wait. Both run in the current light theme in the `storybook` project and again in dark in the `storybook-dark` project. Do not opt a story out (`parameters.a11y.test: 'todo'` or `'off'`, `parameters.a11y.disable`, the `a11y.manual` global, the `!test` tag, or any per-story `parameters.a11y.context`, `config` or `options` that differs from the shared config); fix the markup instead. `test/story-a11y-opt-out.test.tsx` fails on any story carrying one of those opt-outs, unless its id and a reason are recorded there.

## Vitest and Chromatic

The `theme` global (`light` or `dark`) puts the `dark` class on `<html>`: the toolbar, a Chromatic mode and the `storybook-dark` Vitest project each set it. Vitest renders each story and runs the play, then each attached `.test()` as its own run (play first, loaders and axe included), once in the current theme (`storybook`) and once in dark (`storybook-dark`, whose setup file `test/setup.story-dark.ts` also fails a story that logs a console or page error, renders no content, still shows an undeclared `aria-busy="true"` region, or lacks the dark class; a story that renders a whole Document sets the parameter `storyScan: {rendersDocument: true}`, one that shows only a toast `{rendersToast: true}`, one that renders nothing by design `{rendersNothing: true}`). Chromatic snapshots each story once per mode (light, then dark), running the play in each.

## File location

A story or test is `tests/<source basename>.<kind>.tsx` beside its source: `<folder>/index.tsx` -> `<folder>/tests/index.stories.tsx`, `<folder>/page.tsx` -> `<folder>/tests/page.stories.tsx`, vendored `components/ui/<name>.tsx` -> `components/ui/tests/<name>.stories.tsx`. ui stories render each variant value and the invalid and disabled states.

## Typing

Stories are typed through the preview: `preview.meta({...})` infers args from `component`. When stories need args beyond the component's props, declare them once with `preview.type<{args: StoryArgs}>().meta({...})`. A story file imports no story types from `@storybook/react-vite`.

## Title convention

Slash-separated PascalCase display segments of the path under `app/`, with no layout group: `Pages/Contact`, `Pages/Index/PromoBanner`, `Components/PriceTag`.

## Decorator order

Apply stubs as `[stubs.reactRouter(), stubs.state()]`: a later decorator wraps the earlier ones, so `state` is outermost. The global Query decorator (present only after Query is on) wraps both, so each story gets a fresh client. Only include stubs the component actually needs (`stubs.state()` only when the component reads from `~/state`). Import from `test/stubs`.

`stubs.reactRouter()` options: `path` (default `/`), `initialEntry` (the URL the stub starts at, defaults to `path`; a param route uses `path: '/items/:id'` with `initialEntry: '/items/1'`), `route` (`{action, clientAction, clientLoader, HydrateFallback, loader}`; the stub maps the client functions onto the stub route and refuses a server and client function of the same kind), `loader`, `id` (the main route's id; `id: 'root'` with a `loader` feeds `useRouteLoaderData('root')`), `action` (an `ActionFunction`), `actions` (`Record<path, ActionFunction>`, a per-path action that overrides the no-op entry for that path; it receives the real `request`, so assert the submitted `FormData` through an `fn()` spy it calls) and `destinations` (`string[]`, each path renders `Navigated to <path>` in a `main` so a `.test()` can assert arrival with `findByText('Navigated to /done')`). Pass a function of the story context (`stubs.reactRouter(({args}) => ({...}))`) to read `fn()` spies from args. `actions` keys must differ from `path`: the main route matches first, so an action keyed to it never fires; observe a form posting to its own route through `action`.

A story file has exactly one `stubs.reactRouter` decorator, at meta level, because a nested Router throws. Vary the router per story through the function form, never a second decorator.

```tsx
decorators: [
  stubs.reactRouter({
    action: async () => ({result: 'success'}),
    destinations: ['/things/1'],
    path: '/things',
  }),
],
```

## Padding / layout

Layout is `fullscreen`. Use `parameters.wrap: 'p-4'` for padding instead of wrapper divs in JSX.

## Story variant naming

| Variant name        | When to use                                    |
| ------------------- | ---------------------------------------------- |
| `Default`           | The primary/happy-path render (always present) |
| `Loading`           | Component in loading/pending state             |
| `Disabled`          | Component in disabled state                    |
| `WithError`         | Component showing a validation or server error |
| `NoItems` / `Empty` | Empty-state variant                            |
| `LongStrings`       | Overflow / wrapping stress test                |

## Dark-mode and Chromatic

Chromatic snapshots every story in a `light` and a `dark` mode (`.storybook/modes.ts`, both at 1280px), no per-story setup needed. Override a mode by its key in story-level parameters:

```tsx
parameters: {
  chromatic: {
    disableSnapshot: true,                // last resort: content that cannot be pinned (see below)
    modes: {
      dark: {disable: true},              // light-only snapshot
      // or a different width for both themes:
      // dark: {viewport: 375}, light: {viewport: 375},
    },
  },
},
```

Never set `chromatic.viewports`: Chromatic rejects it alongside modes.

### Deterministic snapshots

A Chromatic snapshot must render the same pixels on every build. Anything that varies between builds shows as a change that approval cannot clear, because the next build differs again.

Pin these to literals in the story instead of producing them at render:

- **Error stacks**: set `error.stack` to a fixed string. A live stack carries build-specific chunk paths and line numbers.
- **The current date and time**: a fixed date, built the way `coding-guidelines-react.md` prescribes for every test.
- **Random values and generated ids**: a literal, or the seeded faker in `test/mocks/faker.ts` drawn at module scope right after `faker.seed(<n>)` (its one shared seed is order-dependent, so a draw at render time or after unrelated draws shifts), never `Math.random()` or `crypto.randomUUID()`.
- **Environment- or build-injected values** (version, hash, origin): a literal prop or arg.
- **Live network data**: MSW handlers with fixed payloads.

For animations and spinners, prefer a static state the component already exposes. Use `chromatic.disableSnapshot` only when the content cannot be pinned, because it drops the story's visual coverage.

## i18n in stories

i18n is global, no setup needed. Use `useTranslation()` inside the story function to vary content by locale (`i18n.language`).

In a test, find text the component translates with `i18next.t('key')` (`import i18next from 'i18next'`), never by its English words: a project may not have English. This finds an element; wording a requirement states is still asserted as that literal (`.claude/doctrine/testing.md`).

## Test data

`msw-storybook-addon` is wired in `.storybook/preview.ts` (`addonMsw()` in `definePreview`'s addons); a story installs request handlers in `beforeEach` through the `msw` context, never through a story parameter:

```tsx
const meta = preview.meta({
  beforeEach: ({msw}) => {
    msw.use(http.get('/api/things', () => HttpResponse.json(THINGS)));
  },
  component: ThingsGrid,
  title: 'Components/ThingsGrid',
});
```

`@msw/data` collections from `test/mocks/database` stay usable for seed data. Reads on a `Collection` are sync, so a story can call them inline:

```tsx
import database from 'test/mocks/database';

export const Default = meta.story({
  render: () => <ThingsGrid things={database.things.findMany(undefined)} />,
});
```
