---
name: remove-i18n
description: Runbook that strips the entire i18next stack from a GAIA-derived project, packages, source wiring, tooling config, skill and rule text, manifest entries, and wiki pages.
---

# Remove i18n

All paths in this file are repo-relative. The executing agent runs from the project root.

**First, expect this guide to be out of date**: no change to the app keeps it current. Before each step, read the files it names as they are now. Where they differ from what the step says, do what the step is for, and also cover any use of i18n it does not name.

Execute every section in order, top to bottom. No skipping, no reordering. After Section I passes, Section J deletes this file and `add-locale.md`, which no longer apply once i18n is gone.

This runbook takes no variables.

If any verification command in Section I fails, **stop** and report the failure verbatim. Do **not** self-delete.

---

## Section A, Unwrap `useTranslation` / `t()` calls in source

Discover every call site:

```bash
grep -rln "useTranslation\|i18next" apps/web/app apps/web/test
```

For every match in `apps/web/app/` (excluding `apps/web/app/i18n.ts`, `apps/web/app/middleware/i18next.ts`, `apps/web/app/types/i18n/`, `apps/web/app/languages/`, `apps/web/app/sessions.server/language.ts`, `apps/web/app/routes/actions.set-language.ts`, `apps/web/app/components/language-select/`, which Section C deletes, and the files Section B edits, listed at the end of this section):

1. Open the file.
2. Delete the import line: `import {useTranslation} from 'react-i18next';`. In a story, also delete `import i18next from 'i18next';`.
3. Delete the destructure: `const {t} = useTranslation();` (or `useTranslation('namespace')`).
4. Replace every `t('key')` and `t('key', {…})` call with the literal English string from `apps/web/app/languages/en/`. A value that is an i18next nesting reference such as `$t(common:meta.siteName)` is resolved to the string it names (here `meta.siteName` in `common.ts`) before inlining, never copied verbatim. A `keyPrefix` passed to `useTranslation` or an `ns` option passed to `t` is part of the lookup: `t('validation.required', {ns: 'errors'})` reads `validation.required` in `errors.ts`. An `i18next.t('key')` call in a story's test becomes the English string too.
5. If the file used `<Trans>` from `react-i18next`, replace the JSX with the literal English markup.
6. A call with a dynamic key, such as `t(LABEL_KEYS[mode])` in `apps/web/app/components/theme-switch/index.tsx`, has no single string. Replace each key in the map with its English string, rename the map for what it now holds (`LABELS`), and read it directly: `LABELS[mode]`.

In `apps/web/app/hooks/tests/use-keep-page.test.tsx`, which finds each text by its key, replace each key in the constants at the top with its string from `errors.ts`, and delete the comment above them.

In `apps/web/app/components/form/tests/composed-form.tsx`, also cut the comment above `FIXTURE_TEXT` to "Strings used only by this fixture.": the `common` namespace it names is gone.

The discovery grep above owns the set of files to unwrap. Stories are the component tests, so a `tests/*.stories.tsx` file beside a matched component is a match too, and no `.test.tsx` sits beside it.

Resolve translation keys via the `apps/web/app/languages/en/` files. Example: `t('meta.siteName')` → look up `meta.siteName` in `apps/web/app/languages/en/common.ts` and inline the resolved string.

`useTranslation`/`t()` is not the only i18n coupling on the index page: `apps/web/app/pages/index/page.tsx` also imports and renders `LanguageSelect`, which Section C deletes. In every file that references it, remove the `import LanguageSelect from '~/components/language-select';` line and the `<LanguageSelect />` element. Discover all such files:

```bash
grep -rln "components/language-select" apps/web/app apps/web/test
```

After unwrapping all source files, re-run the discovery grep. This section is done when every file it still prints is either one Section C deletes (listed above), a test that only tests the i18n setup, which Section B7 deletes, or one Section B edits:

- `apps/web/app/root.tsx`
- `apps/web/app/entry.client.tsx`
- `apps/web/app/entry.server.tsx`
- `apps/web/app/components/errors/root-error-boundary/index.tsx`
- `apps/web/app/components/form/conform-field-error/index.tsx`
- `apps/web/app/pages/index/tests/page.stories.tsx`
- `apps/web/app/routes/_public._index.tsx`
- `apps/web/test/root-toast.server.test.ts`

