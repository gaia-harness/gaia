import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {chmodSync, mkdirSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {EXEMPT_EXIT} from '../exempt.js';
import type {ExemptWorld} from './exempt-world.js';
import {APP, COMMENTED, exemptWorld, PAGE, WIKI_STATE} from './exempt-world.js';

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
      'a page AGENTS.md imports, in another letter case',
      'docs/agent-style.md',
      writing({'docs/agent-style.md': 'x\n'}),
    ],
    [
      'a page an imported page imports',
      'docs/nested.md',
      writing({'docs/nested.md': 'x\n'}),
    ],
    [
      'an imported page with a space in its name',
      'docs/Team Rules.md',
      writing({'docs/Team Rules.md': 'x\n'}),
    ],
    [
      'a page an agent file links to',
      'docs/linked.md',
      writing({'docs/linked.md': 'x\n'}),
    ],
    [
      'a page in a folder the rules link to',
      'docs/shared/a.md',
      writing({'docs/shared/a.md': 'x\n'}),
    ],
    [
      'another JSON file',
      'docs/data.json',
      writing({'docs/data.json': '{"a": 2}\n'}),
    ],
    [
      'another value of the wiki state',
      'wiki/.state.json',
      writing({
        'wiki/.state.json': JSON.stringify({...WIKI_STATE, version: 2}),
      }),
    ],
    [
      'a wiki state that gains a key',
      'wiki/.state.json',
      writing({'wiki/.state.json': JSON.stringify({...WIKI_STATE, note: 'x'})}),
    ],
    [
      'a wiki state whose commit is no commit id',
      'wiki/.state.json',
      writing({
        'wiki/.state.json': JSON.stringify({
          ...WIKI_STATE,
          last_evaluated_sha: 'main',
        }),
      }),
    ],
    [
      'a wiki state whose date is no date',
      'wiki/.state.json',
      writing({
        'wiki/.state.json': JSON.stringify({
          ...WIKI_STATE,
          last_evaluated_at: 'today',
        }),
      }),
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

  test.each<[string, string, string, string]>([
    [
      'a lint directive removed from a script',
      APP,
      `// eslint-disable-next-line no-console\n${PAGE}`,
      PAGE,
    ],
    [
      'a type check directive added to a script',
      APP,
      PAGE,
      `// @ts-nocheck\n${PAGE}`,
    ],
    [
      'an expected type error reworded in a script',
      APP,
      `// @ts-expect-error -- a\n${PAGE}`,
      `// @ts-expect-error -- b\n${PAGE}`,
    ],
    [
      'a formatter directive added to a script',
      APP,
      PAGE,
      `// prettier-ignore\n${PAGE}`,
    ],
    [
      'a coverage directive added to a script',
      APP,
      PAGE,
      `/* v8 ignore next */\n${PAGE}`,
    ],
    [
      'a test environment changed in a script',
      APP,
      `// @vitest-environment node\n${PAGE}`,
      `// @vitest-environment jsdom\n${PAGE}`,
    ],
    [
      'a deprecation tag added to a script',
      APP,
      PAGE,
      `/** @deprecated */\n${PAGE}`,
    ],
    [
      'an unused-export tag removed from a script',
      APP,
      `/** @public */\n${PAGE}`,
      PAGE,
    ],
    [
      'a line limit exemption added to a script',
      APP,
      PAGE,
      `// gaia-line-limit: exempt until this file is split\n${PAGE}`,
    ],
    [
      'a JSDoc type changed in a JavaScript file',
      'docs/tool.js',
      '/** @type {string} */\nexport let a;\n',
      '/** @type {number} */\nexport let a;\n',
    ],
    [
      'a type reference added to a script',
      APP,
      PAGE,
      `/// <reference types="node" />\n${PAGE}`,
    ],
    [
      'a value set marker removed from a script',
      APP,
      `// sanctioned copy of src/a.ts#names\n${PAGE}`,
      PAGE,
    ],
    [
      'a maintainer-only marker added to a page',
      'wiki/entities/Plain.md',
      'A page\n',
      '<!-- gaia:maintainer-only:start -->\nA page\n<!-- gaia:maintainer-only:end -->\n',
    ],
    [
      'a Markdown lint directive added to a page',
      'docs/guide.md',
      'A guide\n',
      '<!-- markdownlint-disable -->\nA guide\n',
    ],
    [
      'a formatter directive removed from a page',
      'docs/guide.md',
      '<!-- prettier-ignore -->\nA guide\n',
      'A guide\n',
    ],
    [
      'a generated region marker renamed in a page',
      'docs/guide.md',
      '<!-- region a -->\nA guide\n<!-- endregion -->\n',
      '<!-- region b -->\nA guide\n<!-- endregion -->\n',
    ],
    [
      'a harness marker changed in a page',
      'docs/guide.md',
      '<!-- gaia-harden: a -->\nA guide\n',
      '<!-- gaia-harden: b -->\nA guide\n',
    ],
  ])('a comment a tool reads: %s', (_kind, file, before, after) => {
    world.startOver();
    world.put(file, before);
    world.git('add', '-A');
    // Some cases start from the base text, which leaves nothing to commit.
    world.git('commit', '-qm', 'x', '--allow-empty', '--no-verify');
    const from = world.git('rev-parse', 'HEAD');
    world.put(file, after);
    const {code, output} = world.exempt(world.commit(), from);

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

  test("a page reached through a link to the repository's top folder", () => {
    world.startOver();
    mkdirSync(path.join(world.root, 'packages/p'), {recursive: true});
    symlinkSync('../..', path.join(world.root, 'packages/p/top'));
    const linked = world.commit();
    world.put('docs/guide.md', 'x\n');
    const head = world.commit();
    const {code, output} = world.exempt(head, linked);

    expect(output).toMatch(/^not exempt: /);
    expect(output).toContain('docs/guide.md');
    expect(code).toBe(EXEMPT_EXIT.unproven);
  });

  test('a page that loses its maintainer-only markers', () => {
    world.startOver();
    world.put(
      'wiki/entities/Plain.md',
      '<!-- gaia:maintainer-only:start -->\nSecret\n<!-- gaia:maintainer-only:end -->\n'
    );
    const marked = world.commit();
    world.put('wiki/entities/Plain.md', 'Secret\n');
    const head = world.commit();

    expect(world.exempt(head, marked)).toEqual({
      code: EXEMPT_EXIT.unproven,
      output:
        'not exempt: wiki/entities/Plain.md changes a directive comment or moves text across one\n',
    });
  });

  test('nothing changed', () => {
    world.startOver();

    expect(world.exempt(world.base)).toEqual({
      code: EXEMPT_EXIT.unproven,
      output: 'not exempt: nothing changed\n',
    });
  });
});
