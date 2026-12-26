import {describe, expect, test, vi} from 'vitest';
import {parseSpecialistQuestionArguments} from '../arguments.js';
import {run as runAuditCommand} from '../index.js';
import {PATH_CLASSES_FILE} from '../path-classes.js';
import {
  runSpecialistQuestion,
  SPECIALIST_QUESTION_EXIT,
} from '../specialist-question.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const ANSWER_FILE = '/main/.gaia/local/runs/feat/x/specialist-answer.json';
const FOLDER = '/scratch/question';

type World = {
  changed: 'unreadable' | string[];
  effects: FakeEffects;
  enforcement: 'unreadable' | string[];
  isGitHubDown: boolean;
};

const makeWorld = (changed: World['changed'] = []): World => {
  const world: World = {
    changed,
    effects: fakeEffects({
      onRun: ({args, command}) => {
        if (command === 'gh') {
          return world.isGitHubDown ?
              fail('no network')
            : ok('{"baseRefName":"main"}');
        }

        if (command === 'mktemp') return ok(`${FOLDER}\n`);
        if (args.includes('branch-normalize')) return ok('feat/x\n');

        if (args.includes('enforcement-paths')) {
          return world.enforcement === 'unreadable' ?
              fail('no list')
            : ok(world.enforcement.join('\n'));
        }

        if (args.includes('--show-current')) return ok('feat/x\n');
        if (args.includes('merge-base')) return ok('base-sha\n');

        if (args.includes('--name-only') && args.includes('diff')) {
          return world.changed === 'unreadable' ?
              fail('bad revision')
            : ok(world.changed.map((file) => `${file}\0`).join(''));
        }

        return undefined;
      },
    }),
    enforcement: [],
    isGitHubDown: false,
  };

  // The merge base's rules, in the copy the check makes.
  world.effects.files.set(
    `${FOLDER}/machinery/${PATH_CLASSES_FILE}`,
    JSON.stringify({schema: 1, specialist: ['**/auth/**', 'pnpm-lock.yaml']})
  );

  return world;
};

const ask = (
  world: World,
  options: {answer?: 'no' | 'yes'; pr?: number} = {}
): {exitCode: number; output: unknown} => {
  const written: string[] = [];
  const exitCode = runSpecialistQuestion(
    world.effects,
    {mainRoot: '/main', pr: 7, root: '/tree', ...options},
    (text) => {
      written.push(text);
    }
  );

  return {
    exitCode,
    output: written.length === 0 ? undefined : JSON.parse(written.join('')),
  };
};

const questionOf = (world: World): unknown =>
  (ask(world).output as {question: unknown}).question;

const parse = (...argv: string[]): unknown =>
  parseSpecialistQuestionArguments([...argv, '--root', '/tree'], '/tree');

describe('the specialist-question arguments', () => {
  test('parses the answer and requires a pull request', () => {
    const read = {ok: true, value: {pr: 7, root: '/tree'}};

    expect(parse('--pr', '7')).toEqual(read);
    expect(parse('--pr', '7', '--answer', 'yes')).toEqual({
      ok: true,
      value: {...read.value, answer: 'yes'},
    });
    expect(parse('--pr', '7', '--answer', 'no')).toEqual({
      ok: true,
      value: {...read.value, answer: 'no'},
    });
    expect(parse('--pr', '7', '--answer', 'maybe')).toMatchObject({ok: false});
    expect(parse('--answer', 'no')).toMatchObject({ok: false});
  });

  test('`gaia audit` sends the subcommand to its own parser', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    await expect(
      runAuditCommand(['specialist-question', '--pr', '7', '--answer', 'maybe'])
    ).resolves.toBe(SPECIALIST_QUESTION_EXIT.refused);
    expect(stderr.mock.calls.join('')).toContain('--answer needs yes or no');

    stderr.mockRestore();
  });
});

