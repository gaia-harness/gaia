import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {answersManifest, fixRound} from './fix-round-repo.js';
import {
  constants,
  edits,
  FILE,
  GROWN,
  lintThenLineLimitRound,
  PARTS,
  SCRIPT,
  SECURITY_PARTS,
  SECURITY_TEST,
  SHELL_TEST,
  SPLIT,
  splitsSecurityTest,
  writesAccessBehavior,
  writesSecurityTest,
  writesTest,
} from './fix-split-round.js';
import {REAL_CLI_TIMEOUT_MILLISECONDS, write} from './gate-manifest-repo.js';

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

    test('sends the fixer the whole log when the long file is of a kind that is never split', async () => {
      const {specs} = await fixRound(scratch, SCRIPT, {
        harness: lintThenLineLimitRound(FILE),
        steps: (root) => [
          edits(root, {[SCRIPT]: 'echo a\n'.repeat(404)}),
          answersManifest(root, SCRIPT, [SCRIPT]),
          edits(root, {[SCRIPT]: 'echo a\n'}),
        ],
      });

      expect(specs[2]?.prompt).toContain('failed at its verify-harness step');
      expect(sentLog(specs[2])).toContain('FAIL  line-limit');
      expect(sentLog(specs[2])).toContain(`${SCRIPT}:1 authoring.harness`);
    });

    test('calls both writers when one test fails lint and the other, never split, is too long', async () => {
      const {outcome, specs} = await fixRound(scratch, FILE, {
        harness: lintThenLineLimitRound(SECURITY_TEST),
        steps: (root) => [
          writesAccessBehavior(root, ['only owners read', 'no guest writes']),
          writesTest(root, SECURITY_TEST, constants(0, 10)),
          writesTest(root, SHELL_TEST, 'true\n'.repeat(404)),
          answersManifest(root, `${SECURITY_TEST} --ship ${SHELL_TEST}`, [
            FILE,
            SECURITY_TEST,
            SHELL_TEST,
          ]),
          () => undefined,
          () => {
            write(root, SHELL_TEST, 'true\n');

            return undefined;
          },
        ],
      });

      expect(
        specs
          .filter(({prompt}) => prompt.includes('a test you wrote'))
          .map(({prompt}) => / step on (\S+),/.exec(prompt)?.[1])
      ).toEqual([SECURITY_TEST, SHELL_TEST]);
      expect(outcome.isCommitted).toBe(true);
    });
  }
);
