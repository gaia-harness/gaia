import {describe, expect, test} from 'vitest';
import {splitProblem} from '../fix-split-lines.js';

const BIG = '.gaia/cli/src/example/big.ts';
const SMALL = '.gaia/cli/src/example/big-parts.ts';
const SCRIPT = '.gaia/scripts/big.sh';
const LIBRARY = '.gaia/scripts/big-lib.sh';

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
            file: LIBRARY.replace('.sh', '.ts'),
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
    ).toContain('a line was lost or changed: export {other}');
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

  test('a shell function moves behind a source line, while a command added or a source line lost is not a move', () => {
    const before =
      '#!/usr/bin/env bash\n. ./other-lib.sh\nhelp() {\n  echo hi\n}\nhelp\n';
    const after =
      '#!/usr/bin/env bash\n. ./other-lib.sh\n. "${BASH_SOURCE[0]%/*}/big-lib.sh" || exit 1\nhelp\n';
    const library = '# Private to big.sh.\nhelp() {\n  echo hi\n}\n';
    const split = (moved: string, kept = after) =>
      splitProblem(
        [
          {after: kept, before, file: SCRIPT},
          {after: moved, before: undefined, file: LIBRARY},
        ],
        [SCRIPT]
      );

    expect(split(library)).toBeUndefined();
    expect(split(`${library}*) exit 0 ;;\n`)).toContain('gained a line: *)');
    expect(split(`${library}. ./more.sh && help\n`)).toContain(
      'gained a line: . ./more.sh'
    );
    expect(split(library, after.replace('. ./other-lib.sh\n', ''))).toContain(
      'a line was lost or changed: . ./other-lib.sh'
    );
  });

  test('a shell split that never sources its new file, or calls into it first, is refused', () => {
    const before = 'help() {\n  echo hi\n}\nhelp\n';
    const library = 'help() {\n  echo hi\n}\n';
    const split = (kept: string) =>
      splitProblem(
        [
          {after: kept, before, file: SCRIPT},
          {after: library, before: undefined, file: LIBRARY},
        ],
        [SCRIPT]
      );

    expect(split('help\n')).toBe(`${LIBRARY} is never sourced or imported`);
    expect(split('help\n. "$dir/big-lib.sh"\n')).toBe(
      'help is called above the source line of its new file'
    );
    expect(split('. "$dir/big-lib.sh"\nhelp\n')).toBeUndefined();
  });

  test('a plain JavaScript split must import its new file', () => {
    const file = '.gaia/scripts/big.mjs';
    const moved = '.gaia/scripts/big-parts.mjs';
    const split = (kept: string) =>
      splitProblem(
        [
          {after: kept, before: 'const a = 1;\nconst b = 2;\n', file},
          {after: 'export const b = 2;\n', before: undefined, file: moved},
        ],
        [file]
      );

    expect(split('const a = 1;\n')).toBe(
      `${moved} is never sourced or imported`
    );
    expect(
      split("import {b} from './big-parts.mjs';\nconst a = 1;\n")
    ).toBeUndefined();
  });
});