describe('the question before an audit run', () => {
  const AUTH = 'src/auth/login.ts';
  const LOCK = 'pnpm-lock.yaml';

  // The rule: a yes holds whatever changed since. A no holds while the changed
  // paths were read and every fired path and unread input is one it covered,
  // and, while the enforcement list is unread, every changed path too.
  // With no answer, a fired path or an unread input asks, and nothing else does.
  test.each`
    recorded     | changed         | enforcement     | question
    ${undefined} | ${['src/a.ts']} | ${[]}           | ${'none'}
    ${undefined} | ${[AUTH]}       | ${[]}           | ${'ask'}
    ${undefined} | ${['src/a.ts']} | ${['src/a.ts']} | ${'ask'}
    ${undefined} | ${'unreadable'} | ${[]}           | ${'ask'}
    ${undefined} | ${['src/a.ts']} | ${'unreadable'} | ${'ask'}
    ${'no'}      | ${['src/a.ts']} | ${[]}           | ${'no'}
    ${'no'}      | ${[AUTH]}       | ${[]}           | ${'no'}
    ${'no'}      | ${[AUTH, LOCK]} | ${[]}           | ${'ask'}
    ${'no'}      | ${'unreadable'} | ${[]}           | ${'ask'}
    ${'no'}      | ${[AUTH]}       | ${'unreadable'} | ${'ask'}
    ${'yes'}     | ${['src/a.ts']} | ${[]}           | ${'yes'}
    ${'yes'}     | ${[AUTH]}       | ${[]}           | ${'yes'}
    ${'yes'}     | ${[AUTH, LOCK]} | ${[]}           | ${'yes'}
    ${'yes'}     | ${'unreadable'} | ${[]}           | ${'yes'}
    ${'yes'}     | ${[AUTH]}       | ${'unreadable'} | ${'yes'}
  `(
    'answer $recorded for the auth path, then $changed changed, enforcement $enforcement: $question',
    ({
      changed,
      enforcement,
      question,
      recorded,
    }: {
      changed: World['changed'];
      enforcement: World['enforcement'];
      question: string;
      recorded: 'no' | 'yes' | undefined;
    }) => {
      const world = makeWorld([AUTH]);

      // With no answer to record, this only reads.
      ask(world, {answer: recorded});
      world.changed = changed;
      world.enforcement = enforcement;

      expect(questionOf(world)).toBe(question);
    }
  );

  test('names the fired paths a no does not cover', () => {
    const world = makeWorld([AUTH, 'src/a.ts']);

    ask(world, {answer: 'no'});
    world.changed = [AUTH, 'src/a.ts', LOCK];

    expect(ask(world)).toEqual({
      exitCode: SPECIALIST_QUESTION_EXIT.ok,
      output: {paths: [LOCK], question: 'ask', unread: []},
    });
  });

  test('names the changed paths that may be on an unread enforcement list', () => {
    const world = makeWorld([AUTH, 'src/a.ts']);

    ask(world, {answer: 'no'});
    world.changed = [AUTH, 'src/a.ts', 'src/b.ts', LOCK];
    world.enforcement = 'unreadable';

    expect(ask(world).output).toEqual({
      paths: [LOCK],
      question: 'ask',
      unlisted: ['src/a.ts', 'src/b.ts'],
      unread: ['the enforcement list could not be read'],
    });
  });

  test('a second no keeps the paths the first one covered', () => {
    const world = makeWorld([AUTH]);

    ask(world, {answer: 'no'});
    world.changed = [LOCK];
    ask(world, {answer: 'no'});
    world.changed = [AUTH, LOCK];

    expect(questionOf(world)).toBe('no');
  });

  test('a yes is recorded and kept while the pull request cannot be read', () => {
    const world = makeWorld([AUTH]);

    world.isGitHubDown = true;
    ask(world, {answer: 'yes'});

    expect(questionOf(world)).toBe('yes');
  });

  test('a no replaces a recorded yes while the pull request cannot be read', () => {
    const world = makeWorld([AUTH]);

    ask(world, {answer: 'yes'});
    world.isGitHubDown = true;

    expect(ask(world, {answer: 'no'}).exitCode).toBe(
      SPECIALIST_QUESTION_EXIT.refused
    );

    world.isGitHubDown = false;

    expect(questionOf(world)).toBe('ask');
  });

  test('a no covers the enforcement list it could not read', () => {
    const world = makeWorld([AUTH]);

    world.enforcement = 'unreadable';

    expect(ask(world, {answer: 'no'}).output).toMatchObject({question: 'no'});
    expect(questionOf(world)).toBe('no');

    // A path the no did not cover may be on the unread list.
    world.changed = [AUTH, 'src/a.ts'];

    expect(questionOf(world)).toBe('ask');
  });

  test('a no never covers changed paths it could not read', () => {
    const world = makeWorld([AUTH]);

    world.changed = 'unreadable';
    ask(world, {answer: 'no'});

    expect(questionOf(world)).toBe('ask');
  });

  test('reads the path rules from the merge base', () => {
    const world = makeWorld([AUTH]);

    ask(world);

    const archive = world.effects.runs.find(({args}) =>
      args.some((argument) => argument.includes(' archive '))
    );

    expect(archive?.args).toContain('base-sha');
  });

  test('holds a signal listener while its temp folder exists', () => {
    const world = makeWorld([AUTH]);
    const {onSignal, run} = world.effects;
    let listeners = 0;
    const listenersAt: Record<string, number> = {};

    world.effects.onSignal = (handler) => {
      const release = onSignal(handler);

      listeners += 1;

      return () => {
        listeners -= 1;
        release();
      };
    };

    world.effects.run = (command, args, options) => {
      listenersAt[command] = listeners;

      return run(command, args, options);
    };

    ask(world);

    expect([listenersAt.mktemp, listenersAt.rm, listeners]).toEqual([1, 1, 0]);
  });

  test('says when it cannot remove its temp folder', () => {
    const world = makeWorld([AUTH]);
    const {run} = world.effects;
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    world.effects.run = (command, args, options) =>
      command === 'rm' ? fail('busy') : run(command, args, options);
    ask(world);

    expect(stderr).toHaveBeenCalledWith(
      `gaia audit: could not remove temp folder ${FOLDER}\n`
    );

    stderr.mockRestore();
  });

  test.each([
    ['lost', ''],
    ['unreadable', '{"answer":"no"'],
    ['in an unknown shape', '{"answer":"no","pr":7}'],
  ])('asks again when the record is %s', (_state, text) => {
    const world = makeWorld([AUTH]);

    ask(world, {answer: 'no'});

    // The CLI reads a missing file and an empty one alike, as no record.
    world.effects.files.set(ANSWER_FILE, text);

    expect(questionOf(world)).toBe('ask');
  });

  test("never takes another pull request's answer", () => {
    const world = makeWorld([AUTH]);

    ask(world, {answer: 'yes', pr: 6});

    expect(questionOf(world)).toBe('ask');
  });

  test('writes nothing unless it is given an answer', () => {
    const world = makeWorld([AUTH]);

    ask(world);

    expect(
      [...world.effects.files.keys()].filter(
        (file) => !file.startsWith(`${FOLDER}/`)
      )
    ).toEqual([]);
  });

  test('refuses, with no output, when the path rules cannot be read', () => {
    const world = makeWorld([AUTH]);

    world.effects.files.set(
      `${FOLDER}/machinery/${PATH_CLASSES_FILE}`,
      '{"schema":2}'
    );

    expect(ask(world)).toEqual({
      exitCode: SPECIALIST_QUESTION_EXIT.refused,
      output: undefined,
    });
  });
});
