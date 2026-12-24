/** The files, fixer calls and line-limit round the split tests script. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {newlineCount} from '../../fitness/rules/authoring-helpers.js';
import type {ProcessResult} from '../../util/run-process.js';
import {ok} from './fake-effects.js';
import type {RoundAnswers} from './fix-round-repo.js';
import {writeResult} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {write} from './gate-manifest-repo.js';

export const FILE = 'app/a.ts';

export const PARTS = 'app/a-parts.ts';

// Sorts before `PARTS`, so git lists it first of the two.
const MORE_PARTS = 'app/a-more.ts';

const STRAY_PARTS = 'lib/a-parts.ts';

export const constants = (from: number, to: number): string =>
  Array.from(
    {length: to - from},
    (_, index) => `const value${from + index} = ${from + index};\n`
  ).join('');

export const lineCountOf = (root: string, file: string): number => {
  try {
    return newlineCount(readFileSync(path.join(root, file), 'utf8'));
  } catch {
    return 0;
  }
};

export const failing = (output: string): ProcessResult => ({
  exitCode: 1,
  stderr: '',
  stdout: output,
});

export const SECURITY_TEST = 'app/a.test.ts';

export const SECURITY_PARTS = 'app/a.test-parts.ts';

export const SCRIPT = 'app/a.sh';

export const SHELL_TEST = 'app/a.bats';

// The runner's report on each file over the limit, in its own output shape.
export const lineLimitRound = (root: string): ProcessResult => {
  const over = [
    FILE,
    PARTS,
    SECURITY_TEST,
    SECURITY_PARTS,
    SCRIPT,
    SHELL_TEST,
  ].filter((file) => lineCountOf(root, file) > 400);

  return over.length === 0 ?
      ok('PASS  line-limit (0s)\n')
    : failing(
        [
          'PASS  shell-lint (1s)',
          'FAIL  line-limit (0s)',
          ...over.map(
            (file) =>
              `  ${file}:1 authoring.harness.growth: The file grew from 260 to 404 lines`
          ),
          '  audited-head re-run on abc1234: 0s, did not reproduce these',
          '  reproduce: ./.gaia/cli/gaia fitness check --base abc',
          'PASS  01-files-present (1s)',
          '',
        ].join('\n')
      );
};

/** The line-limit round, with a lint finding on `linted` beside it the first time. */
export const lintThenLineLimitRound = (
  linted: string
): ((root: string) => ProcessResult) => {
  let rounds = 0;

  return (root) => {
    const round = lineLimitRound(root);

    rounds += 1;

    return rounds === 1 ?
        {
          ...round,
          stdout: `FAIL  shell-lint (1s)\n  ${linted}:3: a finding\n${round.stdout}VERDICT  fail: 2 check(s) failed\n`,
        }
      : round;
  };
};

/** A fixer call that writes `files`, declares every one the fix changed so far, and may report its split blocked. */
export const edits =
  (
    root: string,
    files: Record<string, string>,
    splitBlocked?: string
  ): ScriptedCall =>
  (spec) => {
    for (const [file, text] of Object.entries(files)) write(root, file, text);
    writeResult(
      spec.prompt,
      [FILE, PARTS, MORE_PARTS, STRAY_PARTS, SCRIPT].filter(
        (file) => lineCountOf(root, file) > 0
      ),
      {splitBlocked}
    );

    return undefined;
  };

export const GROWN = {[FILE]: constants(0, 404)};

export const SPLIT = {
  [FILE]: `import {value0} from './a-parts.js';\n${constants(100, 404)}`,
  [PARTS]: `${constants(0, 100)}export {value0};\n`,
};

// The same move into two new files.
const SPLIT_IN_TWO = {
  [FILE]: `import {value0} from './a-parts.js';\nimport {value50} from './a-more.js';\n${constants(100, 404)}`,
  [MORE_PARTS]: `${constants(50, 100)}export {value50};\n`,
  [PARTS]: `${constants(0, 50)}export {value0};\n`,
};

/** A split the driver drops, and the reason the finding keeps. */
type DroppedSplit = RoundAnswers & {
  name: string;
  reason: string;
  split: Record<string, string>;
  splitBlocked?: string;
};

