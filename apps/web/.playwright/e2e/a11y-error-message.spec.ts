import {expectNoSeriousA11yViolations} from '../a11y';
import {expect, test} from '../fixtures';

const createPage = (body: string): string =>
  `<!doctype html><html lang="en"><title>Unlabeled inputs</title><main>${body}</main></html>`;

test('a failed scan names the element and how to fix it', async ({
  page,
}, testInfo) => {
  await page.setContent(createPage('<input id="unlabeled" type="text" />'));

  const scan = expectNoSeriousA11yViolations(page, testInfo);

  await expect(scan).rejects.toThrow(
    /Form elements must have labels\n\n#unlabeled\nFix any of the following:\n.*implicit.*label/
  );
});

test('a failed scan caps the elements it lists for one violation', async ({
  page,
}, testInfo) => {
  await page.setContent(
    createPage(
      [1, 2, 3, 4, 5, 6, 7]
        .map((number) => `<input id="unlabeled-${number}" type="text" />`)
        .join('')
    )
  );

  const scan = expectNoSeriousA11yViolations(page, testInfo);

  await expect(scan).rejects.toThrow('#unlabeled-5');
  await expect(scan).rejects.toThrow('and 2 more, listed in');
  await expect(scan).rejects.not.toThrow('#unlabeled-6');
});
