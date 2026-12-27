import {describe, expect, test} from 'vitest';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {
  isLintExempt,
  LINT_EXEMPTION,
  withExemption,
} from '../../util/length-exemption.js';
import type {ProcessResult} from '../../util/run-process.js';
import {ok} from './fake-effects.js';
import type {RoundAnswers} from './fix-round-repo.js';
import {answersManifest, committedFiles, fixRound} from './fix-round-repo.js';
import {
  constants,
  edits,
  failing,
  FILE,
  lineCountOf,
  PARTS,
  SPLIT,
  textOf,
} from './fix-split-round.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

const LIMIT = 300;

const temporaryDirectory = registerTemporaryDirectories('fix-length-lint-');

const tooLongMessage = {
  message: 'File has too many lines. Maximum allowed is 300.',
  ruleId: 'max-lines',
};

const messagesFor = (text: string, count: number) => {
  if (count > LIMIT) return isLintExempt(text) ? [] : [tooLongMessage];

  return isLintExempt(text) ?
      [
        {
          message:
            "Unused eslint-disable directive (no problems were reported from 'max-lines').",
          ruleId: null,
        },
      ]
    : [];
};

/** `pnpm` as the CLI's own lint answers it, `max-lines` and `others` its only findings. */
const cliLint =
  (
    others: (root: string) => {message: string; ruleId: string}[] = () => [],
    authored = 0,
    otherMembers: (
      root: string,
      args: readonly string[]
    ) => ProcessResult = () => ok()
  ): NonNullable<RoundAnswers['pnpm']> =>
  (root, args, input): ProcessResult => {
    // The author's own copy, read from stdin.
    if (input !== undefined) {
      return ok(
        JSON.stringify([
          {
            filePath: path.join(root, FILE),
            messages: authored > LIMIT ? [tooLongMessage] : [],
          },
        ])
      );
    }

    if (args.includes('--skip-member')) return otherMembers(root, args);

    if (!args.includes('lint')) return ok();

    const report = [FILE, PARTS].map((file) => ({
      filePath: path.join(root, file),
      messages: [
        ...messagesFor(textOf(root, file), lineCountOf(root, file)),
        ...(file === FILE ? others(root) : []),
      ],
    }));
    const found = report.flatMap(({filePath, messages}) =>
      messages.map(
        ({message, ruleId}) =>
          `${filePath}\n  1:1  error  ${message}  ${ruleId ?? ''}`
      )
    );

    if (found.length === 0) return ok();

    return failing(
      args.includes('json') ? JSON.stringify(report) : found.join('\n')
    );
  };

const WARNING = '// a lint warning\n';

/**
 * Stands in for the changed-files lint: a warning fails it only in a file
 * changed since `--base`. Without `--base` it reads every tracked file, where
 * the real script compares with the default branch.
 */
const lintsChangedFiles = (
  root: string,
  args: readonly string[]
): ProcessResult => {
  const at = args.indexOf('--base');
  const listed =
    at === -1 ?
      git(root, 'ls-files')
    : git(root, 'diff', '--name-only', args[at + 1] ?? '') +
      git(root, 'ls-files', '--others', '--exclude-standard');

  const isWarned = listed
    .split('\n')
    .some((file) => textOf(root, file).includes(WARNING));

  return isWarned ? failing('lint: Failed') : ok();
};

// Over ESLint's limit and within the harness one.
const LONG = {[FILE]: constants(0, 350)};

const SPLIT_LONG = {
  ...SPLIT,
  [FILE]: `import {value0} from './a-parts.js';\n${constants(100, 350)}`,
};

