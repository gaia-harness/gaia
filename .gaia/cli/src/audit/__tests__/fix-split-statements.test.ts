import {describe, expect, test} from 'vitest';
import {loadTypescript} from '../../util/load-typescript.js';
import type {SplitChange} from '../fix-split-statements.js';
import {splitProblem as problemFrom} from '../fix-split-statements.js';

const TYPESCRIPT = loadTypescript(import.meta.dirname);

const splitProblem = (
  changes: readonly SplitChange[],
  overLimit: readonly string[]
): string | undefined => problemFrom(changes, overLimit, TYPESCRIPT);

const BIG = '.gaia/cli/src/example/big.ts';
const SMALL = '.gaia/cli/src/example/big-parts.ts';

const BEFORE = `import {
  first,
  second,
} from './numbers.js';

const helper = (): number => second;

// Adds the two.
export const total = (): number => first + helper();
`;

const AFTER = `import {helper} from './big-parts.js';
import {first} from './numbers.js';

export {other} from './big-parts.js';

// Adds the two.
export const total = (): number => first + helper();
`;

const MOVED = `/**
 * Parts of the total.
 */
import {second} from './numbers.js';

export const helper = (): number => second;
`;

const problemOf = (after: string, moved: string | undefined) =>
  splitProblem(
    [
      {after, before: BEFORE, file: BIG},
      ...(moved === undefined ?
        []
      : [{after: moved, before: undefined, file: SMALL}]),
    ],
    [BIG]
  );

