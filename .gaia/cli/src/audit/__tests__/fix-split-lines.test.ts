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

  test('a shell function moves behind a source line, and a case arm added is code', () => {
    const before = '#!/usr/bin/env bash\nhelp() {\n  echo hi\n}\nhelp\n';
    const after =
      '#!/usr/bin/env bash\n. "${BASH_SOURCE[0]%/*}/big-lib.sh"\nhelp\n';
    const library = '# Private to big.sh.\nhelp() {\n  echo hi\n}\n';
    const split = (moved: string) =>
      splitProblem(
        [
          {after, before, file: SCRIPT},
          {after: moved, before: undefined, file: LIBRARY},
        ],
        [SCRIPT]
      );

    expect(split(library)).toBeUndefined();
    expect(split(`${library}*) exit 0 ;;\n`)).toContain('gained a line: *)');
  });
});
