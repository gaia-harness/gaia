import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {chmodSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {EXEMPT_EXIT} from '../exempt.js';
import type {ExemptWorld} from './exempt-world.js';
import {APP, COMMENTED, exemptWorld, PAGE} from './exempt-world.js';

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

describe('a change that keeps its audit or review', () => {
  test.each<[string, string, () => void]>([
    ['code', APP, writing({[APP]: PAGE.replace('Hi', 'Bye')})],
    [
      'code beside docs',
      APP,
      writing({[APP]: PAGE.replace('Hi', 'Bye'), 'docs/guide.md': 'x\n'}),
    ],
    [
      'an added script of comments alone',
      'docs/new.ts',
      writing({'docs/new.ts': '// x\n'}),
    ],
    [
      'a deleted script',
      APP,
      () => {
        rmSync(path.join(world.root, APP));
      },
    ],
    [
      'a renamed script',
      'apps/web/app/other.tsx',
      () => {
        world.git('mv', APP, 'apps/web/app/other.tsx');
      },
    ],
    [
      'a script made executable',
      APP,
      () => {
        world.put(APP, COMMENTED);
        chmodSync(path.join(world.root, APP), 0o755);
      },
    ],
    [
      'a page replaced by a link',
      'docs/guide.md',
      () => {
        rmSync(path.join(world.root, 'docs/guide.md'));
        symlinkSync(
          '../.claude/rules/x.md',
          path.join(world.root, 'docs/guide.md')
        );
      },
    ],
    [
      'bytes that do not decode',
      APP,
      () => {
        world.put(APP, Buffer.from(`${PAGE}// \u{E9}\n`, 'latin1'));
      },
    ],
    [
      'a fixture',
      'apps/web/test/__fixtures__/a.ts',
      writing({
        'apps/web/test/__fixtures__/a.ts': '// b\nexport const a = 1;\n',
      }),
    ],
    [
      'a fixture page',
      'docs/fixtures/a.md',
      writing({'docs/fixtures/a.md': 'x\n'}),
    ],
    [
      'a CSS comment',
      'apps/web/app/page.css',
      writing({'apps/web/app/page.css': '/* b */\np { color: red; }\n'}),
    ],
    [
      'a shell comment',
      'docs/run.sh',
      writing({'docs/run.sh': '# b\nexit 0\n'}),
    ],
    ['MDX', 'docs/a.mdx', writing({'docs/a.mdx': 'x\n'})],
    [
      'Markdown an app may load',
      'apps/web/app/content/post.md',
      writing({'apps/web/app/content/post.md': 'x\n'}),
    ],
    [
      'a docs folder deep in an app',
      'apps/web/app/pages/docs/intro.md',
      writing({'apps/web/app/pages/docs/intro.md': 'x\n'}),
    ],
    [
      'Markdown in a package outside apps',
      'services/api/prompts/system.md',
      writing({'services/api/prompts/system.md': 'x\n'}),
    ],
    [
      'Markdown a new package adds',
      'packages/new/a.md',
      writing({'packages/new/a.md': 'x\n'}),
    ],
    ['a rule', '.claude/rules/x.md', writing({'.claude/rules/x.md': 'x\n'})],
    ['CLAUDE.md', 'CLAUDE.md', writing({'CLAUDE.md': 'x\n'})],
    ['AGENTS.md', 'AGENTS.md', writing({'AGENTS.md': 'x\n'})],
    [
      'an executed wiki page',
      'wiki/decisions/Quality Gate.md',
      writing({'wiki/decisions/Quality Gate.md': 'x\n'}),
    ],
    [
      'a wiki page a rule names',
      'wiki/concepts/Named.md',
      writing({'wiki/concepts/Named.md': 'x\n'}),
    ],
    [
      'a page a rule imports',
      'docs/imported.md',
      writing({'docs/imported.md': 'x\n'}),
    ],
    [
      "a tool folder's Markdown",
      '.changeset/a.md',
      writing({'.changeset/a.md': 'major\n'}),
    ],
  ])('%s', (_kind, file, edit) => {
    const {code, output} = world.answerFor(edit);

    expect(output).toMatch(/^not exempt: /);
    expect(output).toContain(file);
    expect(code).toBe(EXEMPT_EXIT.unproven);
  });

  test('a branch cannot exempt its own page by editing the lists', () => {
    const {code} = world.answerFor(() => {
      const lists = JSON.parse(
        world.git('show', `${world.base}:.gaia/audit/path-classes.json`)
      ) as {executedWiki: string[]};

      world.put(
        '.gaia/audit/path-classes.json',
        JSON.stringify({...lists, executedWiki: []})
      );
      world.commit();
      world.put('wiki/decisions/Quality Gate.md', 'x\n');
    });

    expect(code).toBe(EXEMPT_EXIT.unproven);
  });

  test('nothing changed', () => {
    world.startOver();

    expect(world.exempt(world.base)).toEqual({
      code: EXEMPT_EXIT.unproven,
      output: 'not exempt: nothing changed\n',
    });
  });
});