Unwrap any other file it prints.

---

## Section B, Root + entry files

These files have structural i18n wiring that the regex-style unwrap in Section A does not cover. Apply the diffs below, adapted to the code as it is now.

### B1. `apps/web/app/root.tsx`

Remove these imports:

```ts
import {useTranslation} from 'react-i18next';
import {getLanguage, i18nextMiddleware} from '~/middleware/i18next';
import {languageCookie} from '~/sessions.server/language';
```

Drop `i18nextMiddleware` from the middleware export, which becomes:

```ts
export const middleware = [trailingSlashMiddleware];
```

Inside the loader, delete:

```ts
const language = getLanguage(context);
```

```ts
// Only on a change: a load sent before a language save, answering after it,
// would otherwise put the old language back.
const storedLanguage: unknown = await languageCookie.parse(
  request.headers.get('Cookie')
);

if (storedLanguage !== language) {
  headers.append('Set-Cookie', await languageCookie.serialize(language));
}
```

Keep `headers.set('Vary', 'Cookie');`: the page still depends on the visitor's theme and toast cookies.

Drop `context` from the loader's parameters, where nothing uses it now, and `language` from its returned data object.

In the `App` component, delete:

```ts
const {i18n} = useTranslation();
```

```ts
useEffect(() => {
  void i18n.changeLanguage(language);
}, [i18n, language]);
```

Replace `language` in the destructure with the remaining loader fields (drop `language`).

Replace the `<Document>` props:

```tsx
dir={i18n.dir(i18n.language)}
lang={i18n.language}
```

with:

```tsx
dir="ltr"
lang="en"
```

Only the language select reads the submission tracker. In this file, delete the `import {useTrackSubmission} from '~/hooks/use-save-preference';` line and the `useTrackSubmission();` call. In `apps/web/app/hooks/use-save-preference.ts`, delete `isSubmissionPending`, `pendingPage`, `useTrackSubmission`, `hasPendingSubmission` and `getPendingPage`, with their comments, and drop the `useEffect`, `Location` and `useNavigation` imports they used.

### B2. `apps/web/app/entry.client.tsx`

Replace the entire file body with:

```tsx
import {startTransition, StrictMode} from 'react';
import type {RootOptions} from 'react-dom/client';
import type {ClientOnErrorFunction} from 'react-router';
import {hydrateRoot} from 'react-dom/client';
import {isRouteErrorResponse} from 'react-router';
import {HydratedRouter} from 'react-router/dom';

const prepareApp = async () => {
  if (import.meta.env.DEV && window.process.env.MSW_ENABLED === true) {
    const [{network}, {default: handlers}] = await Promise.all([
      import('virtual:msw'),
      // A seed-enabled dev server answers from its own store, so the page
      // shares the records a Given builder seeded instead of holding a second
      // store of its own.
      import.meta.env.GAIA_MSW_SEED ?
        import('../test/msw-seed/forward-handler')
      : import('../test/mocks'),
    ]);

    network.configure({
      handlers,
      onUnhandledFrame: 'bypass',
    });
    await network.enable();
  }
};

// React Router and React both report a rejected `<Await>` with no
// `errorElement`, in either order, so each skips what the other already printed.
const printedErrors = new Map<unknown, 'react' | 'router'>();

const printOnce = (
  reporter: 'react' | 'router',
  error: unknown,
  ...details: unknown[]
): void => {
  if ((printedErrors.get(error) ?? reporter) !== reporter) {
    printedErrors.delete(error);

    return;
  }

  printedErrors.set(error, reporter);
  // eslint-disable-next-line no-console -- the browser console is the only place this error shows
  console.error(error, ...details);
};

// The production error page hides a browser error. `logCaughtError` logs the ones
// thrown while rendering (those carry `errorInfo`), so the rest are logged here.
const logBrowserError: ClientOnErrorFunction = (error, {errorInfo}) => {
  if (!errorInfo && !isRouteErrorResponse(error)) printOnce('router', error);
};

// Replaces React's own logging of an error a boundary caught.
const logCaughtError: RootOptions['onCaughtError'] = (
  error,
  {componentStack}
) => printOnce('react', error, componentStack);

const hydrate = async () => {
  await prepareApp().then(() => {
    // The react-perf capture harness sets this global (via addInitScript, before
    // hydration) to opt out of StrictMode for honest, non-doubled render
    // timings; everything else keeps StrictMode on.
    // eslint-disable-next-line no-underscore-dangle -- global injected by the react-perf capture harness
    const isStrictModeDisabled = window.__PERF_NO_STRICT;
    startTransition(() => {
      hydrateRoot(
        document,
        isStrictModeDisabled ?
          <HydratedRouter onError={logBrowserError} />
        : <StrictMode>
            <HydratedRouter onError={logBrowserError} />
          </StrictMode>,
        {onCaughtError: logCaughtError}
      );
    });
  });
};

await hydrate();
```

