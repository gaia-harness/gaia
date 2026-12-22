---
type: dependency
status: active
package: '@gaia-harness/lint'
role: lint-config
created: 2026-04-27
updated: 2026-12-22
tags: [dependency, lint, eslint]
---

# @gaia-harness/lint

## What it is

GAIA's lint config, extracted to a standalone package under `github.com/gaia-harness/lint`. The default export is the ESLint flat-config factory; the package also ships Prettier and Stylelint configs as the `@gaia-harness/lint/prettier` and `@gaia-harness/lint/stylelint` subpath exports (optional peer deps). The engine-neutral name supports a future Biome migration without consumer breakage.

## Why a separate repo

- Reuse across gaia-harness org repos (gaia, create-gaia bootstrapper, branding, docs, future apps) without copy/paste drift.
- Single upgrade path: bump `@gaia-harness/lint` instead of chasing each plugin upgrade per consumer.
- Engine swap freedom: name doesn't mention ESLint, so a v2 Biome backend is a non-breaking rename.

## Where rules live

Source of truth: the package's `src/configs/*.ts`. Custom plugins live in its `src/plugins/`.

The project's `apps/web/eslint.config.mjs` is a thin consumer: it spreads the package's exported arrays and adds project-specific overrides last.

## Override pattern

The default export is a factory: call it once to get the config bundle, spread the bundle's arrays first, then add project-specific overrides last (flat-config last-write-wins). `gaiaLint(opts?)` accepts `{sourceDir}` (default `'app'`) to scope file-path-based rules; pass `{sourceDir: 'src'}` when source lives elsewhere. Pass `{reactCompiler: false}` in a project without React Compiler, or the ban on manual memos reports code that needs them. `base` works without `react`; when both are spread, `react` goes after `base`.

```js
import gaiaLint from '@gaia-harness/lint';
import {defineConfig} from 'eslint/config';

const lint = gaiaLint();

export default defineConfig([
  ...lint.ignores({extra: ['.gaia/**']}),
  ...lint.base,
  ...lint.react,
  ...lint.reactRouter,
  ...lint.testing,
  ...lint.storybook,
  ...lint.playwright,
  ...lint.styleHygiene,
  ...lint.guardrails,
  ...lint.betterTailwind({entryPoint: './app/styles/tailwind.css'}),
  ...lint.prettier,
  ...lint.shadcn({ui: '~/components/ui'}),
  // Project-specific overrides go LAST
  {
    files: ['app/some/path/**'],
    rules: {'some-rule': 'off'},
  },
]);
```

## Active rule groups