describe('splitProblem', () => {
  test('a module one split file drops is lost though another split file imports it', () => {
    const other = '.gaia/cli/src/example/other.ts';
    const text = "import './register.js';\nconst a = 1;\nconst b = 2;\n";

    expect(
      splitProblem(
        [
          {after: 'const a = 1;\n', before: text, file: BIG},
          {
            after: "import './register.js';\nconst a = 1;\n",
            before: text,
            file: other,
          },
          {
            after: 'const b = 2;\nconst b = 2;\n',
            before: undefined,
            file: SMALL,
          },
        ],
        [BIG, other]
      )
    ).toContain('an import was lost: ./register.js');
  });

  test("another split file's new file does not keep a module this one drops", () => {
    const other = '.gaia/cli/src/example/other.ts';
    const registers = "import './register.js';\n";

    expect(
      splitProblem(
        [
          {
            after: 'const a = 1;\n',
            before: `${registers}const a = 1;\nconst b = 2;\n`,
            file: BIG,
          },
          {
            after: 'const c = 3;\n',
            before: `${registers}const c = 3;\nconst d = 4;\n`,
            file: other,
          },
          {after: 'const b = 2;\n', before: undefined, file: SMALL},
          {
            after: `${registers}const d = 4;\n`,
            before: undefined,
            file: '.gaia/cli/src/example/other-parts.ts',
          },
        ],
        [BIG, other]
      )
    ).toContain('an import was lost: ./register.js');
  });

  test('a re-export inside a template literal is compared as fixture text', () => {
    const fixture =
      "export const AFTER = `export {other} from './big-parts.js';\nconst a = 1;\n`;\n";
    const wrapped = fixture.replace('`export', '`\nexport');
    const before = `${wrapped}export const b = 2;\n`;
    const split = (moved: string) =>
      splitProblem(
        [
          {
            after: "export {AFTER} from './big-parts.js';\nconst b = 2;\n",
            before,
            file: BIG,
          },
          {after: moved, before: undefined, file: SMALL},
        ],
        [BIG]
      );

    expect(split(wrapped)).toBeUndefined();
    expect(
      split(wrapped.replace("export {other} from './big-parts.js';\n", ''))
    ).toContain('a line was lost or changed: const AFTER');
  });

  test('a declaration moved with its imports, exported and re-exported, is a pure move', () => {
    expect(problemOf(AFTER, MOVED)).toBeUndefined();
  });

  test('a moved line may be exported by a list instead', () => {
    expect(
      problemOf(
        AFTER,
        "import {second} from './numbers.js';\nconst helper = (): number => second;\nexport {helper};\n"
      )
    ).toBeUndefined();
  });

  test.each([
    {
      after: AFTER,
      moved: MOVED.replace('=> second', '=> second + 1'),
      name: 'a moved line rewritten',
      problem: 'a line was lost or changed: const helper',
    },
    {
      after: AFTER.replace('// Adds the two.\n', ''),
      moved: MOVED,
      name: 'a line lost',
      problem: 'a line was lost or changed: // Adds the two.',
    },
    {
      after: AFTER,
      moved: `${MOVED}export const extra = 1;\n`,
      name: 'code added to the new file',
      problem: `${SMALL} gained a line: const extra = 1;`,
    },
    {
      after: `${AFTER}void total();\n`,
      moved: MOVED,
      name: 'code added to the split file',
      problem: `${BIG} gained a line: void total();`,
    },
    {
      after: `${AFTER}/* x */ process.exit(1);\n`,
      moved: MOVED,
      name: 'code added behind a block comment',
      problem: `${BIG} gained a line: /* x */ process.exit(1);`,
    },
    {
      after: `${AFTER.replace('export const total', '/*\nexport const total')}*/\n`,
      moved: MOVED,
      name: 'kept code commented out',
      problem: 'a line was lost or changed: const total',
    },
    {
      after: AFTER.replace("import {first} from './numbers.js';\n", ''),
      moved: MOVED.replace('./numbers.js', './other-numbers.js'),
      name: 'an import dropped',
      problem: 'an import was lost: ./numbers.js',
    },
    {
      after: AFTER,
      moved: undefined,
      name: 'lines cut with no new file',
      problem: 'no new file was made',
    },
  ])('$name is refused', ({after, moved, problem}) => {
    expect(problemOf(after, moved)).toContain(problem);
  });

  test('a change to a file that was not over the limit is refused', () => {
    expect(
      splitProblem(
        [
          {after: AFTER, before: BEFORE, file: BIG},
          {after: MOVED, before: undefined, file: SMALL},
          {after: 'let b;\n', before: 'let a;\n', file: 'src/importer.ts'},
        ],
        [BIG]
      )
    ).toContain('src/importer.ts');
  });

  test.each(['.gaia/scripts/big.sh', '.gaia/scripts/big.mjs'])(
    'a move into %s is refused',
    (file) => {
      expect(
        splitProblem(
          [
            {after: AFTER, before: BEFORE, file: BIG},
            {after: MOVED, before: undefined, file},
          ],
          [BIG]
        )
      ).toBe(`the split changed ${file}, which is not TypeScript`);
    }
  );

  /** The problem with moving `moved` out of a file that holds it and `kept`, whose new text is `after`. */
  const moving = (moved: string, kept: string, after = kept) =>
    splitProblem(
      [
        {after, before: `${moved}${kept}`, file: BIG},
        {after: moved, before: undefined, file: SMALL},
      ],
      [BIG]
    );

  test('statements that stay in another order are refused', () => {
    expect(
      moving('const a = 1;\n', 'start();\nstop();\n', 'stop();\nstart();\n')
    ).toBe(`the statements left in ${BIG} changed order`);
  });

  test.each([
    "register('a');\n",
    'const a = load();\n',
    'const a = other;\n',
    'const a = settings.limit;\n',
    'const a = [...others];\n',
    'const a = {[key]: 1};\n',
    'const a = new Client();\n',
    'const {a} = {a: 1};\n',
    'if (isDebug) trace();\n',
    'export default load();\n',
    'class A extends Base {}\nclass Base {}\n',
    'class A {\n  static size = measure();\n}\n',
    'class A {\n  static {\n    register(A);\n  }\n}\n',
    'class A {\n  @logged run() {}\n}\n',
    'class Set {}\nconst a = new Set();\n',
  ])('a moved statement whose run order can matter is refused: %s', (moved) => {
    expect(moving(moved, 'start();\n')).toContain(
      'a moved statement may depend on when it runs'
    );
  });

  test.each([
    'const a = {b: [1, -2], c: `x${1}`, d() {}} as const;\n',
    'const a = new Set([1, 2]);\n',
    'const a = async () => load();\n',
    'let a: number | undefined;\n',
    'enum A {\n  b = 1,\n  c,\n}\n',
    'class A extends Error {\n  static size = 1;\n  run = load();\n}\n',
    'function a() {\n  register();\n}\n',
    'declare const a: number;\n',
  ])('a moved statement that runs nothing is accepted: %s', (moved) => {
    expect(moving(moved, 'start();\n')).toBeUndefined();
  });

  test('a constant may move together with the constant it reads', () => {
    expect(
      moving('const max = 5;\nconst limits = {max: max};\n', 'start();\n')
    ).toBeUndefined();
  });

  test('a shorthand property may read a constant that moves with it', () => {
    expect(
      moving('const max = 5;\nconst limits = {max};\n', 'start();\n')
    ).toBeUndefined();
  });

  test('a constant may name a function that moves with it, wherever it stands', () => {
    expect(
      moving(
        'const handlers = {a: handleA};\nfunction handleA() {}\n',
        'start();\n'
      )
    ).toBeUndefined();
  });

  test.each([
    'const b = new Set(a);\n',
    'const b = new Map(a);\n',
    'const b = new Map([a]);\n',
    'const b = `${a}`;\n',
    "const b = a + '';\n",
    'const b = !a;\n',
    'const b = a ? 1 : 2;\n',
    'enum B {\n  c = a,\n}\n',
  ])(
    'a moved statement that reads what a moved constant holds is refused: %s',
    (reader) => {
      expect(moving(`const a = ['x'];\n${reader}`, 'start();\n')).toContain(
        'a moved statement may depend on when it runs'
      );
    }
  );

  test.each([
    'const b = a;\n',
    'const b = [a];\n',
    'const b = new Set([a]);\n',
    'const b = new Map([[a, a]]);\n',
  ])(
    'a moved statement that only stores a moved constant is accepted: %s',
    (holder) => {
      expect(
        moving(`const a = ['x'];\n${holder}`, 'start();\n')
      ).toBeUndefined();
    }
  );

  test('a moved statement may read a moved constant that holds a primitive', () => {
    expect(
      moving(
        "const a = 'x';\nconst b = new Set(a);\nconst c = `${a}` + a;\n",
        'start();\n'
      )
    ).toBeUndefined();
  });

  test('a constant that reads one left behind is refused', () => {
    expect(
      moving('const limits = {max: max};\n', 'const max = 5;\nstart();\n')
    ).toContain('a moved statement may depend on when it runs');
  });

  test.each([
    '/* eslint-disable max-lines -- cohesive module */\n',
    '// eslint-disable-next-line max-lines\n',
    '/* eslint max-lines: off */\n',
    '// gaia-line-limit: exempt until this file is split\n',
  ])(
    'a split that adds a comment switching a check off is refused: %s',
    (added) => {
      expect(problemOf(`${added}${AFTER}`, MOVED)).toContain(
        'a comment that switches a check off was added'
      );
    }
  );

  test('an import put ahead of one that runs for its effect is refused', () => {
    const effect = "import './register.js';\n";

    expect(
      splitProblem(
        [
          {
            after: `import {a} from './big-parts.js';\n${effect}start(a);\n`,
            before: `${effect}const a = 1;\nstart(a);\n`,
            file: BIG,
          },
          {after: 'export const a = 1;\n', before: undefined, file: SMALL},
        ],
        [BIG]
      )
    ).toBe(`the imports ${BIG} runs for their effect changed order`);
  });

  test('nothing is accepted without a compiler', () => {
    expect(
      problemFrom(
        [
          {after: AFTER, before: BEFORE, file: BIG},
          {after: MOVED, before: undefined, file: SMALL},
        ],
        [BIG],
        undefined
      )
    ).toBe('the TypeScript compiler could not be loaded');
  });
});