### B3. `apps/web/app/entry.server.tsx`

Remove these imports:

```ts
import {I18nextProvider} from 'react-i18next';
import {createInstance} from 'i18next';
import i18nConfig from '~/i18n';
import {getInstance} from '~/middleware/i18next';
```

Delete the `i18n` IIFE:

```ts
const i18n = (() => {
  try {
    return getInstance(routerContext);
  } catch {
    // Middleware didn't run (e.g. unmatched routes like Chrome DevTools probes)
    const fallback = createInstance();

    void fallback.init({...i18nConfig, lng: i18nConfig.fallbackLng});

    return fallback;
  }
})();
```

Replace the JSX:

```tsx
<I18nextProvider i18n={i18n}>
  <ServerRouter context={entryContext} nonce={nonce} url={request.url} />
</I18nextProvider>
```

with:

```tsx
<ServerRouter context={entryContext} nonce={nonce} url={request.url} />
```

The `routerContext` parameter is now unused, drop it from the `handleRequest` signature, and drop `RouterContextProvider` from the `import type {EntryContext, RouterContextProvider} from 'react-router'` line.

### B4. `apps/web/app/components/errors/root-error-boundary/index.tsx`

Delete these lines:

```ts
/* eslint-disable i18next/no-literal-string, no-literal-ui-attribute/no-literal-ui-attribute -- renders when i18n may have failed, so its strings stay English */
import {DEFAULT_LOCALE} from '~/i18n';
import errors from '~/languages/en/errors';
```

Replace each `lang={DEFAULT_LOCALE}` with `lang="en"`, replace the `{errors.unexpectedError}` reference with the literal `An unexpected error occurred`, and delete the comment block above `const RootErrorBoundary`, which describes the i18n fallback.

### B5. `apps/web/eslint.config.mjs`

Delete the `...lint.i18n,` line. With no i18next the bundle's `i18n` block reports every JSX string. A project that adds i18n back restores the line.

### B6. `apps/web/app/components/form/conform-field-error/index.tsx`

Its `t(message)` takes a dynamic key, and it imports the language file Section C deletes. Delete both i18n imports (`useTranslation`, `~/languages/en/errors`) and the `useTranslation` call, then copy the `validation` block from `apps/web/app/languages/en/errors.ts` into a local `VALIDATION_MESSAGES` constant typed `Record<string, string>`, and render each error as `{message: VALIDATION_MESSAGES[message] ?? message}`. Delete `ValidationKey` and `isValidationKey`. Then reword that component's docblock, `apps/web/.claude/skills/react-code/references/conform-forms.md` and `wiki/modules/Form Components.md`, where a schema message is a key in `errors.validation` that `ConformFieldError` translates: it becomes a key in `VALIDATION_MESSAGES`, and nothing is translated. Rename the test in `apps/web/app/components/form/conform-field-error/tests/index.stories.tsx` to match: `'replaces a validation key and shows any other message as written'`.

### B7. Files that import a module Section C deletes

Find what is left, in the app and in its tests:

```bash
grep -rnE "~/(languages|i18n|middleware/i18next|sessions\.server/language)\b" apps/web/app apps/web/test
```

Edit every match until the grep prints only files Section C deletes:

