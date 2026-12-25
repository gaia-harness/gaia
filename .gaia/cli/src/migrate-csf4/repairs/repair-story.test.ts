import ts from 'typescript';
import {describe, expect, test} from 'vitest';
import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {readMigrationFixture, repoRoot} from './repairs-fixture.js';
import {
  capturePreCodemodFacts,
  classifyStoryFile,
  repairStoryFile,
} from './index.js';

const FILE = 'app/components/x/tests/index.stories.tsx';

const ASSIGNMENT = /^(\w+)(?:\.input)?\.(\w+) =/gmu;

const RELATIVE_PREVIEW_IMPORT = /from '\.\.?\/[^']*\.storybook\/preview'/u;

const repair = (codemodOutput: string, original: string) =>
  repairStoryFile(
    ts,
    codemodOutput,
    original,
    capturePreCodemodFacts(ts, original, FILE),
    FILE
  );

/** The property names of `export const <name> = meta.story({...})`. */
const storyKeys = (source: string, name: string): string[] | undefined => {
  const file = ts.createSourceFile(
    FILE,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );

  const call = file.statements
    .filter((statement) => ts.isVariableStatement(statement))
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find(
      (declaration) =>
        ts.isIdentifier(declaration.name) && declaration.name.text === name
    )?.initializer;

  if (
    !call ||
    !ts.isCallExpression(call) ||
    !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.name.text !== 'story'
  ) {
    return undefined;
  }
  const [argument] = call.arguments;

  if (!argument || !ts.isObjectLiteralExpression(argument)) return [];

  return argument.properties.map((property) =>
    property.name && ts.isIdentifier(property.name) ? property.name.text : ''
  );
};

type LoadCsf = (
  code: string,
  options: {fileName: string; makeTitle: (title?: string) => string}
) => {parse: () => {_stories: Record<string, unknown>}};

/**
 * Storybook's own CSF indexer from the frontend package, or undefined where
 * the frontend's dependencies are not installed (the CLI-only CI install).
 */
const loadStorybookIndexer = async (): Promise<LoadCsf | undefined> => {
  try {
    const require = createRequire(path.join(repoRoot, 'apps/web/package.json'));
    const modulePath = require.resolve('storybook/internal/csf-tools');
    const csfTools = (await import(pathToFileURL(modulePath).href)) as {
      loadCsf: LoadCsf;
    };

    return csfTools.loadCsf;
  } catch {
    return undefined;
  }
};

const storybookIndexer = await loadStorybookIndexer();

describe.each([
  'error-stack.stories.tsx',
  'composed-form.stories.tsx',
  'index-page.stories.tsx',
])('repairStoryFile on the codemod output of %s', (name) => {
  const original = readMigrationFixture(`${name}.csf3`);
  const codemodOutput = readMigrationFixture(`${name}.codemod`);
  const assignments = [...codemodOutput.matchAll(ASSIGNMENT)].map(
    ([, story, key]) => ({key: key ?? '', story: story ?? ''})
  );

  test('the fixture carries the silent-failure assignments', () => {
    expect(assignments.length).toBeGreaterThan(0);
  });

  test('folds every story assignment into its meta.story({...})', () => {
    const {notes, source} = repair(codemodOutput, original);

    expect(source).not.toMatch(ASSIGNMENT);

    for (const {key, story} of assignments) {
      expect(storyKeys(source, story)).toEqual(
        expect.arrayContaining(['render', key])
      );
    }
    expect(notes.length).toBeGreaterThan(0);
  });

  test('imports the preview through #.storybook/preview', () => {
    const {source} = repair(codemodOutput, original);

    expect(source).toContain(`import preview from '#.storybook/preview';`);
    expect(codemodOutput).toMatch(RELATIVE_PREVIEW_IMPORT);
    expect(source).not.toMatch(RELATIVE_PREVIEW_IMPORT);
    expect(classifyStoryFile(ts, source, FILE)).toBe('csf4');
  });

  test('feeding its own output back in changes nothing', () => {
    const {source} = repair(codemodOutput, original);
    const again = repair(source, original);

    expect(again.source).toBe(source);
    expect(again.notes).toEqual([]);
  });
});

