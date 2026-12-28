---
type: concept
status: active
created: 2026-04-20
updated: 2026-12-22
tags: [concept, a11y]
---

# Accessibility

## Static lint

`eslint-plugin-jsx-a11y` (included via the Airbnb ESLint config in [[gaia-lint]]) catches accessibility issues at development time. Runs as part of `pnpm lint`.

## Runtime testing

Static lint cannot catch violations that only exist in rendered output (color contrast, computed accessible names). Two axe-core runs cover that gap:

- **Storybook, under Vitest** (`@storybook/addon-a11y`): every story is axe-checked in headless Chromium, and axe runs again for each attached `.test()`. It fails on a violation of **any** impact, stricter than the Playwright scan's critical-and-serious filter on purpose: a moderate WCAG failure is still a failure, and it is cheapest to fix while the story is being written. Config, tag set and the disabled `region` rule: `apps/web/.storybook/a11y.ts`. The dark-theme project: `apps/web/vitest.config.ts`.
- **Playwright** (`apps/web/.playwright/a11y.ts`, backed by `@axe-core/playwright`): `expectNoSeriousA11yViolations(page, testInfo, options?)` scans the fully rendered page against the WCAG 2.0/2.1 A and AA tags, on the pages the specs visit. Critical and serious violations fail the test, and the error names each failing element and how to fix it; moderate and minor violations attach as `axe-advisory.json` and emit `console.warn`.

Do not opt a story out of the a11y check; fix the markup. `apps/web/test/story-a11y-opt-out.test.tsx` fails on an opt-out not recorded there with a reason.

addon-a11y scopes axe to the body, so it cannot see page-level structure on its own. A page story asserts one level-1 heading and one `main` landmark in a `.test()`.

Fixing a violation: `apps/web/.claude/rules/accessibility.md` (`## Fixing a violation`).
