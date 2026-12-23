/** The files, fixer calls and line-limit round the split tests script. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {newlineCount} from '../../fitness/rules/authoring-helpers.js';
import type {ProcessResult} from '../../util/run-process.js';
import {ok} from './fake-effects.js';
import {writeResult} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {write} from './gate-manifest-repo.js';

export const FILE = 'app/a.ts';

export const PARTS = 'app/a-parts.ts';

// Sorts before `PARTS`, so git lists it first of the two.
export const MORE_PARTS = 'app/a-more.ts';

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

export const SCRIPT_PARTS = 'app/a-parts.sh';

// The runner's report on each file over the limit, in its own output shape.
export const lineLimitRound = (root: string): ProcessResult => {
  const over = [
    FILE,
    PARTS,
    SECURITY_TEST,
    SECURITY_PARTS,
    SCRIPT,
    SCRIPT_PARTS,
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
      [FILE, PARTS, MORE_PARTS, SCRIPT, SCRIPT_PARTS].filter(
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
export const SPLIT_IN_TWO = {
  [FILE]: `import {value0} from './a-parts.js';\nimport {value50} from './a-more.js';\n${constants(100, 404)}`,
  [MORE_PARTS]: `${constants(50, 100)}export {value50};\n`,
  [PARTS]: `${constants(0, 50)}export {value0};\n`,
};

/** A fixer call that grows nothing and declares one access behavior. */
export const writesAccessBehavior =
  (root: string): ScriptedCall =>
  (spec) => {
    write(root, FILE, constants(0, 10));
    writeResult(spec.prompt, [FILE], {
      securityBehaviors: [{behavior: 'only owners read', kind: 'access'}],
    });

    return undefined;
  };

/** A security writer call whose own test is over the limit. */
export const writesSecurityTest =
  (root: string): ScriptedCall =>
  (spec) => {
    const report =
      spec.prompt
        .split(/\s+/)
        .find((word) => word.includes('security-1.json'))
        ?.replace(/security-1\.json.*/, 'security-1.json') ?? '';

    write(root, SECURITY_TEST, constants(0, 404));
    write(
      root,
      path.relative(root, report),
      JSON.stringify([
        {file: SECURITY_TEST, status: 'written', title: 'denies'},
      ])
    );

    return undefined;
  };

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