describe('repairStoryFile', () => {
  test('restores custom args typing through preview.type<{args: X}>()', () => {
    const {source} = repair(
      readMigrationFixture('composed-form.stories.tsx.codemod'),
      readMigrationFixture('composed-form.stories.tsx.csf3')
    );

    expect(source).toContain(
      'const meta = preview.type<{args: StoryArgs}>().meta({'
    );
  });

  test('restores a leading comment the codemod dropped', () => {
    const original = `// Each story renders the page at one viewport.

import type {Meta, StoryFn} from '@storybook/react-vite';
import Page from '..';

const meta: Meta = {component: Page};

export default meta;

export const Default: StoryFn = () => <Page />;
`;
    const codemodOutput = `import preview from '../../../.storybook/preview';
import Page from '..';

const meta = preview.meta({component: Page});

export const Default = meta.story(() => <Page />);
`;

    const {source} = repair(codemodOutput, original);

    expect(
      source.startsWith(
        `// Each story renders the page at one viewport.\n\nimport preview from '#.storybook/preview';`
      )
    ).toBe(true);
    expect(repair(source, original).source).toBe(source);
  });

  test('deep-merges an assignment into a key the story already holds', () => {
    const original = `import type {Meta, StoryObj} from '@storybook/react-vite';

const meta: Meta = {title: 'X'};

export default meta;

export const Mobile: StoryObj = {parameters: {chromatic: {delay: 100}}};
`;
    const codemodOutput = `import preview from '#.storybook/preview';

const meta = preview.meta({title: 'X'});

export const Mobile = meta.story({parameters: {chromatic: {delay: 100}}});

Mobile.input.parameters = {chromatic: {modes: {mobile: {viewport: 375}}}, layout: 'centered'};
`;

    const {source} = repair(codemodOutput, original);

    expect(source).toBe(`import preview from '#.storybook/preview';

const meta = preview.meta({title: 'X'});

export const Mobile = meta.story({parameters: {chromatic: {delay: 100, modes: {mobile: {viewport: 375}}}, layout: 'centered'}});
`);
  });
});

describe('repairStoryFile on a factory-built story set the codemod skipped', () => {
  const original = readMigrationFixture('toast.stories.tsx.csf3');
  const facts = capturePreCodemodFacts(ts, original, FILE);
  const {notes, source} = repairStoryFile(ts, original, original, facts, FILE);

  test('converts the file to CSF4', () => {
    expect(classifyStoryFile(ts, source, FILE)).toBe('csf4');
    expect(source).toContain(`import preview from '#.storybook/preview';`);
    expect(source).toContain('const meta = preview.meta({');
    expect(source).not.toContain('export default');
    expect(source).not.toContain('StoryObj');
    expect(notes.length).toBeGreaterThan(0);
  });

  test('inlines each factory-built export into a direct meta.story({...})', () => {
    for (const name of facts.factoryExports) {
      expect(source).toMatch(
        new RegExp(String.raw`export const ${name} = meta\.story\(\{`, 'u')
      );
      expect(storyKeys(source, name)).toEqual(['play']);
    }
    expect(source).not.toContain('createTypeStory');
    expect(source).toContain(
      "toast.add({title: `error toast`, type: 'error'});"
    );
    expect(source).toContain(
      'await expectToast(canvasElement, `warning toast`);'
    );
  });

  test('keeps every story export under its own name', () => {
    for (const name of [
      'Default',
      'WithAction',
      'Loading',
      ...facts.factoryExports,
    ]) {
      expect(storyKeys(source, name)).toBeDefined();
    }
  });

  test.skipIf(storybookIndexer === undefined)(
    "Storybook's CSF indexer registers every export of the inlined file",
    () => {
      const indexed = storybookIndexer?.(source, {
        fileName: FILE,
        makeTitle: (title) => title ?? 'Untitled',
      }).parse();

      // eslint-disable-next-line no-underscore-dangle -- the indexer's own field name
      expect(Object.keys(indexed?._stories ?? {})).toEqual([
        'Default',
        'WithAction',
        'Loading',
        'ErrorType',
        'Info',
        'Success',
        'Warning',
      ]);
    }
  );

  test.skipIf(storybookIndexer === undefined)(
    'the same indexer drops an export a factory call still builds',
    () => {
      const factoryBuilt = source
        .replace(
          'export const Warning = meta.story({',
          'const warningStory = () =>\n  meta.story({'
        )
        .concat('\nexport const Warning = warningStory();\n');
      const indexed = storybookIndexer?.(factoryBuilt, {
        fileName: FILE,
        makeTitle: (title) => title ?? 'Untitled',
      }).parse();

      // eslint-disable-next-line no-underscore-dangle -- the indexer's own field name
      expect(Object.keys(indexed?._stories ?? {})).not.toContain('Warning');
    }
  );

  test('feeding its own output back in changes nothing', () => {
    const again = repairStoryFile(ts, source, original, facts, FILE);

    expect(again.source).toBe(source);
    expect(again.notes).toEqual([]);
  });
});