- `apps/web/app/routes/_public._index.tsx`: delete the loader, which only translates the title and description, the `useLoaderData` call, and the `useLoaderData`, `getInstance` and `Route` imports, then write both strings into the `<title>` and `<meta>` elements.
- `apps/web/app/pages/index/tests/page.stories.tsx`: delete the `import i18next from 'i18next';` line, the `~/languages` import and the language-select check with its comments (`languageSelect`, `languageCount` and the `if`/`else`), and replace each `i18next.t(...)` call with the string it names.
- `apps/web/test/root-toast.server.test.ts`: delete the `i18nextMiddleware` import and call `loader(args)` directly, so `runRootLoader` ends with `return loader(args);`.
- `apps/web/test/root-language-cookie.server.test.ts`: delete it.
- Any other test: delete it when it tests only the i18n setup, otherwise replace what it imports with the literal it names.

---

## Section C, Delete files

First note the values of `meta.siteName`, `theme.enableDarkMode`, `theme.enableLightMode` and `theme.useSystemTheme` in `apps/web/app/languages/en/common.ts`: D3 needs them, and this section deletes the file.

```bash
rm -rf \
  apps/web/app/i18n.ts \
  apps/web/app/middleware/i18next.ts \
  apps/web/app/types/i18n \
  apps/web/app/languages \
  apps/web/app/sessions.server/language.ts \
  apps/web/app/routes/actions.set-language.ts \
  apps/web/app/components/language-select \
  apps/web/.storybook/i18next.ts \
  apps/web/.playwright/e2e/language-switch-a11y.spec.ts \
  apps/web/.claude/rules/i18n.md \
  wiki/modules/i18n.md \
  "wiki/flows/Language Flow.md" \
  wiki/dependencies/i18next.md \
  wiki/dependencies/remix-i18next.md \
  "wiki/decisions/TypeScript Language Files.md"
rmdir apps/web/app/sessions.server 2>/dev/null || true
```

The `rmdir` leaves the folder in place when the project keeps its own session files there.

---

## Section D, Storybook preview, test infra

### D1. `apps/web/.storybook/preview.ts`

Remove:

```ts
import i18n from './i18next';
import {DEFAULT_LOCALE} from '~/i18n';
```

Remove the `locale` and `locales` entries from `initialGlobals`, keeping `theme: 'light'` with its comment:

```ts
locale: DEFAULT_LOCALE,
locales: {
  en: {left: '🇺🇸', right: 'en', title: 'English'},
},
```

Remove the locale-sync loader (the async function that reads `globals.locale` and calls `i18n.changeLanguage`) and its comment from `loaders`; if that leaves `loaders` empty, remove the `loaders` property too. Remove the `i18n` key from `parameters`:

```ts
i18n,
```

Remove the i18next entry from the `addons` array of the `definePreview({...})` call, together with the `eslint-disable-next-line` comment above it:

```ts
definePreviewAddon<AddonTypes>(storybookReactI18next),
```

Then remove the first import below. Remove the other two, with the `// Storybook internal import` comment above them, unless another `addons` entry still uses `definePreviewAddon` or `AddonTypes`:

```ts
import storybookReactI18next from 'storybook-react-i18next/preview';
import type {AddonTypes} from 'storybook/internal/csf';
import {definePreviewAddon} from 'storybook/internal/csf';
```

Leave `addonMsw()` and the other addons in place.

### D2. `getLanguage` callers

`apps/web/test/utils.ts` carries no i18n code, so it needs no edit. Grep for `getLanguage` across the repo and unwrap any callers (typically loaders/actions in `apps/web/app/routes/`):

```bash
grep -rln "getLanguage" apps/web/app apps/web/test
```

For each caller, drop the import and replace any usage with the literal `'en'`.

### D3. `apps/web/.playwright/e2e/route-status.spec.ts`, `apps/web/.playwright/e2e/home-a11y.spec.ts` and `apps/web/app/action-paths.ts`

Delete both set-language tests (`'set-language action redirects and sets the language cookie'` and `'set-language action refuses a redirect target on another host'`, the two that POST to `ACTION_PATHS.setLanguage`) from `apps/web/.playwright/e2e/route-status.spec.ts`, leaving the page-status test. Delete the `ACTION_PATHS` import, which only those two used.

The page-status test reads the expected `/` heading through `DEFAULT_LOCALE` and `resources`, and Section C deletes both modules. Delete those two imports and replace `resources[DEFAULT_LOCALE].common.meta.siteName` in the `PAGES` entry with the value of `meta.siteName` noted in Section C.