describe(
  "a fix that takes a file over ESLint's max-lines",
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('is split under the lower limit and committed with no comment', async () => {
      const {before, outcome, root, specs} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: cliLint(),
          steps: (repositoryRoot) => [
            edits(repositoryRoot, LONG),
            edits(repositoryRoot, SPLIT_LONG),
            answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
          ],
        }
      );

      expect(specs[1]?.prompt).toContain('failed at its line-limit step');
      expect(specs[1]?.prompt).toContain(`${FILE} is over ESLint's max-lines`);
      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toContain(PARTS);
      expect(textOf(root, FILE)).toBe(SPLIT_LONG[FILE]);
    });

    test('is kept with the ESLint exemption when the split is refused', async () => {
      const {before, outcome, root} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: cliLint(),
          steps: (repositoryRoot) => [
            edits(repositoryRoot, LONG),
            edits(repositoryRoot, {[FILE]: constants(0, 299)}),
          ],
        }
      );

      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([FILE]);
      expect(textOf(root, FILE)).toBe(withExemption(LONG[FILE], FILE, 'lint'));
    });

    test('has any other lint failure repaired first, without being shown the length', async () => {
      let isRepaired = false;
      const {gateLog, outcome, specs} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: cliLint(() =>
            isRepaired ? [] : [{message: 'Unexpected var.', ruleId: 'no-var'}]
          ),
          steps: (root) => [
            edits(root, LONG),
            (spec) => {
              isRepaired = true;

              return edits(root, {})(spec);
            },
            edits(root, SPLIT_LONG),
            answersManifest(root, PARTS, [FILE, PARTS]),
          ],
        }
      );

      expect(gateLog(1)).toContain('max-lines');
      expect(specs[1]?.prompt).toContain('failed at its lint step');
      expect(specs[1]?.prompt).toContain('-shown.log');
      expect(specs[2]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.isCommitted).toBe(true);
    });

    test("waits for another workspace member's lint to be repaired before the split", async () => {
      let isRepaired = false;
      const {outcome, root, specs} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: cliLint(undefined, 0, () =>
            isRepaired ? ok() : failing('apps/web lint: Failed')
          ),
          steps: (repositoryRoot) => [
            edits(repositoryRoot, LONG),
            (spec) => {
              isRepaired = true;

              return edits(repositoryRoot, {})(spec);
            },
            edits(repositoryRoot, SPLIT_LONG),
            answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
          ],
        }
      );

      expect(specs[1]?.prompt).toContain('failed at its lint step');
      expect(specs[2]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.isCommitted).toBe(true);
      expect(textOf(root, FILE)).toBe(SPLIT_LONG[FILE]);
    });

    test('waits on a new warning in a changed file, not on an old one in an unchanged file', async () => {
      const splitCheckArguments: (readonly string[])[] = [];
      const {before, outcome, specs} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: cliLint(undefined, 0, (repositoryRoot, args) => {
            splitCheckArguments.push(args);

            return lintsChangedFiles(repositoryRoot, args);
          }),
          steps: (repositoryRoot) => {
            write(repositoryRoot, 'lib/old.ts', WARNING);
            git(repositoryRoot, 'add', '-A');
            git(repositoryRoot, 'commit', '-qm', 'old warning');

            return [
              edits(repositoryRoot, {[FILE]: `${WARNING}${LONG[FILE]}`}),
              edits(repositoryRoot, LONG),
              edits(repositoryRoot, SPLIT_LONG),
              answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
            ];
          },
        }
      );

      expect(specs[1]?.prompt).toContain('failed at its lint step');
      expect(specs[2]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.isCommitted).toBe(true);
      expect(splitCheckArguments[0]?.join(' ')).toContain(`--base ${before}`);
    });

    test('keeps its exemption while another unused directive in the file is repaired', async () => {
      let isRepaired = false;
      const {eventField, outcome, root} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: cliLint((repositoryRoot) =>
            isRepaired || !isLintExempt(textOf(repositoryRoot, FILE)) ?
              []
            : [
                {
                  message:
                    "Unused eslint-disable directive (no problems were reported from 'no-console').",
                  ruleId: '',
                },
                {
                  message: 'Function has too many lines.',
                  ruleId: 'max-lines-per-function',
                },
              ]
          ),
          steps: (repositoryRoot) => [
            edits(repositoryRoot, LONG),
            edits(repositoryRoot, {[FILE]: constants(0, 299)}),
            (spec) => {
              isRepaired = true;

              return edits(repositoryRoot, {})(spec);
            },
          ],
        }
      );

      expect(outcome.isCommitted).toBe(true);
      expect(textOf(root, FILE)).toBe(withExemption(LONG[FILE], FILE, 'lint'));
      expect(eventField('fix-length-exempted', 'file')).toEqual([FILE]);
    });

    test("is repaired as any failing step when the author's copy cannot be checked", async () => {
      const answer = cliLint();
      const {before, outcome, root, specs} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: (repositoryRoot, args, input) =>
            input === undefined ?
              answer(repositoryRoot, args, input)
            : failing(''),
          steps: (repositoryRoot) => [
            edits(repositoryRoot, LONG),
            edits(repositoryRoot, {}),
          ],
        }
      );

      expect(specs[1]?.prompt).toContain('failed at its lint step');
      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
    });

    test('is repaired as any failing step when the author had pushed the file over it', async () => {
      const {before, outcome, root, specs} = await fixRound(
        temporaryDirectory(),
        FILE,
        {
          pnpm: cliLint(undefined, 320),
          steps: (repositoryRoot) => [
            edits(repositoryRoot, LONG),
            edits(repositoryRoot, {}),
          ],
        }
      );

      expect(specs[1]?.prompt).toContain('failed at its lint step');
      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
    });

    test('loses the exemption once a later repair leaves the file within the limit', async () => {
      let isSplitTried = false;
      const {outcome, root} = await fixRound(temporaryDirectory(), FILE, {
        harness: (repositoryRoot) =>
          isSplitTried && lineCountOf(repositoryRoot, FILE) > LIMIT ?
            failing('FAIL  shell-lint (1s)\n')
          : ok(),
        pnpm: cliLint(),
        steps: (repositoryRoot) => [
          edits(repositoryRoot, LONG),
          (spec) => {
            isSplitTried = true;

            return edits(repositoryRoot, {})(spec);
          },
          edits(repositoryRoot, {
            [FILE]: `${LINT_EXEMPTION}\n${constants(0, 10)}`,
          }),
        ],
      });

      expect(outcome.isCommitted).toBe(true);
      expect(textOf(root, FILE)).toBe(constants(0, 10));
    });
  }
);