describe('repairStoryFile inlining a block-bodied factory with a default', () => {
  const original = `import type {Meta, StoryObj} from '@storybook/react-vite';
import Badge from '..';

const meta = {component: Badge} satisfies Meta<typeof Badge>;

export default meta;

type Story = StoryObj<typeof meta>;

function badgeStory(tone: string, label = 'New'): Story {
  return {args: {label, tone}};
}

export const Info: Story = badgeStory('info');

export const Warning: Story = badgeStory('warning', 'Careful');
`;
  const facts = capturePreCodemodFacts(ts, original, FILE);
  const {source} = repairStoryFile(ts, original, original, facts, FILE);

  test('substitutes each argument, the default included', () => {
    expect(facts.factoryExports).toEqual(['Info', 'Warning']);
    expect(source).toContain(
      `export const Info = meta.story({args: {label: 'New', tone: 'info'}});`
    );
    expect(source).toContain(
      `export const Warning = meta.story({args: {label: 'Careful', tone: 'warning'}});`
    );
    expect(source).not.toContain('badgeStory');
    expect(source).not.toContain('type Story');
    expect(classifyStoryFile(ts, source, FILE)).toBe('csf4');
  });
});

/** A one-story file built by `factory`, called as `call`, repaired. */
const repairCall = (factory: string, call: string): string => {
  const original = `import type {Meta, StoryObj} from '@storybook/react-vite';
import Badge from '..';

const meta = {component: Badge} satisfies Meta<typeof Badge>;

export default meta;

type Story = StoryObj<typeof meta>;

const badgeStory = ${factory};

export const Info: Story = ${call};
`;

  return repair(original, original).source;
};

/** A one-story file whose factory sets `format` to `nested`, repaired. */
const repairNested = (nested: string, argument = "'info'"): string =>
  repairCall(
    `(id: string): Story => ({args: {format: ${nested}}})`,
    `badgeStory(${argument})`
  );

describe('repairStoryFile inlining a factory whose nested functions reuse its parameter name', () => {
  test.each([
    ['an object pattern', '({id}) => id'],
    ['an array pattern', '([id]) => id'],
    ['a pattern after a hole', '([, id]) => id'],
    ['a nested pattern', '({row: [{id}]}) => id'],
    ['a renamed property', '({key: id}) => id'],
    ['a rest element', '({key, ...id}) => id'],
    ['a plain parameter', '(id) => id'],
  ])('keeps a reference %s binds', (_label, nested) => {
    expect(repairNested(nested)).toContain(`{format: ${nested}}`);
  });

  test.each([
    ['a default', '({key = id}) => key', "({key = 'info'}) => key"],
    [
      'the body, past a property of the same name',
      '({id: key}) => key + id',
      "({id: key}) => key + 'info'",
    ],
  ])('substitutes a reference in %s', (_label, nested, inlined) => {
    expect(repairNested(nested)).toContain(`{format: ${inlined}}`);
  });

  test.each([
    ['a destructured const', '(row) => { const {id} = row; return id; }'],
    ['a let', '(row) => { let id = row; return id; }'],
    ['a loop variable', '() => { for (const id of []) { use(id); } }'],
    ['a catch variable', '() => { try {} catch (id) { use(id); } }'],
    ['a function declaration', '() => { function id() {} return id; }'],
    ['a class declaration', '() => { class id {} return id; }'],
  ])('leaves the story alone when a body declares %s', (_label, nested) => {
    const source = repairNested(nested);

    expect(source).toContain(`{format: ${nested}}`);
    expect(source).toContain(`badgeStory('info')`);
  });
});

describe('repairStoryFile inlining a factory whose nested functions may bind a name the argument reads', () => {
  test.each([
    [
      'a declaration',
      "() => { const color = 'red'; return paint(color, id); }",
    ],
    ['a parameter', '(items) => items.map((color) => id)'],
  ])('leaves the story alone for %s', (_label, nested) => {
    const source = repairNested(nested, 'color');

    expect(source).toContain(`{format: ${nested}}`);
    expect(source).toContain('badgeStory(color)');
  });

  test.each([
    ['its own parameter', '(row) => row'],
    ['its own local', '() => { const row = 1; return row; }'],
  ])('inlines an argument that reads %s', (_label, argument) => {
    expect(
      repairNested('(items) => items.map((row) => id)', argument)
    ).toContain(`{format: (items) => items.map((row) => (${argument}))}`);
  });

  test('leaves the story alone when an argument also reads the name outside', () => {
    expect(
      repairNested('(items) => items.map((row) => id)', '[row, (row) => row]')
    ).toContain('badgeStory([row, (row) => row])');
  });

  test('inlines an argument no nested binding takes', () => {
    expect(repairNested('(row) => paint(row, id)', 'color')).toContain(
      '{format: (row) => paint(row, color)}'
    );
  });
});