In `apps/web/.playwright/e2e/home-a11y.spec.ts`, delete the `DEFAULT_LOCALE` and `resources` imports, the `const {theme} = ...` line, and the `test.use` line with its comment, and replace each `theme.*` reference with its value noted in Section C.

Remove the `setLanguage` key from `ACTION_PATHS` in `apps/web/app/action-paths.ts`:

```ts
setLanguage: '/actions/set-language',
```

`apps/web/test/action-paths.test.ts` iterates `Object.entries(ACTION_PATHS)`, so it needs no edit.

### D4. `apps/web/playwright.config.ts`

Remove the import of the deleted `languages` module:

```ts
import {LANGUAGES} from './app/languages';
```

Remove the `languageCount` constant with its comment:

```ts
// Annotated as number so lint does not read the literal length of an `as const`
// LANGUAGES tuple and flag the testIgnore condition as always true or false.
const languageCount: number = LANGUAGES.length;
```

Remove the `testIgnore` property with its comment:

```ts
// The language switcher renders only with two or more languages, so its spec
// is excluded until a second language is added to LANGUAGES.
testIgnore:
  languageCount < 2 ? ['**/language-switch-a11y.spec.ts'] : undefined,
```

The spec the property gated is deleted in Section C.

### D5. Tooling config that still names the i18n stack

Each file below still references a package Section E removes or a path Section C deletes.

`apps/web/.storybook/main.ts`: remove the addon from `addons`:

```ts
'storybook-react-i18next',
```

`apps/web/vite.config.ts`: remove these entries from `optimizeDeps.include`:

```ts
'i18next',
'react-i18next',
'remix-i18next',
```

`apps/web/vitest.config.ts`:

- Remove `'i18next',` from `optimizeDeps.include`.
- In `test.coverage.exclude`, change `'app/{languages,routes,sessions.server,state,types}/**/*'` to `'app/{routes,sessions.server,state,types}/**/*'`, and change `'app/{entry.client,entry.server,env.server,i18n,root}.*'` to `'app/{entry.client,entry.server,env.server,root}.*'`.

`apps/web/knip.config.ts`: remove the `'app/languages/index.ts',` entry from `entry`.

`apps/web/gaia.package.json`: remove `"app/i18n.ts",` from `wiki.flowPaths`.

---

## Section E, package.json

Open `apps/web/package.json` and:

Remove these keys from `dependencies`:

- `i18next`
- `react-i18next`
- `remix-i18next`

Remove these keys from `devDependencies`:

- `storybook-react-i18next`

Remove any keys from the `overrides:` map in `pnpm-workspace.yaml` whose name starts with `remix-i18next>` (none may exist if the map is empty, leave it that way).

Then run:

```bash
pnpm install
```

---

## Section F, `.claude/` skills and rules

### F1. `apps/web/.claude/skills/react-code/SKILL.md`

Under `## Components`, delete the lines that start "One `useTranslation()` per component", "To style part of a sentence" and "Before adding a string".

### F2. `apps/web/.claude/skills/new-route/SKILL.md`

In workflow step 1, delete the sentence "Pass `--i18n` whenever the project has i18n (`app/i18n.ts` exists): without it the page carries literal text, which lint (`i18next/no-literal-string`) rejects."

In the front-matter `description`, replace ", page story, and optional i18n keys" with " and page story" (result: "its page component and page story").

### F3. `apps/web/.claude/rules/storybook.md`

Delete the `## i18n in stories` section and its entry in the `Contents:` line. In `## When to write a story`, delete the parenthesis that gives `LanguageSelect`'s `languages` prop as the example.

### F4. `.claude/doctrine/testing-react.md`

- `## Route Tests`: rewrite the example to match `apps/web/test/root-toast.server.test.ts` as Section B7 left it: no `i18nextMiddleware`, and `loader(args)` called directly. In the paragraph above it, replace the clause on running middleware by hand, its "since" reason included, with a condition: "and, when the loader reads what a middleware put in `context`, run that middleware by hand".
- `## When to Mock`: drop `react-i18next` and the parenthesis about i18n for stories.
- `### The discriminator`: drop `react-i18next` from the list of libraries.

