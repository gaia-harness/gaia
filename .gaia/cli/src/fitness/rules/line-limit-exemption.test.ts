import {describe, expect, test} from 'vitest';
import {withExemption} from '../../util/length-exemption.js';
import type {LengthLimit} from '../../util/length-exemption.js';
import {registerScratchProjects} from '../check-support.js';
import {runCheck} from '../check.js';
import {filler} from './authoring.fixtures.js';
import {
  maintainerChange,
  SCRIPT_PATH,
  TEST_PATH,
} from './line-limit.fixtures.js';
import {LINE_LIMIT_RULES} from './line-limit.js';

const SOURCE_PATH = '.gaia/cli/src/example/index.ts';

const EXEMPT = 'authoring.harness.exempt';

const createProject = registerScratchProjects();

/** What the rules report for `file` going from `before`, or from absent, to `after`. */
const report = (
  file: string,
  before: string | undefined,
  after: string
): string[] => {
  const scratch = createProject({
    ...maintainerChange(before === undefined ? {} : {[file]: before}, {
      [file]: after,
    }),
    git: true,
  });

  return runCheck({
    base: scratch.base,
    catalog: LINE_LIMIT_RULES,
    env: scratch.env,
    root: scratch.root,
    scope: 'all',
  }).findings.map(
    (finding) => `${finding.severity} ${finding.rule_id} ${finding.message}`
  );
};

const exempt = (file: string, lines: number, limit: LengthLimit): string =>
  withExemption(filler(lines), file, limit);

describe('the exemption comments', () => {
  test.each([
    {before: undefined, file: SCRIPT_PATH, name: 'a new script'},
    {before: 400, file: SCRIPT_PATH, name: 'a script grown past a quarter'},
    {before: 400, file: SOURCE_PATH, name: 'a grown TypeScript file'},
  ])('$name that is marked only warns', ({before, file}) => {
    const base = before === undefined ? undefined : filler(before);

    expect(report(file, base, exempt(file, 600, 'harness'))).toEqual([
      `warning ${EXEMPT} The file is 600 lines, over the 400 line limit for a harness code file, and a comment exempts it until it is split.`,
    ]);
    expect(report(file, base, filler(600))).toEqual([
      expect.stringMatching(/^error /),
    ]);
  });

  test('a marked test file warns under an id of its own', () => {
    expect(
      report(TEST_PATH, undefined, exempt(TEST_PATH, 600, 'harness'))
    ).toEqual([
      expect.stringMatching(/^warning authoring\.harness\.tests\.exempt /),
    ]);
  });

  test('a test-support module newly exempt from ESLint, over the harness limit and grown a little, warns as exempt', () => {
    const fixtureModule = '.gaia/cli/src/example/x-fixture.ts';

    expect(
      report(fixtureModule, filler(385), exempt(fixtureModule, 410, 'lint'))
    ).toEqual([
      expect.stringMatching(/^warning authoring\.harness\.tests\.exempt /),
    ]);
  });

  test('a test file already exempt from ESLint that grows past the harness limit by a little warns as exempt', () => {
    const testModule = '.gaia/cli/src/example/index.test.ts';

    expect(
      report(
        testModule,
        exempt(testModule, 390, 'lint'),
        exempt(testModule, 420, 'lint')
      )
    ).toEqual([
      expect.stringMatching(/^warning authoring\.harness\.tests\.exempt /),
    ]);
  });

  test('the marker counts below a shebang', () => {
    const text = withExemption(
      `#!/usr/bin/env bash\n${filler(600)}`,
      SCRIPT_PATH,
      'harness'
    );

    expect(text.split('\n', 1)).toEqual(['#!/usr/bin/env bash']);
    expect(report(SCRIPT_PATH, undefined, text)).toEqual([
      expect.stringContaining(EXEMPT),
    ]);
  });

  test('a file that spells the marker further down is not exempt', () => {
    const text = `${filler(10)}${exempt(SOURCE_PATH, 600, 'harness')}`;

    expect(report(SOURCE_PATH, undefined, text)).toEqual([
      expect.stringMatching(/^error authoring\.harness\.new-file /),
    ]);
  });

  test('the ESLint exemption alone does not excuse the harness limit', () => {
    expect(
      report(SOURCE_PATH, filler(400), exempt(SOURCE_PATH, 600, 'lint'))
    ).toEqual([expect.stringMatching(/^error authoring\.harness\.growth /)]);
  });

  const kept = exempt(SOURCE_PATH, 390, 'lint');

  test.each([
    {before: filler(390), name: 'when the comment arrives'},
    {before: undefined, name: 'when it is new'},
    {before: exempt(SOURCE_PATH, 380, 'lint'), name: 'when it grows'},
    {before: kept, isQuiet: true, name: 'no more once neither happens'},
  ])(
    'a file kept over only the ESLint limit warns $name',
    ({before, isQuiet = false}) => {
      expect(report(SOURCE_PATH, before, kept)).toEqual(
        isQuiet ?
          []
        : [
            `warning ${EXEMPT} The file is over ESLint's max-lines limit, and a comment exempts it until it is split.`,
          ]
      );
    }
  );

  test('the ESLint exemption is reported when it arrives on a file over both limits that has not grown', () => {
    expect(
      report(SOURCE_PATH, filler(420), exempt(SOURCE_PATH, 420, 'lint'))
    ).toEqual([
      `warning ${EXEMPT} The file is 420 lines, over the 400 line limit for a harness code file and over ESLint's max-lines limit, and a comment exempts it from ESLint's until it is split.`,
    ]);
  });

  test("a max-lines disable with a person's own reason reports nothing", () => {
    const text = `/* eslint-disable max-lines -- one table, read as a whole */\n${filler(390)}`;

    expect(report(SOURCE_PATH, undefined, text)).toEqual([]);
  });

  test('neither comment counts toward the length it exempts', () => {
    expect(
      report(SOURCE_PATH, filler(400), exempt(SOURCE_PATH, 400, 'lint'))
    ).toEqual([expect.stringContaining("ESLint's max-lines")]);
  });

  test('a marker on a file back within the limit is reported', () => {
    expect(
      report(SCRIPT_PATH, filler(600), exempt(SCRIPT_PATH, 400, 'harness'))
    ).toEqual([
      'warning authoring.harness.stale-exemption The file is 400 lines, within the 400 line limit, and still holds the comment that exempts it.',
    ]);
  });
});
