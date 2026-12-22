import AxeBuilder from '@axe-core/playwright';
import type {Page, TestInfo} from '@playwright/test';
import {AXE_WCAG_TAGS} from '../test/axe-tags';

const SEVERITY_FAIL = new Set(['critical', 'serious']);

// One color token can fail on many elements, so the message lists a few; the
// attachment holds them all.
const LISTED_ELEMENTS_MAX = 5;

type Violation = Awaited<
  ReturnType<AxeBuilder['analyze']>
>['violations'][number];

const describeViolation = ({help, id, impact, nodes}: Violation): string => {
  const elements = nodes
    .slice(0, LISTED_ELEMENTS_MAX)
    .map(({failureSummary, target}) =>
      `${target.flat().join(' ')}\n${failureSummary ?? ''}`.trim()
    );
  const unlistedCount = nodes.length - elements.length;

  return [
    `${id} (${impact}): ${help}`,
    ...elements,
    ...(unlistedCount > 0 ?
      [`and ${unlistedCount} more, listed in the axe-violations attachment`]
    : []),
  ].join('\n\n');
};

/**
 * Scans the current page with axe and asserts no critical/serious
 * violations. Moderate/minor violations are attached to the test info
 * and surfaced via console.warn. The thrown error names each failing element
 * and how to fix it.
 *
 * Waits up to 10 seconds for every finite `document.getAnimations()` entry
 * (transitions included) to finish before scanning.
 *
 * `options.label` is folded into the attachment names so a test that scans
 * more than once produces distinct attachments instead of overwriting one.
 */
export const expectNoSeriousA11yViolations = async (
  page: Page,
  testInfo: TestInfo,
  options?: {builder?: AxeBuilder; label?: string}
): Promise<void> => {
  const axe =
    options?.builder ?? new AxeBuilder({page}).withTags(AXE_WCAG_TAGS);
  const suffix = options?.label === undefined ? '' : `-${options.label}`;

  // Scan the settled page: right after a theme switch, a control easing its
  // colors would otherwise be judged on a frame between two themes.
  // The cap keeps an animation that never finishes (paused, scroll-driven)
  // from hanging the scan until the test timeout.
  await page.evaluate(async () => {
    await Promise.race([
      Promise.allSettled(
        document
          .getAnimations()
          .filter(
            (animation) =>
              animation.effect?.getComputedTiming().endTime !== Infinity
          )
          .map(async (animation) => animation.finished)
      ),
      new Promise((resolve) => {
        setTimeout(resolve, 10_000);
      }),
    ]);
  });

  const {incomplete, violations} = await axe.analyze();
  const blocking = violations.filter((violation) =>
    SEVERITY_FAIL.has(violation.impact ?? 'minor')
  );
  const advisory = violations.filter(
    (violation) => !SEVERITY_FAIL.has(violation.impact ?? 'minor')
  );

  if (advisory.length > 0) {
    await testInfo.attach(`axe-advisory${suffix}.json`, {
      body: JSON.stringify(advisory, null, 2),
      contentType: 'application/json',
    });

    for (const violation of advisory) {
      // eslint-disable-next-line no-console -- advisory surface for moderate/minor violations
      console.warn(
        `a11y advisory (${violation.impact}) ${violation.id}: ${violation.help}`
      );
    }
  }

  // Axe's "needs review" results, unfiltered: a rule it could not decide (a
  // contrast node over an image, say) is neither a pass nor a violation, so the
  // record keeps every one of them rather than narrowing any rule out.
  if (incomplete.length > 0) {
    await testInfo.attach(`axe-incomplete${suffix}.json`, {
      body: JSON.stringify(incomplete, null, 2),
      contentType: 'application/json',
    });
  }

  if (blocking.length > 0) {
    await testInfo.attach(`axe-violations${suffix}.json`, {
      body: JSON.stringify(blocking, null, 2),
      contentType: 'application/json',
    });

    throw new Error(
      `Found ${blocking.length} blocking a11y violations\n\n${blocking
        .map((violation) => describeViolation(violation))
        .join('\n\n')}`
    );
  }
};
