import {afterAll, beforeAll, describe, expect, test, vi} from 'vitest';
import {readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseExemptArguments} from '../arguments.js';
import {EXEMPT_EXIT, runExempt} from '../exempt.js';
import {run as runAuditCommand} from '../index.js';
import type {ExemptWorld} from './exempt-world.js';
import {
  APP,
  COMMENTED,
  effects,
  exemptWorld,
  PAGE,
  WIKI_STATE,
} from './exempt-world.js';

let world: ExemptWorld;

beforeAll(() => {
  world = exemptWorld();
});

afterAll(() => {
  world.remove();
});

const writing =
  (files: Record<string, string>): (() => void) =>
  () => {
    for (const [file, text] of Object.entries(files)) world.put(file, text);
  };

describe('a change that needs no audit', () => {
  test.each<[string, () => void]>([
    ['a comment in a script', writing({[APP]: COMMENTED})],
    ['a class name', writing({[APP]: PAGE.replace('"a"', '"b"')})],
    [
      'a README and a changelog',
      writing({'CHANGELOG.md': 'x\n', 'README.md': 'x\n'}),
    ],
    ['a README in an app', writing({'apps/web/README.md': 'x\n'})],
    ['the docs folder of an app', writing({'apps/web/docs/guide.md': 'x\n'})],
    [
      'a wiki page no instruction names',
      writing({'wiki/entities/Plain.md': 'x\n'}),
    ],
    ['an added page', writing({'docs/a page é.md': 'x\n'})],
    [
      'a deleted page',
      () => {
        rmSync(path.join(world.root, 'docs/guide.md'));
      },
    ],
    [
      'a renamed page',
      () => {
        world.git('mv', 'docs/guide.md', 'docs/manual.md');
      },
    ],
    [
      'a wiki page and the commits and dates of the wiki state',
      writing({
        'wiki/.state.json': JSON.stringify({
          ...WIKI_STATE,
          last_consolidated_at: '2026-12-31T00:00:00Z',
          last_evaluated_sha: 'c'.repeat(40),
        }),
        'wiki/entities/Plain.md': 'x\n',
      }),
    ],
    [
      'comments, docs and class names together',
      writing({
        [APP]: COMMENTED.replace('"a"', '"b"'),
        'docs/guide.md': 'x\n',
      }),
    ],
  ])('%s', (_kind, edit) => {
    const {code, head, output} = world.answerFor(edit);

    expect(output).toBe(`exempt ${head}\n`);
    expect(code).toBe(EXEMPT_EXIT.exempt);
  });
});

const refusal = (head: string, from?: string): string => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const {code, output} = world.exempt(head, from);
  const message = stderr.mock.calls.join('');

  stderr.mockRestore();
  expect(code).toBe(EXEMPT_EXIT.refused);
  expect(output).toBe('');

  return message;
};

describe('a question it cannot answer', () => {
  test('a head that is not checked out', () => {
    const {head} = world.answerFor(writing({[APP]: COMMENTED}));

    world.startOver();

    expect(refusal(head)).toContain('is not the commit checked out');
  });

  test('a base off the branch', () => {
    const {head: aside} = world.answerFor(writing({[APP]: COMMENTED}));
    const {head} = world.answerFor(writing({[APP]: PAGE.replace('Hi', 'Bye')}));

    expect(refusal(head, aside)).toContain('is not an ancestor');
  });

  test('a merge base with no path lists', () => {
    world.startOver();
    rmSync(path.join(world.root, '.gaia/audit/path-classes.json'));

    const older = world.commit();

    world.put('docs/guide.md', 'x\n');

    expect(refusal(world.commit(), older)).toContain('no list of audited');
  });
});

const left = (): string[] =>
  readdirSync(tmpdir()).filter((name) => name.startsWith('gaia-audit-exempt.'));

test('it leaves no folder behind', () => {
  const removed: string[] = [];

  world.startOver();
  world.put('docs/guide.md', 'x\n');

  runExempt(
    {
      ...effects,
      run: (command, args, options) => {
        if (command === 'rm') removed.push(path.basename(args.at(-1) ?? ''));

        return effects.run(command, args, options);
      },
    },
    {base: world.base, head: world.commit(), root: world.root},
    () => {}
  );

  expect(removed).toHaveLength(1);
  expect(left()).not.toContain(removed[0]);
});

describe('the exempt arguments', () => {
  const ID = 'a'.repeat(40);

  test('needs an absolute root and two whole commit ids', () => {
    expect(
      parseExemptArguments(['--root', '/t', '--base', ID, '--head', ID])
    ).toEqual({ok: true, value: {base: ID, head: ID, root: '/t'}});

    for (const argv of [
      ['--root', 't', '--base', ID, '--head', ID],
      ['--root', '/t', '--base', 'main', '--head', ID],
      ['--root', '/t', '--base', ID, '--head', 'HEAD'],
      ['--root', '/t', '--base', ID],
    ]) {
      expect(parseExemptArguments(argv)).toMatchObject({ok: false});
    }
  });

  test('`gaia audit` sends the subcommand to its own parser', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    await expect(runAuditCommand(['exempt', '--root', 't'])).resolves.toBe(
      EXEMPT_EXIT.refused
    );
    expect(stderr.mock.calls.join('')).toContain(
      '--root needs an absolute path'
    );

    stderr.mockRestore();
  });
});