/** A factory whose second parameter defaults to its first, called with `call`. */
const repairDefaulted = (call: string): string =>
  repairCall(
    '(label: string, title = label): Story => ({args: {title}})',
    call
  );

describe('repairStoryFile inlining a factory that does more than read its parameters', () => {
  test.each([
    ['an assignment', "() => { id = 'x'; }"],
    ['a compound assignment', '() => { id += 1; }'],
    ['a postfix increment', '() => { id++; }'],
    ['a prefix decrement', '() => { --id; }'],
    ['an array destructuring assignment', '(row) => { [id] = row; }'],
    ['an object destructuring assignment', '(row) => { ({id} = row); }'],
    ['a renamed destructuring target', '(row) => { ({key: id = 1} = row); }'],
    ['a rest destructuring target', '(row) => { [...id] = row; }'],
    ['a for-of target', '(rows) => { for (id of rows) { use(); } }'],
    ['a for-in target', '(row) => { for (id in row) { use(); } }'],
  ])('leaves the story alone for %s', (_label, nested) => {
    const source = repairNested(nested);

    expect(source).toContain(`{format: ${nested}}`);
    expect(source).toContain(`badgeStory('info')`);
  });

  test.each([
    [
      'a write to a nested parameter of the same name',
      '(id) => { id += 1; }',
      '(id) => { id += 1; }',
    ],
    [
      'the value a write takes',
      '(row) => { row.key = id; }',
      "(row) => { row.key = 'info'; }",
    ],
  ])('still inlines past %s', (_label, nested, inlined) => {
    expect(repairNested(nested)).toContain(`{format: ${inlined}}`);
  });

  test('leaves the story alone when a used default reads a parameter', () => {
    expect(repairDefaulted("badgeStory('x')")).toContain("badgeStory('x')");
  });

  test('inlines when the call passes the argument the default would give', () => {
    expect(repairDefaulted("badgeStory('x', 'y')")).toContain("title: 'y'");
  });
});

describe('repairStoryFile inlining a call that passes undefined', () => {
  test.each(['undefined', 'void 0'])(
    'gives the default where the argument is %s',
    (argument) => {
      expect(
        repairCall(
          "(label: string, title = 'd'): Story => ({args: {label, title}})",
          `badgeStory('x', ${argument})`
        )
      ).toContain("meta.story({args: {label: 'x', title: 'd'}})");
    }
  );

  test('leaves the story alone when the argument runs code to give undefined', () => {
    expect(
      repairCall(
        "(title = 'd'): Story => ({args: {title}})",
        'badgeStory(void fn())'
      )
    ).toContain('badgeStory(void fn())');
  });

  test('leaves the story alone when that default reads a parameter', () => {
    expect(repairDefaulted("badgeStory('x', undefined)")).toContain(
      "badgeStory('x', undefined)"
    );
  });
});

describe('repairStoryFile inlining a factory that uses a parameter name as a property or tag name', () => {
  test.each([
    ['a getter', '{get id() { return id; }}', "{get id() { return 'x'; }}"],
    [
      'a setter',
      '{set id(next) { use(next, id); }}',
      "{set id(next) { use(next, 'x'); }}",
    ],
    ['a class field', '{row: class { id = 1 }}', '{row: class { id = 1 }}'],
    [
      'an intrinsic element',
      '{render: () => <id htmlFor="a">{id}</id>}',
      `{render: () => <id htmlFor="a">{'x'}</id>}`,
    ],
    [
      'a self-closing element',
      '{render: () => <id />}',
      '{render: () => <id />}',
    ],
  ])('keeps the name of %s', (_label, literal, inlined) => {
    expect(
      repairCall(`(id: string): Story => (${literal})`, "badgeStory('x')")
    ).toContain(`meta.story(${inlined})`);
  });

  test.each([
    ['a string tag', 'Tag', "'div'"],
    ['a lowercase component', 'Tag', 'icon'],
    ['a call', 'Tag', 'styled()'],
    ['a member root given as a string', 'icons.Star', "'x'"],
  ])('leaves the story alone for %s', (_label, tag, argument) => {
    const [parameter] = tag.split('.');
    const source = repairCall(
      `(${parameter}: any): Story => ({render: () => <${tag}></${tag}>})`,
      `badgeStory(${argument})`
    );

    expect(source).toContain(`badgeStory(${argument})`);
  });

  test.each(['StarIcon', 'icons.star'])(
    'inlines the component %s into its tag',
    (argument) => {
      expect(
        repairCall(
          '(Tag: any): Story => ({render: () => <Tag></Tag>})',
          `badgeStory(${argument})`
        )
      ).toContain(`meta.story({render: () => <${argument}></${argument}>})`);
    }
  );
});