### F5. `apps/web/.claude/skills/skeleton-loaders/SKILL.md`

In "Build it", change "Static text uses the real `t()` value." to "Static text uses the real text."

### F6. `.claude/rules/coding-guidelines.md`

In `## File Naming`, delete "and the language files that mirror them". In `## 2. Surgical Changes`, delete the exception for the guide that removes translations.

---

## Section G, `.gaia/manifest.json`

Remove every key whose path matches any of:

- `apps/web/app/languages/*` (every entry under `apps/web/app/languages/`)
- `apps/web/app/i18n.ts`
- `apps/web/app/middleware/i18next.ts`
- `apps/web/app/types/i18n/*`
- `apps/web/app/sessions.server/language.ts`
- `apps/web/app/routes/actions.set-language.ts`
- `apps/web/app/components/language-select/*`
- `apps/web/.claude/rules/i18n.md`
- `apps/web/.storybook/i18next.ts`
- `apps/web/.playwright/e2e/language-switch-a11y.spec.ts`
- `wiki/modules/i18n.md`
- `wiki/flows/Language Flow.md`
- `wiki/dependencies/i18next.md`
- `wiki/dependencies/remix-i18next.md`
- `wiki/decisions/TypeScript Language Files.md`
- `apps/web/.claude/instructions/add-locale.md` and `apps/web/.claude/instructions/remove-i18n.md`, which Section J deletes

A bare edit is blocked by `.claude/hooks/block-manifest-write.sh`, so the removal runs as a marker-carrying Bash write, a `jq` filter dropping the matched keys, written to a temp file and moved into place:

```bash
GAIA_MANIFEST_WRITE=remove-i18n jq '
  .files |= with_entries(
    select(.key
      | test("^apps/web/app/languages/|^apps/web/app/i18n\\.ts$|^apps/web/app/middleware/i18next\\.ts$|^apps/web/app/types/i18n/|^apps/web/app/sessions\\.server/language\\.ts$|^apps/web/app/routes/actions\\.set-language\\.ts$|^apps/web/app/components/language-select/|^apps/web/\\.claude/rules/i18n\\.md$|^apps/web/\\.claude/instructions/(add-locale|remove-i18n)\\.md$|^apps/web/\\.storybook/i18next\\.ts$|^apps/web/\\.playwright/e2e/language-switch-a11y\\.spec\\.ts$|^wiki/modules/i18n\\.md$|^wiki/flows/Language Flow\\.md$|^wiki/dependencies/i18next\\.md$|^wiki/dependencies/remix-i18next\\.md$|^wiki/decisions/TypeScript Language Files\\.md$")
      | not))
' .gaia/manifest.json > .gaia/manifest.json.tmp \
  && GAIA_MANIFEST_WRITE=remove-i18n mv .gaia/manifest.json.tmp .gaia/manifest.json
```

Discovery sweep, confirm no leftover entries:

```bash
grep -nE "i18n|languages/|LanguageSelect|set-language|language-switch-a11y|add-locale|check-i18n|react-i18next|Language Flow|TypeScript Language Files" .gaia/manifest.json
```

The sweep passes when it prints nothing.

---

## Section H, wiki

Edit each (skip any file that does not exist in this project):