export const DROPPED_SPLITS: DroppedSplit[] = [
  {
    isAttended: true,
    name: 'moves protected code into an unprotected file',
    protectedPaths: [FILE],
    reason: 'its split of a protected file made a file that is not protected',
    split: SPLIT,
  },
  {
    isAttended: true,
    name: 'moves protected code into a protected file and an unprotected one',
    protectedPaths: [FILE, MORE_PARTS],
    reason: 'its split of a protected file made a file that is not protected',
    split: SPLIT_IN_TWO,
  },
  {
    isAttended: true,
    isProtectedSetUnread: true,
    name: 'cannot be checked against the protected set',
    reason: 'its split of a protected file made a file that is not protected',
    split: SPLIT,
  },
  {
    name: 'would need its own release exclude line',
    reason: 'its split needs a release exclude line the fixer may not add',
    releaseExclude: `# maintainer only\n${FILE}\n`,
    split: SPLIT,
  },
  {
    name: 'changes a moved line',
    reason: 'its split was not a pure move into a new file',
    split: {
      ...SPLIT,
      [PARTS]: SPLIT[PARTS].replace('value7 = 7', 'value7 = 8'),
    },
  },
  {
    name: 'trims lines instead',
    reason: 'its split was not a pure move into a new file',
    split: {[FILE]: constants(0, 399)},
  },
  {
    name: 'leaves the new file over the limit',
    reason: 'its split left a file over it',
    split: {[FILE]: constants(402, 404), [PARTS]: constants(0, 402)},
  },
  {
    name: 'makes a file the fixer may not change',
    protectedPaths: [PARTS],
    reason: 'its split needs a path the fixer may not change',
    split: SPLIT,
  },
  {
    name: 'makes a file no specialist audit was offered for',
    reason: 'its split needs a path the fixer may not change',
    split: SPLIT,
    unofferedPaths: [PARTS],
  },
  {
    name: 'makes a file the fix verifier refuses as an enforcement path',
    reason: 'its split needs a path the fixer may not change',
    split: SPLIT,
    verifierErrors: (root) =>
      lineCountOf(root, PARTS) === 0 ?
        []
      : [{detail: PARTS, kind: 'enforcement-path'}],
  },
  {
    name: 'has an enforcement path refused after more errors than the abandon message keeps',
    reason: 'its split needs a path the fixer may not change',
    split: SPLIT,
    verifierErrors: (root) =>
      lineCountOf(root, PARTS) === 0 ?
        []
      : [
          ...['b', 'c', 'd'].map((name) => ({
            detail: `app/${name}.ts`,
            kind: 'undeclared-path',
          })),
          {detail: PARTS, kind: 'enforcement-path'},
        ],
  },
  {
    name: 'puts the new file in another folder',
    reason: 'its split put a new file away from the file it came from',
    split: {
      [FILE]: SPLIT[FILE].replace('./a-parts.js', '../lib/a-parts.js'),
      [STRAY_PARTS]: SPLIT[PARTS],
    },
  },
  {
    name: 'takes an assertion out of a test file',
    reason: 'its split took a test or an assertion out of a test file',
    split: SPLIT,
    // Only the check that exempts no file sees the loss.
    verifierErrors: (_root, argv) =>
      argv.includes('--writer-snapshot') ?
        [{detail: FILE, kind: 'assertion-removed'}]
      : [],
  },
  {
    name: 'cannot be checked for a lost test',
    reason: 'the check for a lost test could not run on its split',
    split: SPLIT,
    verifierErrors: (_root, argv) =>
      argv.includes('--writer-snapshot') ?
        [{detail: 'cannot record the working tree', kind: 'bad-input'}]
      : [],
  },
  {
    name: 'finds no name it may give a new file',
    reason:
      'protected or forbidden paths leave its split no name for a new file',
    split: {},
    splitBlocked: 'every name beside it is protected',
  },
  {
    name: 'finds no name for one file after splitting another',
    reason:
      'protected or forbidden paths leave its split no name for a new file',
    split: SPLIT,
    splitBlocked: 'every name beside the other file is protected',
  },
];

/** A fixer call that grows nothing and declares each access behavior. */
export const writesAccessBehavior =
  (root: string, behaviors = ['only owners read']): ScriptedCall =>
  (spec) => {
    write(root, FILE, constants(0, 10));
    writeResult(spec.prompt, [FILE], {
      securityBehaviors: behaviors.map((behavior) => ({
        behavior,
        kind: 'access',
      })),
    });

    return undefined;
  };

/** A security writer call that writes `file` and reports it. */
export const writesTest =
  (root: string, file: string, text: string): ScriptedCall =>
  (spec) => {
    const report =
      spec.prompt
        .split(/\s+/)
        .find((word) => /security-\d+\.json/.test(word))
        ?.replace(/\.json.*/, '.json') ?? '';

    write(root, file, text);
    write(
      root,
      path.relative(root, report),
      JSON.stringify([{file, status: 'written', title: 'denies'}])
    );

    return undefined;
  };

/** A security writer call whose own test is over the limit. */
export const writesSecurityTest = (root: string): ScriptedCall =>
  writesTest(root, SECURITY_TEST, constants(0, 404));

/** A fixer call that splits the writer's test. */
export const splitsSecurityTest =
  (root: string): ScriptedCall =>
  (spec) => {
    write(
      root,
      SECURITY_TEST,
      `import {value0} from './a.test-parts.js';\n${constants(100, 404)}`
    );
    write(root, SECURITY_PARTS, `${constants(0, 100)}export {value0};\n`);
    writeResult(spec.prompt, [FILE, SECURITY_TEST, SECURITY_PARTS]);

    return undefined;
  };