describe('repairStoryFile inlining an argument that must be evaluated once', () => {
  const twice =
    '(value: unknown): Story => ({args: {value}, play: () => use(value)})';

  test.each([
    'fn()',
    'new Date()',
    '{row: 1}',
    '[1]',
    '() => 1',
    'function () {}',
    '`a ${fn()}`',
    'rows[next()]',
    '/a/g',
  ])('leaves the story alone for %s read twice', (argument) => {
    expect(repairCall(twice, `badgeStory(${argument})`)).toContain(
      `badgeStory(${argument})`
    );
  });

  test('leaves the story alone for such a default read twice', () => {
    expect(
      repairCall(
        '(value = fn()): Story => ({args: {value}, play: () => use(value)})',
        'badgeStory()'
      )
    ).toContain('badgeStory()');
  });

  test.each([
    [
      'is read in a function',
      '(value: unknown): Story => ({play: () => use(value)})',
    ],
    ['is never read', '(value: unknown): Story => ({args: {}})'],
  ])('leaves the story alone when a call %s', (_label, factory) => {
    expect(repairCall(factory, 'badgeStory(fn())')).toContain(
      'badgeStory(fn())'
    );
  });

  test('inlines a call read once as the story is built', () => {
    expect(
      repairCall(
        '(value: unknown): Story => ({args: {value}})',
        'badgeStory(fn())'
      )
    ).toContain('meta.story({args: {value: fn()}})');
  });

  test.each(["'a'", '-1', 'true', 'null', 'TONE', 'tones.info', 'tones[0]'])(
    'inlines %s into every read',
    (argument) => {
      expect(repairCall(twice, `badgeStory(${argument})`)).not.toContain(
        'badgeStory'
      );
    }
  );
});

describe('repairStoryFile inlining a number that a member is read from', () => {
  test.each([
    ['count.toString()', '(3).toString()'],
    ['count?.toFixed()', '(3)?.toFixed()'],
  ])('parenthesizes it in %s', (read, inlined) => {
    expect(
      repairCall(
        `(count: number): Story => ({args: {label: ${read}}})`,
        'badgeStory(3)'
      )
    ).toContain(`{label: ${inlined}}`);
  });
});

describe('repairStoryFile inlining a read that may not run', () => {
  test.each([
    ['a ternary branch', 'flag ? value : 1'],
    ['the right of &&', 'flag && value'],
    ['the right of ||', 'flag || value'],
    ['the right of ??', 'flag ?? value'],
    ['an optional call', 'flag?.(value)'],
    ['a logical assignment', '(seen ||= value)'],
  ])('leaves a call read in %s alone', (_label, read) => {
    expect(
      repairCall(
        `(value: unknown): Story => ({args: {x: ${read}}})`,
        'badgeStory(fn())'
      )
    ).toContain('badgeStory(fn())');
  });

  test('inlines a call read in the condition', () => {
    expect(
      repairCall(
        '(value: unknown): Story => ({args: {x: value ? 1 : 2}})',
        'badgeStory(fn())'
      )
    ).toContain('{x: (fn()) ? 1 : 2}');
  });
});

describe('repairStoryFile inlining a factory that uses a parameter in a type, label or tagged template', () => {
  test.each([
    ['a type member', '{play: (row: {id: string; id(): void}) => row}'],
    ['a label', '{play: () => { id: for (;;) { break id; } }}'],
    ['a type', '{play: (row: unknown) => row as id}'],
  ])('keeps the name of %s', (_label, literal) => {
    expect(
      repairCall(`(id: string): Story => (${literal})`, 'badgeStory(TONE)')
    ).toContain(`meta.story(${literal})`);
  });

  test('keeps the parts of a tagged template apart', () => {
    expect(
      repairCall(
        '(tone: string): Story => ({args: {css: css`a ${tone}`}})',
        "badgeStory('red')"
      )
    ).toContain("{css: css`a ${'red'}`}");
  });
});

describe('repairStoryFile inlining a call with an extra argument', () => {
  test('leaves the story alone when that argument does something', () => {
    expect(
      repairCall(
        '(id: string): Story => ({args: {id}})',
        "badgeStory('x', register())"
      )
    ).toContain("badgeStory('x', register())");
  });
});