| Group | Key rules | Notes |
|---|---|---|
| `base` | Standard TS/JS hygiene; the type-aware `no-unsafe-*` family, `no-deprecated` and `no-unnecessary-type-conversion`; `@eslint-community/eslint-comments` with `require-description`, so every `eslint-disable` carries a `-- reason`; `import-x/no-unresolved` under the source dir, tests and stories included, ignoring `^virtual:` modules; `@typescript-eslint/switch-exhaustiveness-check` in `.ts`/`.tsx`: a `switch` over a union needs a case for every member, a `default` does not count as handling a missing one, and a `switch` over an open type such as `string` needs a `default` | `switch-exhaustiveness-check` added in 3.4.0, replacing `default-case` for TypeScript files; type-aware and directive rules added in 3.0.0; the `no-unsafe-*` rules stay off in tests and stories |
| `react` | React-specific rules: `react-you-might-not-need-an-effect` (Effects that should not be Effects); `@eslint-react` `web-api-no-leaked-*` (an Effect's listener, timer, observer or fetch needs a cleanup, a fetch through an `AbortController`) and the React 19 forms (`no-forward-ref`, `no-use-context`, `no-context-provider`); `react-refresh/only-export-components`; `no-restricted-syntax` selectors for a manual `useMemo`, `useCallback` or `memo`, `<Context.Consumer>`, a template literal in `className`, the `React.` namespace in types and `useState<T \| null>(null)` | Added in 3.0.0; those selectors added in 3.5.0 |
| `reactRouter` | React Router relaxations scoped to `**/routes/**/*.tsx`, e.g. `no-empty-pattern`; route-module exports allowed by `react-refresh`; `no-imperative-query-fetch/no-imperative-query-fetch` bans `ensureQueryData`, `fetchQuery`, `prefetchQuery` and their infinite variants under the source dir; `useActionState`, `useOptimistic`, `useFormStatus` and a route `meta` export are banned | Split out of `react` into its own opt-in group in 2.0.0, since the path convention it relaxed for is shared with other file-based routers and silently weakened lint for any consumer on a different one; the Query rule added in 3.0.0, the form hook and `meta` bans in 3.5.0 |
| `i18n` | `i18next/no-literal-string` in `jsx-text-only` mode on source `.tsx`/`.jsx`, minus stories, tests and vendored ui; `no-literal-ui-attribute` for literal `alt`, `aria-label`, `placeholder` and `title` | Opt-in, added in 3.0.0, the attribute rule in 3.5.0; spread only when the UI is translated |
| `zod` | `eslint-plugin-zod` recommended, minus `consistent-import` and `no-native-enum` (`no-zod-enum` covers it) | Opt-in for Zod 4 projects, added in 3.0.0 |
| `testing` | Test honesty: `vitest/prefer-called-with`, `no-restricted-imports` (blocks `*.server` / internals from consumer tests) | Added in 1.6.0 |
| `storybook` | `eslint-plugin-storybook` recommended, scoped to `*.stories.*` and `apps/web/.storybook/main.*` | `apps/web/.storybook/` half reaches files from 1.11.0 |
| `playwright` | `eslint-plugin-playwright` recommended, scoped to `apps/web/.playwright/**`; `expect-expect` counts `expect*()` helpers as the assertion, `no-skipped-test` allows the conditional `test.skip(condition, reason)` form | block reaches files from 1.11.0; `allowConditional` added there |
| `guardrails` | `no-enum`, `no-jsx-iife`, `no-null-render` (autofix: converts `return null` in render context to `return undefined`; does not touch loaders, actions, or utilities), `no-zod-enum` (errors on `z.enum([...])` and `z.nativeEnum`; use `z.literal([...])` for string unions), `cn-conditional` (errors on an object conditional or a ternary with an empty branch passed to the `cn` import from `cn`, at any depth, in every file type including tests and stories; write `cond && 'class'`) custom plugins; `gaia/no-restricted-syntax` selectors ban `cond ? <JSX/> : null` and `cond ? null : <JSX/>` (flag-only, no autofix) and flag `.length && <JSX/>` numeric-0 leaks (report-only); the `sonarjs` recommended set, whose `parameterized-tests` errors where three or more sibling tests differ only by their data and wants one `test.each` table instead (no autofix); `sonarjs/no-commented-code`; `eslint-plugin-regexp` recommended (ReDoS and dead-pattern checks); `max-lines`, which errors on a source file over its code-line limit (limits, exempt files and how to fix a report: `## File size limits` in the package README) | `max-lines` added in 3.3.0; `sonarjs/no-commented-code` added in 3.2.0; `regexp` added in 3.0.0; `no-null-render` added in 1.8.0; `.length` selector added in 1.8.0; `no-zod-enum` added in 1.9.0; `cn-conditional` added in 2.3.0; `sonarjs/parameterized-tests` reaches files from 2.1.0 |
| `guardrails` | `import-x/no-restricted-paths` with carve-outs: `resources.*` and `actions.*` route files are exempt for UI layers | Carve-out added in 1.6.0; spelling moved to `actions.*`/`resources.*` in 2.2.0 (the older `+` folders are still accepted on the 2.x line) |
| `styleHygiene` | Canonical import paths, `perfectionist` sorting, `unicorn` (minus `expiring-todo-comments`), `unused-imports`, `check-file` naming; `no-warning-comments` flags a comment that opens with TODO or FIXME (track the work in an issue) | `no-warning-comments` added in 3.2.0; owner is `src/configs/style-hygiene.ts` in the package |
| `betterTailwind` | Tailwind class ordering and hygiene; the only unknown-class check (`shadcn/no-unknown-classes` stays off) | `ignore` lists classes that are real but not in the Tailwind graph |
| `prettier` | Formatting via Prettier as an ESLint rule | The Prettier config also sorts classes inside `cn(...)` |
| `shadcn` | `@shadcn/lint` token rules on source files: `no-raw-colors`, `require-static-classes`, `no-inline-styles` and `no-restyle` (`allow: ['layout']`), all errors; `no-arbitrary-values` off, with `better-tailwindcss/no-restricted-classes` banning arbitrary colors instead; `no-raw-color-string` for raw colors in class strings those rules cannot follow, such as an object looked up by a prop; `no-raw-form-control`; the vendored-ui exemption for `ui/*.tsx` | Spread last, after `lint.prettier`, so its `prettier/prettier: off` wins on vendored files; `settings.shadcn.ui` is set at root level; carried by 3.0.0; `no-raw-form-control` added in 3.5.0, `no-raw-color-string` in 3.5.2 |

### Component layer

`lint.shadcn({ui})` wires the shadcn token rules and the `shadcn/vendored-ui` block, which exempts `ui/*.tsx` (never `ui/tests/**`) from Prettier, the house-style rules and a short list of correctness rules unedited shadcn source trips, while `shadcn/no-raw-colors` and `react-hooks/*` stay on. The rule list and why it was chosen are in [[shadcn Component Layer]]. A new house-style rule firing on a ui file added later means extending that block upstream. The restricted-imports config also rejects importing `FC` or `FunctionComponent` from `react`, so components are typed inline; the vendored-ui block lifts only that `react` entry, because shadcn source uses `import * as React`.

The `shadcn` group and the `FC` ban ship in 3.0.0 of `@gaia-harness/lint`; the `eslint` peer floor is `>=9.30.0` within the 9 line, which `@shadcn/lint` requires.

The `resources.*` and `actions.*` carve-out means UI-layer files may import typed action/loader types from flat-file resource routes without an `eslint-disable` comment. Consumer tests must not import from `*.server` files or internal server surfaces; the `apps/web/test/setup.ts` global Vitest setupFile is the single sanctioned place to start the MSW harness.

## When to edit

- Change `@gaia-harness/lint` upstream when the rule should propagate to **all** consumers.
- Override in the project's `apps/web/eslint.config.mjs` when the change is **project-specific** (folder layout, app-only relaxations).

<!-- gaia:maintainer-only:start -->
## CLI consumer

`.gaia/cli` (`@gaia-harness/cli`) is a second consumer, as a root workspace member with its own `.gaia/cli/eslint.config.mjs`. It consumes `base`/`testing`/`styleHygiene`/`guardrails`/`prettier` with `sourceDir: 'src'`, omitting the React-app-only presets (`react`, `storybook`, `playwright`, `reactRouter`, `betterTailwind`). It disables a small Node/CLI set (`no-relative-import-paths`, `check-file/folder-match-with-fex`, the Testing Library render-result naming rule) and extends the `unicorn/prevent-abbreviations` ignore list for CLI idioms. `.gaia/cli/eslint.config.mjs` is the source of truth for the full rule table and the exact rule ids.

`.gaia/cli` pins `@gaia-harness/lint` in its own `package.json`, and the pin resolves through the root lockfile. The frontend's pin and the CLI's are separate importers, so nothing keeps them in step automatically; drift between the two is aligned by hand. See [[pnpm]] for the workspace layout.
<!-- gaia:maintainer-only:end -->

## See also

- [[ESLint Fixes]]
- [[Quality Gate]]
