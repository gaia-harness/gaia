import {DEFAULT_LOCALE} from '~/i18n';
import resources from '~/languages';
import {expectNoSeriousA11yViolations} from '../a11y';
import {expect, test} from '../fixtures';
import {expectDarkTheme} from '../theme';
import {hydration} from '../utils';

const {theme} = resources[DEFAULT_LOCALE].common;

// The server prefers the browser's language to the default one.
test.use({locale: DEFAULT_LOCALE});

test('home page has no serious a11y violations', async ({
  makeAxeBuilder,
  page,
}, testInfo) => {
  await page.goto('/');
  await hydration(page);
  await expectNoSeriousA11yViolations(page, testInfo);

  // Run axe with the best-practice tag to cover landmark and heading rules.
  const axe = makeAxeBuilder().withTags(['best-practice']);
  const {violations} = await axe.analyze();

  const targetRules = new Set([
    'heading-order',
    'landmark-one-main',
    'page-has-heading-one',
    'region',
  ]);
  // Project each violation to its triage fields: a failure names the rule, its
  // impact, and how many nodes tripped it, without dumping serialized axe nodes.
  const relevant = violations
    .filter((violation) => targetRules.has(violation.id))
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.length,
    }));

  expect(relevant).toEqual([]);

  // Structural invariants: exactly one <main> (Layout-owned) and one <h1>.
  await expect(page.locator('main')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveCount(1);
});

test('home dark mode has no serious a11y violations', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await hydration(page);

  const toggle = page
    .getByRole('button', {name: theme.enableLightMode})
    .or(page.getByRole('button', {name: theme.enableDarkMode}))
    .or(page.getByRole('button', {name: theme.useSystemTheme}));
  await expect(toggle).toBeVisible();

  // From default system state, dark requires two clicks (system -> light -> dark).
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-label', theme.enableDarkMode);

  await toggle.click();
  await expect(page.locator('html')).toHaveClass(/dark/);

  // The toggle stays labeled and keyboard-operable in dark mode.
  await expect(toggle).toHaveAttribute('aria-label', theme.useSystemTheme);
  await toggle.focus();
  await expect(toggle).toBeFocused();

  await expectDarkTheme(page);
  await expectNoSeriousA11yViolations(page, testInfo, {label: 'dark'});
});
