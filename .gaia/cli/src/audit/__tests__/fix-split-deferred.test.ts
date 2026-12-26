import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {isMarkedExempt} from '../../util/length-exemption.js';
import {answersManifest, fixRound} from './fix-round-repo.js';
import {
  constants,
  edits,
  FILE,
  GROWN,
  lineLimitRound,
  lintThenLineLimitRound,
  PARTS,
  SCRIPT,
  SECURITY_PARTS,
  SECURITY_TEST,
  SHELL_TEST,
  SPLIT,
  splitsSecurityTest,
  textOf,
  writesAccessBehavior,
  writesSecurityTest,
  writesTest,
} from './fix-split-round.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-split-deferred-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

/** The log a gate repair's prompt names. */
const sentLog = (spec: undefined | {prompt: string}): string =>
  readFileSync(
    /The log is (\S+?);/.exec(spec?.prompt ?? '')?.[1] ?? '',
    'utf8'
  );

describe(
  'a round that fails the line limit and another check',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('has the other failure repaired first, by a fixer that is not shown the length, then the split', async () => {
      const {gateLog, outcome, specs} = await fixRound(scratch, FILE, {
        harness: lintThenLineLimitRound(SCRIPT),
        steps: (root) => [
          edits(root, GROWN),
          edits(root, {}),
          edits(root, SPLIT),
          answersManifest(root, PARTS, [FILE, PARTS]),
        ],
      });

      expect(specs[1]?.prompt).toContain('failed at its verify-harness step');
      expect(sentLog(specs[1])).toContain(`${SCRIPT}:3: a finding`);
      expect(sentLog(specs[1])).toContain('PASS  01-files-present');
      expect(sentLog(specs[1])).not.toMatch(/line-limit|VERDICT|app\/a\.ts/);
      expect(gateLog(1)).toContain('FAIL  line-limit');
      expect(specs[2]?.prompt).toContain('failed at its line-limit step');
      expect(sentLog(specs[2])).toContain('FAIL  line-limit');
      expect(outcome.isCommitted).toBe(true);
    });

    test('has a security writer repair its own failure without being shown the length', async () => {
      const {outcome, specs} = await fixRound(scratch, FILE, {
        harness: lintThenLineLimitRound(SECURITY_TEST),
        steps: (root) => [
          writesAccessBehavior(root),
          writesSecurityTest(root),
          answersManifest(root, SECURITY_TEST, [FILE, SECURITY_TEST]),
          () => undefined,
          splitsSecurityTest(root),
          answersManifest(root, SECURITY_PARTS, [
            FILE,
            SECURITY_TEST,
            SECURITY_PARTS,
          ]),
        ],
      });

      expect(specs[3]?.prompt).toContain('a test you wrote');
      expect(sentLog(specs[3])).toContain(`${SECURITY_TEST}:3: a finding`);
      expect(sentLog(specs[3])).not.toMatch(/line-limit|VERDICT/);
      expect(specs[4]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.isCommitted).toBe(true);
    });

    test('leaves the length of a file that is never split out of what the fixer is shown', async () => {
      const {outcome, root, specs} = await fixRound(scratch, SCRIPT, {
        harness: lintThenLineLimitRound(FILE),
        steps: (repositoryRoot) => [
          edits(repositoryRoot, {[SCRIPT]: 'echo a\n'.repeat(404)}),
          answersManifest(repositoryRoot, SCRIPT, [SCRIPT]),
          edits(repositoryRoot, {}),
        ],
      });

      expect(specs[2]?.prompt).toContain('failed at its verify-harness step');
      expect(sentLog(specs[2])).toContain(`${FILE}:3: a finding`);
      expect(sentLog(specs[2])).not.toMatch(/line-limit|VERDICT/);
      expect(outcome.isCommitted).toBe(true);
      expect(isMarkedExempt(textOf(root, SCRIPT))).toBe(true);
    });

    test('calls only the writer whose test fails lint, not one whose test is too long', async () => {
      const {outcome, root, specs} = await fixRound(scratch, FILE, {
        harness: lintThenLineLimitRound(SECURITY_TEST),
        steps: (repositoryRoot) => [
          writesAccessBehavior(repositoryRoot, [
            'only owners read',
            'no guest writes',
          ]),
          writesTest(repositoryRoot, SECURITY_TEST, constants(0, 10)),
          writesTest(repositoryRoot, SHELL_TEST, 'true\n'.repeat(404)),
          answersManifest(
            repositoryRoot,
            `${SECURITY_TEST} --ship ${SHELL_TEST}`,
            [FILE, SECURITY_TEST, SHELL_TEST]
          ),
          () => undefined,
        ],
      });

      expect(
        specs
          .filter(({prompt}) => prompt.includes('a test you wrote'))
          .map(({prompt}) => / step on (\S+),/.exec(prompt)?.[1])
      ).toEqual([SECURITY_TEST]);
      expect(outcome.isCommitted).toBe(true);
      expect(isMarkedExempt(textOf(root, SHELL_TEST))).toBe(true);
    });
  }
);

test(
  'a split that moves approved wording out of its file is undone alone, and the fix is committed',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  async () => {
    const sentence = 'The audit keeps every fix that it can prove.';
    const holding = (text: string): string =>
      text.replace('value0 = 0;', `value0 = '${sentence}';`);
    const {eventField, outcome, root} = await fixRound(scratch, FILE, {
      approved: `> ${sentence}\n`,
      harness: lineLimitRound,
      steps: (repositoryRoot) => {
        write(repositoryRoot, FILE, holding(constants(0, 10)));
        git(repositoryRoot, 'add', FILE);
        git(repositoryRoot, 'commit', '-qm', 'approved wording');

        return [
          edits(repositoryRoot, {[FILE]: holding(GROWN[FILE])}),
          edits(repositoryRoot, {
            [FILE]: SPLIT[FILE],
            [PARTS]: holding(SPLIT[PARTS]),
          }),
          answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
        ];
      },
    });

    expect(outcome.abandoned).toBeUndefined();
    expect(outcome.isCommitted).toBe(true);
    expect(eventField('fix-split-undone', 'reason')).toEqual([
      `the fix changed approved wording: "${sentence}"`,
    ]);
    expect(textOf(root, FILE)).toContain(sentence);
    expect(textOf(root, PARTS)).toBe('');
    expect(isMarkedExempt(textOf(root, FILE))).toBe(true);
  }
);

test(
  'the message that asks for a split does not say to leave lengths alone, after another file was exempted',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  async () => {
    const {outcome, specs} = await fixRound(scratch, FILE, {
      harness: lineLimitRound,
      steps: (root) => [
        edits(root, {...GROWN, [SCRIPT]: 'echo a\n'.repeat(404)}),
        answersManifest(root, SCRIPT, [FILE, SCRIPT]),
        edits(root, SPLIT),
        answersManifest(root, PARTS, [FILE, PARTS, SCRIPT]),
      ],
      target: {summary: `a defect reaching ${SCRIPT}`},
    });

    expect(specs[2]?.prompt).toContain('failed at its line-limit step');
    expect(specs[2]?.prompt).toContain('Leave every comment that names');
    expect(specs[2]?.prompt).not.toContain('do not shorten');
    expect(specs[3]?.prompt).toContain('do not shorten a file');
    expect(outcome.isCommitted).toBe(true);
  }
);
