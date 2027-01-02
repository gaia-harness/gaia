import {describe, expect, test} from 'vitest';
import type {Effects} from '../effects.js';
import {runFix} from '../fix.js';
import {baseInstructions, CLAUDE_CODE_ANSWERS} from '../instructions.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const MACHINERY = '/machinery';

const scoped = (paths: string, body: string): string =>
  `---\npaths:\n${paths}\n---\n\n${body}\n`;

const FILES = {
  '.claude/rules/always.md': 'Always rule.\n',
  '.claude/rules/broken-yaml.md': '---\npaths: [\n---\n\nBroken YAML rule.\n',
  '.claude/rules/not-a-list.md':
    "---\npaths: '**/*.py'\n---\n\nNot a list rule.\n",
  '.claude/rules/shell.md': scoped("  - '**/*.sh'", 'Shell rule.'),
  '.claude/rules/unclosed.md': scoped("  - '**/*.{ts'", 'Unclosed glob rule.'),
  'apps/web/.claude/rules/always.md': 'App rule.\n',
  'apps/web/.claude/rules/routes.md': scoped("  - 'app/routes/**'", 'Routes.'),
  'apps/web/CLAUDE.md': 'App conventions.\n',
  'CLAUDE.md': 'Root conventions.\n',
  'wiki/CLAUDE.md': 'Wiki conventions.\n',
};

const effects = (): Effects => {
  const fake = fakeEffects({
    onRun: ({command}) =>
      command === 'find' ?
        ok(
          Object.keys(FILES)
            .map((file) => `${MACHINERY}/${file}`)
            .join('\n')
        )
      : undefined,
  });

  for (const [file, text] of Object.entries(FILES)) {
    fake.files.set(`${MACHINERY}/${file}`, text);
  }

  fake.files.set(`${MACHINERY}/apps/web/gaia.package.json`, '{}');

  return fake;
};

const headings = (text: string): string[] =>
  [...text.matchAll(/^# (.+)$/gm)].map(([, file]) => file ?? '');

const included = (changedFiles: readonly string[] | undefined) => {
  const {all, root} = baseInstructions(effects(), {
    changedFiles,
    machineryRoot: MACHINERY,
  });

  return {all: new Set(headings(all)), root: new Set(headings(root))};
};

// No paths, or paths nothing can be matched against.
const ROOT_ALWAYS = [
  'CLAUDE.md',
  '.claude/rules/always.md',
  '.claude/rules/broken-yaml.md',
  '.claude/rules/not-a-list.md',
  '.claude/rules/unclosed.md',
  'wiki/CLAUDE.md',
];
const APP_ALWAYS = ['apps/web/.claude/rules/always.md', 'apps/web/CLAUDE.md'];

describe('the rules an audit call is given', () => {
  test('leave out each path-scoped rule no changed file matches', () => {
    // `app/routes` at the top is not the app's own `app/routes`.
    const {all} = included(['README.md', 'app/routes/a.tsx']);

    expect(all).toEqual(new Set([...ROOT_ALWAYS, ...APP_ALWAYS]));
  });

  test("hold a rule whose path matches, an app's from its own folder", () => {
    const {all} = included(['apps/web/app/routes/a.tsx', 'scripts/a.sh']);

    expect(all).toContain('apps/web/.claude/rules/routes.md');
    expect(all).toContain('.claude/rules/shell.md');
  });

  test('hold every rule when the changed files are not known', () => {
    expect(included(undefined).all).toEqual(new Set(Object.keys(FILES)));
  });

  test("hold none of an app's in the text for calls that touch no app code", () => {
    const {root} = included(['apps/web/app/routes/a.tsx', 'scripts/a.sh']);

    expect(root).toEqual(new Set([...ROOT_ALWAYS, '.claude/rules/shell.md']));
  });

  test('say where to look up Claude Code, for every call', () => {
    const {all, root} = baseInstructions(effects(), {
      changedFiles: [],
      machineryRoot: MACHINERY,
    });

    expect(all).toContain(CLAUDE_CODE_ANSWERS);
    expect(root).toContain(CLAUDE_CODE_ANSWERS);
  });

  test("hold a rule that only an audit fix's commit brings into the range", async () => {
    const world = newWorld({fixChanged: ['tests/a.bats']});
    const fake = worldEffects(world);
    const {files, run} = fake;

    fake.run = (command, args, options) =>
      command === 'find' ?
        ok(`${MACHINERY}/.claude/rules/bats.md`)
      : run(command, args, options);
    files.set(
      `${MACHINERY}/.claude/rules/bats.md`,
      scoped("  - '**/*.bats'", 'Bats rule.')
    );
    const {call} = scriptedCalls([fixer(world, fake)]);

    await runFix(flowContext(fake, call), 'round-1', [finding()]);

    expect(files.get(`${AUDIT}/instructions.md`)).toContain('Bats rule.');
  });
});
