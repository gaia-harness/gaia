import {describe, expect, test} from 'vitest';
import {rmSync} from 'node:fs';
import path from 'node:path';
import type {FlowContext} from '../state.js';
import {
  commit,
  driverChanged,
  git,
  MACHINERY_SCRIPT,
  OTHER_MACHINERY_SCRIPT,
  refusalOf,
  repository,
  rewrite,
  runLaterFix,
  unoffered,
  useScratchRepository,
  write,
} from './fix-guards-world.js';
import {finding} from './fix-world.js';

useScratchRepository();

describe('the tree checks', () => {
  test('a default audit with no offer refuses a fix of machinery the signal never read', () => {
    expect(refusalOf(driverChanged())).toContain(
      `${MACHINERY_SCRIPT} is the audit's own machinery`
    );
  });

  const NEW_PROMPT = '.gaia/audit/prompts/extra.md';

  test.each([
    [
      'ci',
      'a script only a later driver commit changed',
      () => {
        write(MACHINERY_SCRIPT, 'echo three\n');
      },
    ],
    [
      'final-gate',
      'a script only a later driver commit changed',
      () => {
        write(MACHINERY_SCRIPT, 'echo three\n');
      },
    ],
    [
      'prose',
      'a script only a later driver commit changed',
      () => {
        write(MACHINERY_SCRIPT, '# the second\necho two\n');
      },
    ],
    [
      'ci',
      'a script the branch never changed',
      () => {
        write(OTHER_MACHINERY_SCRIPT, 'echo two\n');
      },
    ],
    [
      'final-gate',
      'a prompt the fix adds',
      () => {
        write(NEW_PROMPT, 'Report nothing.\n');
      },
    ],
    [
      'ci',
      'a script the fix deletes',
      () => {
        rmSync(path.join(repository.root, OTHER_MACHINERY_SCRIPT));
      },
    ],
  ])(
    'a default audit with no offer commits no %s fix of audit machinery the signal never read: %s',
    async (label, _kind, edit) => {
      commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
      const flow = driverChanged({isUncommitted: false});

      await expect(
        // The finding names the new prompt, so the scope budget admits it.
        runLaterFix(flow, label, edit, {}, [
          finding({direction: `add ${NEW_PROMPT}`}),
        ])
      ).resolves.toEqual({
        commits: [],
        parked: expect.stringContaining(
          'no specialist audit was offered for: .gaia/'
        ),
        refusal: 'unoffered-machinery',
      });
    }
  );

  const ENFORCEMENT_PATH = '.claude/hooks/enforced.sh';
  const SPECIALIST_PATH = 'app/sessions/cookie.ts';
  const NOT_FIRED = 'the signal did not fire';
  const FIRED = 'the signal fired';
  const signalsByOutcome = {
    [FIRED]: {
      findingCounts: {critical: 0, major: 0, security: 1},
      firedPaths: [],
      isFired: true,
      reasons: ['the review raised 1 security finding'],
    },
    [NOT_FIRED]: {
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: [],
      isFired: false,
      reasons: [],
    },
  };

  // [label, edited path, what the edit is, the signal's outcome, the edit]
  test.each<
    [
      string,
      string,
      string,
      keyof typeof signalsByOutcome,
      (file: string) => void,
    ]
  >([
    [
      'ci',
      OTHER_MACHINERY_SCRIPT,
      'audit machinery the branch never changed',
      FIRED,
      rewrite('echo two\n'),
    ],
    [
      'ci',
      ENFORCEMENT_PATH,
      'an enforcement path the branch never changed',
      NOT_FIRED,
      rewrite('echo two\n'),
    ],
    [
      'final-gate',
      ENFORCEMENT_PATH,
      'an enforcement path the branch never changed',
      FIRED,
      rewrite('echo two\n'),
    ],
    [
      'ci',
      SPECIALIST_PATH,
      'a specialist glob path the branch never changed',
      NOT_FIRED,
      rewrite('export const maxAge = 2;\n'),
    ],
    [
      'final-gate',
      SPECIALIST_PATH,
      'a specialist glob path the branch never changed',
      FIRED,
      rewrite('export const maxAge = 2;\n'),
    ],
  ])(
    'a default audit commits no %s fix of a signal path the branch had not changed at the signal read: %s, %s, %s',
    async (label, file, _kind, outcome, edit) => {
      commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
      commit(ENFORCEMENT_PATH, 'echo one\n');
      commit(SPECIALIST_PATH, 'export const maxAge = 1;\n');
      const flow = driverChanged({isUncommitted: false});
      flow.state.specialistAuditSignal = signalsByOutcome[outcome];

      await expect(
        runLaterFix(flow, label, () => edit(file), {
          enforced: [ENFORCEMENT_PATH],
          specialist: ['app/sessions/**'],
        })
      ).resolves.toEqual({
        commits: [],
        parked: expect.stringContaining(
          `no specialist audit was offered for: ${file}`
        ),
        refusal: 'unoffered-machinery',
      });
    }
  );

  test('a default audit abandons and parks a fix made after the signal when the enforcement list cannot be read', async () => {
    const flow = driverChanged({isUncommitted: false});

    // The edited file is on no signal path, so only the unread list refuses it.
    await expect(
      runLaterFix(
        flow,
        'ci',
        () => {
          write('src/a.ts', 'export const a = 2; // one\n');
        },
        {isListUnread: true}
      )
    ).resolves.toEqual({
      commits: [],
      parked: expect.stringContaining('the enforcement list could not be read'),
      refusal: 'unoffered-machinery',
    });
  });

  test.each([
    ['its only finding is a security finding', [{isSecurity: true}]],
    [
      'a security finding follows one that is not',
      [{isSecurity: false}, {id: 'review#2', isSecurity: true}],
    ],
    [
      'a security finding precedes one that is not',
      [{isSecurity: true}, {id: 'review#2', isSecurity: false}],
    ],
    [
      'the run holds a security finding on it that the fix does not target',
      [{isSecurity: false}],
      [{file: OTHER_MACHINERY_SCRIPT, id: 'review#9', isSecurity: true}],
    ],
  ])(
    'the park reason for a refused unoffered path does not name the path when %s',
    async (_kind, overrides, held = []) => {
      commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
      const flow = driverChanged({isUncommitted: false});

      flow.state.findings.push(...held.map((override) => finding(override)));
      let events = '';

      const result = await runLaterFix(
        flow,
        'ci',
        () => {
          write(OTHER_MACHINERY_SCRIPT, 'echo two\n');
        },
        {},
        overrides.map((override) => finding(override)),
        (written) => {
          events = written;
        }
      );

      // The local record names the path, so the park reason's omission of it
      // below is not vacuous.
      expect(
        events.split('\n').find((line) => line.includes('"fix-abandoned"'))
      ).toContain(OTHER_MACHINERY_SCRIPT);
      expect(result.commits).toEqual([]);
      expect(result.parked).toContain('no specialist audit was offered for');
      expect(result.parked).not.toContain(
        path.basename(OTHER_MACHINERY_SCRIPT)
      );
      expect(flow.state.fixes.at(-1)?.outcome).toBe(
        'not committed: it touches a path no specialist audit was offered for'
      );
    }
  );

  test('a default audit with no offer commits a later fix of machinery the branch had changed when the signal read it', async () => {
    commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
    git('branch', 'merge-base');
    commit(OTHER_MACHINERY_SCRIPT, 'echo two\n');
    git('branch', 'signal-read');

    await expect(
      runLaterFix(
        unoffered('merge-base', 'signal-read'),
        'ci',
        () => {
          write(OTHER_MACHINERY_SCRIPT, 'echo three\n');
        },
        {},
        [finding({direction: `change ${OTHER_MACHINERY_SCRIPT} too`})]
      )
    ).resolves.toEqual({
      commits: ['fix(audit): address ci findings'],
      refusal: undefined,
    });
  });

  // The branch changes `app/sessions/cookie.ts` and an existing test of it stays
  // as it was when the signal read the branch.
  const EXISTING_TEST = 'app/sessions/__tests__/cookie.test.ts';

  test.each([
    ['a test in the test folder', 'app/sessions/__tests__/new.test.ts', true],
    ['a test beside the code', 'app/sessions/new.test.ts', true],
    ['a file that is no test', 'app/sessions/new.ts', false],
    ['a helper in the test folder', 'app/sessions/__tests__/world.ts', false],
    [
      'a test of code the branch did not change',
      'app/sessions/admin/__tests__/new.test.ts',
      false,
    ],
    ['an edit of an existing test', EXISTING_TEST, false],
  ])(
    'a default audit with no offer commits a fix of changed specialist code that adds only a new test of it: %s',
    async (_kind, file, isCommitted) => {
      commit(SPECIALIST_PATH, 'export const maxAge = 1;\n');
      commit(EXISTING_TEST, 'test one\n');
      git('branch', 'merge-base');
      commit(SPECIALIST_PATH, 'export const maxAge = 2;\n');
      git('branch', 'signal-read');

      const {commits} = await runLaterFix(
        unoffered('merge-base', 'signal-read'),
        'ci',
        () => {
          write(file, 'test two\n');
        },
        {specialist: ['app/sessions/**']},
        [finding({direction: `change ${file}`, file: SPECIALIST_PATH})]
      );

      expect(commits).toHaveLength(isCommitted ? 1 : 0);
    }
  );

  // The finding names it, so the scope budget admits it.
  const NEW_TEST = 'app/sessions/__tests__/new.test.ts';

  test.each(['app/sessions/0004_add_role.sql', 'app/sessions/migrate'])(
    'a default audit with no offer commits a new test of changed code in any language: %s',
    async (code) => {
      commit(code, 'one\n');
      git('branch', 'merge-base');
      commit(code, 'two\n');
      git('branch', 'signal-read');

      const {commits} = await runLaterFix(
        unoffered('merge-base', 'signal-read'),
        'ci',
        () => {
          write(NEW_TEST, 'test\n');
        },
        {specialist: ['app/sessions/**']},
        [finding({direction: `add ${NEW_TEST}`, file: code})]
      );

      expect(commits).toHaveLength(1);
    }
  );

  test('a default audit with no offer refuses a new test beside only documentation and data the branch changed', async () => {
    const notes = 'app/sessions/README.md';
    const data = 'app/sessions/config.json';
    const image = 'app/sessions/icon.svg';

    commit(notes, 'one\n');
    commit(data, '{}\n');
    commit(image, '<svg/>\n');
    git('branch', 'merge-base');
    commit(notes, 'two\n');
    commit(data, '[]\n');
    commit(image, '<svg></svg>\n');
    git('branch', 'signal-read');

    const {commits} = await runLaterFix(
      unoffered('merge-base', 'signal-read'),
      'ci',
      () => {
        write(NEW_TEST, 'test\n');
      },
      {specialist: ['app/sessions/**']},
      [finding({direction: `add ${NEW_TEST}`, file: notes})]
    );

    expect(commits).toEqual([]);
  });

  test.each([
    [
      'the specialist route',
      (flow: FlowContext) => {
        flow.state.route = 'specialist';
      },
    ],
    [
      'a fired signal that read the change',
      (flow: FlowContext) => {
        git('branch', '-f', 'signal-read', 'HEAD');
        flow.state.specialistAuditSignal = {
          ...flow.state.specialistAuditSignal!,
          firedPaths: [MACHINERY_SCRIPT],
          isFired: true,
        };
      },
    ],
    [
      'a default audit that has not read the signal yet',
      (flow: FlowContext) => {
        flow.state.specialistAuditSignal = undefined;
      },
    ],
  ])('%s has no offer left to protect', (_name, change) => {
    const flow = driverChanged();

    change(flow);

    expect(refusalOf(flow)).toBeUndefined();
  });

  test('offered paths that cannot be read are named as the reason', () => {
    const flow = driverChanged();

    flow.state.signalHead = 'no-such-ref';

    expect(refusalOf(flow)).toContain('the offered paths could not be read');
  });
});
