import ts from 'typescript';
import {describe, expect, test} from 'vitest';
import {readCheckoutFile, readMigrationFixture} from './repairs-fixture.js';
import {mainAddonSpecifiers, rewirePreview} from './index.js';

const TARGET = readCheckoutFile('apps/web/.storybook/preview.ts');
/** The addons a project's main lists when its preview is still CSF3. */
const CSF3_MAIN_ADDONS = [
  '@storybook/addon-a11y',
  '@storybook/addon-links',
  '@storybook/addon-vitest',
  'storybook-react-i18next',
  '@vueless/storybook-dark-mode',
  'msw-storybook-addon',
];

const MINIMAL = `import type {Preview} from '@storybook/react-vite';

const preview: Preview = {
  parameters: {layout: 'fullscreen'},
};

export default preview;
`;

describe("rewirePreview over GAIA's CSF3 preview with the main addons it shipped with", () => {
  const result = rewirePreview(
    ts,
    readMigrationFixture('preview.ts.csf3'),
    CSF3_MAIN_ADDONS
  );

  test('imports the addons in order', () => {
    expect(result.source).toContain(
      `import addonA11y from '@storybook/addon-a11y';
import addonLinks from '@storybook/addon-links';
import {definePreview} from '@storybook/react-vite';
import addonMsw from 'msw-storybook-addon';
import storybookReactI18next from 'storybook-react-i18next/preview';
`
    );
    expect(result.source).toContain(
      "import {definePreviewAddon} from 'storybook/internal/csf';"
    );
  });

  test('wires addonLinks() between a11y and msw', () => {
    expect(result.source).toMatch(
      / {2}addons: \[\n {4}addonA11y\(\),\n {4}addonLinks\(\),\n[\s\S]*? {4}addonMsw\(\),/u
    );
  });

  test('wires no vitest or dark-mode addon and reports nothing', () => {
    expect(result.source).not.toMatch(/vitest|dark-mode/u);
    expect(result.unknownAddons).toEqual([]);
  });

  test('feeding its own output back in with the same main changes nothing', () => {
    expect(rewirePreview(ts, result.source, CSF3_MAIN_ADDONS)).toEqual({
      changed: false,
      source: result.source,
      unknownAddons: [],
    });
  });

  test("GAIA's CSF4 preview passes through byte-identical", () => {
    expect(rewirePreview(ts, TARGET, CSF3_MAIN_ADDONS)).toEqual({
      changed: false,
      source: TARGET,
      unknownAddons: [],
    });
  });
});

describe('rewirePreview with main addons', () => {
  test('without main addons, an addon only main lists is not wired', () => {
    const result = rewirePreview(ts, MINIMAL);

    expect(result.source).not.toContain('addons:');
    expect(result.source).not.toContain('addonLinks');
  });

  test('an object entry naming the links addon in main wires it', () => {
    const main = `export default {addons: [{name: '@storybook/addon-links', options: {}}]};\n`;
    const result = rewirePreview(ts, MINIMAL, mainAddonSpecifiers(ts, main));

    expect(result.source).toBe(`import addonLinks from '@storybook/addon-links';
import {definePreview} from '@storybook/react-vite';

export default definePreview({
  parameters: {layout: 'fullscreen'},
  addons: [
    addonLinks(),
  ],
});
`);
  });

  test('main-listed a11y, i18next and msw are wired without a preview sign', () => {
    const result = rewirePreview(ts, MINIMAL, [
      'msw-storybook-addon',
      'storybook-react-i18next',
      '@storybook/addon-a11y',
    ]);

    expect(result.source).toContain('    addonA11y(),\n');
    expect(result.source).toContain(
      '    definePreviewAddon<AddonTypes>(storybookReactI18next),\n    addonMsw(),\n'
    );
  });

  test('the docs addon is wired as addonDocs(), as the codemod syncs it', () => {
    const result = rewirePreview(ts, MINIMAL, [
      '@storybook/addon-links',
      '@storybook/addon-docs',
      '@storybook/addon-a11y',
    ]);

    expect(result.source).toContain(
      "import addonA11y from '@storybook/addon-a11y';\nimport addonDocs from '@storybook/addon-docs';\nimport addonLinks from '@storybook/addon-links';\n"
    );
    expect(result.source).toContain(
      '    addonA11y(),\n    addonDocs(),\n    addonLinks(),\n'
    );
    expect(result.unknownAddons).toEqual([]);
  });

  test('an unknown main addon is reported, not wired; the vitest addon is neither', () => {
    const result = rewirePreview(ts, MINIMAL, [
      '@storybook/addon-themes',
      '@storybook/addon-vitest',
      './local-addon',
    ]);

    expect(result.unknownAddons).toEqual(['@storybook/addon-themes']);
    expect(result.source).not.toMatch(/themes|vitest|addons:/iu);
  });

  test('an addon both imported and listed in main is reported once', () => {
    const source = MINIMAL.replace(
      '\n\nconst',
      "\nimport {withThemeByClassName} from '@storybook/addon-themes';\n\nconst"
    );

    expect(
      rewirePreview(ts, source, ['@storybook/addon-themes']).unknownAddons
    ).toEqual(['@storybook/addon-themes']);
  });

  test('a listed dark-mode addon stays out of the preview', () => {
    const result = rewirePreview(ts, MINIMAL, ['@vueless/storybook-dark-mode']);

    expect(result.source).not.toContain('dark-mode');
    expect(result.unknownAddons).toEqual([]);
  });
});