- `wiki/index.md`, drop the lines `[[i18n]]`, `[[Language Flow]]`, `[[remix-i18next]]`, `[[i18next]]` and `[[TypeScript Language Files]]`.
- `wiki/overview.md`, drop the i18n bullet from "Tech Stack at a Glance", "i18n" from the opening sentence and from the Storybook bullet, and "i18n hookup" from the `root.tsx` row. Drop the `languages/` and `sessions.server/` rows from the folder map, and `, i18next` from its `middleware/` row.
- `wiki/concepts/Customizing GAIA.md`, drop the "Languages and translations" row.
- `wiki/concepts/Claude Integration Conventions.md` and `wiki/concepts/Claude Skills.md`, drop `i18n.md` wherever it is given as an example of a rule. In `Claude Skills.md`, also change "Parameterized runbooks (add a locale, strip i18n, etc.)" in the Instruction row to "Parameterized runbooks".
- `wiki/decisions/Quality Gate.md`, change step 2 to "**Localization check**: nothing to do, this project has no i18n." so the step numbers and the report table's `Localization` row hold, and in step 5 change "a missing key or `HydrateFallback`" to "a missing `HydrateFallback`".
- `wiki/decisions/Stories as Tests.md`, drop `i18n` from what a story carries.
- `wiki/decisions/Thin Routes.md`, end the sentence "No hooks live in a route module" there, dropping the exception for the index route's `useLoaderData`, and rewrite the first sentence of "Meta pattern": write `title` and `description` as literal strings, and set them in the loader only when they depend on its data.
- `wiki/decisions/TypeScript 7 Readiness.md`, drop the `[[TypeScript Language Files]]` link.
- `wiki/decisions/shadcn Component Layer.md`, drop `LanguageSelect` and its "language" from the kept components.
- `wiki/dependencies/React Router.md`, drop `[[remix-i18next]]` from related-deps lists.
- `wiki/dependencies/Storybook.md`, drop `storybook-react-i18next` from the companion packages, the two sentences on the i18next addon under "Preview wiring", and the parenthesis naming `react-i18next` under the CommonJS fault.
- `wiki/dependencies/remix-utils.md`, drop the "locale" and "cookie" bullets.
- `wiki/flows/Form Submit Flow.md`, drop `actions.set-language.ts`, rewrite the sentence on the two small no-UI endpoints for the one left, which takes a preference and no redirect target, and drop the `[[i18n]]` link.
- `wiki/modules/Claude Integration.md`, drop the `[[i18n]]` link from the code conventions.
- `wiki/modules/Folder Structure.md`, drop the `languages/` and `sessions.server/` rows and the `i18n.ts` mention.
- `wiki/modules/Middleware.md`, drop the `i18nextMiddleware` list item, reword "registers two on the server, in this order" for the one left, and drop "i18n is the canonical example".
- `wiki/modules/Pages.md`, drop the sentence that links `[[i18n]]`.
- `wiki/modules/Routing.md`, replace the `actions.set-language.ts` example with the pattern `actions.<name>.ts`, drop "i18n keys" from what `/new-route` scaffolds, and drop the bundled `actions.*` endpoints from where to list the current routes.
- `wiki/modules/Sessions.md`, say that `apps/web/app/sessions.server/` is the folder to create when the app gains a server session, and that `SESSION_SECRET` signs only the toast cookie until then. Keep the sentence on what the `.server` suffix does and does not exclude, up to its semicolon: `wiki/modules/Folder Structure.md` points to it. Change `purpose` to match. Delete what describes `language.ts` and the `lng` cookie, the line on listing the bundled session files, and the `[[Language Flow]]` link.
- `wiki/modules/Storybook Stories.md`, delete the "i18n in stories" section and drop `i18n` from `purpose`.
- `wiki/modules/Testing.md`, drop `react-i18next` from the framework deps.

Discovery sweep:

```bash
grep -rnE "i18n|useTranslation|languages/|i18next|LanguageSelect|set-language|Language Flow|languageCookie|getInstance" wiki .claude apps/web/.claude
```

Read each match once. Leave it when it is GAIA's own text, even where it names a deleted file: its setup command and that command's wiki page, hooks, scaffolder and lint pages, a description of the GAIA template, a list of example areas or libraries, or an example such as `packages/i18n`. Leave the line this section writes in `Quality Gate.md` too. Fix every other match, since it describes this app's own i18n or names a file this runbook deleted. This runbook and `add-locale.md` match too; Section J deletes both. `/gaia-fitness` may warn about the deleted paths GAIA's own pages name; that is expected. The section is done when every match has been fixed or left for that reason.

Then find links to the deleted pages:

```bash
.gaia/cli/gaia wiki broken-links
```

Fix each link it prints, until it prints nothing.

---

## Section I, Verify

```bash
pnpm typecheck && pnpm lint && pnpm knip && pnpm test --run && pnpm build
```

If any step fails, **stop** and report the failing command + output verbatim. Do **not** proceed to Section J.

---

## Section J, Self-delete

On full verification success:

```bash
rm -f apps/web/.claude/instructions/add-locale.md apps/web/.claude/instructions/remove-i18n.md
```

Print: `remove-i18n, done`.
