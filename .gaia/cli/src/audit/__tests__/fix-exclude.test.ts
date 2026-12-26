import {describe, expect, test} from 'vitest';
import {excludeUntracked, releaseExcluded} from '../fix-exclude.js';
import type {FlowContext} from '../state.js';
import {
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

describe('excludeUntracked', () => {
  test('excludes untracked output in the exclude file git reports for the tree, and releases it', () => {
    const world = newWorld({untracked: ['uploads/a.png', 'uploads/b.png']});
    const effects = worldEffects(world);
    const context = flowContext(effects, scriptedCalls([]).call);

    effects.files.set('/tree/.git/info/exclude', '/mine.log\n');
    excludeUntracked(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe(
      '/mine.log\n# gaia audit exclusions start audit\n/uploads/a.png\n/uploads/b.png\n# gaia audit exclusions end audit\n'
    );

    releaseExcluded(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe('/mine.log\n');
  });

  test('lists paths NUL-separated and escapes pattern characters, so each line hides exactly its path', () => {
    const world = newWorld({untracked: ['notes/café.md', 'draft[1]*?.md']});
    const effects = worldEffects(world);

    excludeUntracked(flowContext(effects, scriptedCalls([]).call));

    expect(
      effects.runs.some(
        ({args}) => args.includes('ls-files') && args.includes('-z')
      )
    ).toBe(true);
    expect(effects.files.get('/tree/.git/info/exclude')).toBe(
      '# gaia audit exclusions start audit\n/notes/café.md\n/draft\\[1\\]\\*\\?.md\n# gaia audit exclusions end audit\n'
    );
  });

  // Another worktree's audit writes its block while this one waits for the lock,
  // so an edit of text read before the wait would drop it.
  test.each<[string, (context: FlowContext) => () => void]>([
    [
      'excluding',
      (context) => () => {
        excludeUntracked(context);
      },
    ],
    ['taking one back', (context) => excludeUntracked(context)],
    [
      'releasing',
      (context) => {
        excludeUntracked(context);

        return () => {
          releaseExcluded(context);
        };
      },
    ],
  ])('%s keeps a block another audit just wrote', (_name, arrange) => {
    const exclude = '/tree/.git/info/exclude';
    const effects = worldEffects(newWorld({untracked: ['uploads/a.png']}));
    const context = flowContext(effects, scriptedCalls([]).call);
    const locks: string[] = [];
    const atEnd: (string | undefined)[] = [];
    const other = '# another audit\n/notes.md\n';

    effects.files.set(exclude, '/mine.log\n');

    const act = arrange(context);

    effects.exclusively = (lockFile, section) => {
      locks.push(lockFile);
      effects.appendFile(exclude, other);

      const result = section();

      atEnd.push(effects.files.get(exclude));

      return result;
    };
    act();

    expect(locks).toEqual([`${exclude}.gaia-lock`]);
    expect(effects.files.get(exclude)).toContain(other);
    expect(effects.files.get(exclude)).toBe(atEnd[0]);
  });

  test('starts the block on its own line when the exclude file lacks a final newline', () => {
    const world = newWorld({untracked: ['uploads/a.png']});
    const effects = worldEffects(world);
    const context = flowContext(effects, scriptedCalls([]).call);

    effects.files.set('/tree/.git/info/exclude', '/mine.log');
    excludeUntracked(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe(
      '/mine.log\n# gaia audit exclusions start audit (after an added newline)\n/uploads/a.png\n# gaia audit exclusions end audit\n'
    );

    releaseExcluded(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe('/mine.log');
  });

  test.each([
    ['no final newline', '/mine.log'],
    ['a final newline', '/mine.log\n'],
    ['nothing in it', ''],
  ])(
    'releasing the blocks of several rounds restores a file with %s byte for byte',
    (_name, before) => {
      const exclude = '/tree/.git/info/exclude';
      const world = newWorld();
      const effects = worldEffects(world);
      const context = flowContext(effects, scriptedCalls([]).call);

      effects.files.set(exclude, before);

      for (const file of ['uploads/a.png', 'uploads/b.png', 'uploads/c.png']) {
        world.untracked = [file];
        excludeUntracked(context);
      }

      releaseExcluded(context);

      expect(effects.files.get(exclude)).toBe(before);
    }
  );

  test.each<[string, string, string]>([
    ['a last line with no newline', '/mine.log', '/mine.log'],
    ['a final newline', '/mine.log\n', '/mine.log\n'],
    ['nothing', '', ''],
  ])(
    'taking a block back restores a file ending in %s byte for byte',
    (_name, before, after) => {
      const exclude = '/tree/.git/info/exclude';
      const effects = worldEffects(newWorld({untracked: ['uploads/a.png']}));
      const context = flowContext(effects, scriptedCalls([]).call);

      effects.files.set(exclude, before);
      excludeUntracked(context)();

      expect(effects.files.get(exclude)).toBe(after);
    }
  );

  test('a block another audit appended after keeps its line break when this one is taken back or released', () => {
    const exclude = '/tree/.git/info/exclude';
    const other = '# another audit\n/notes.md\n';

    for (const restore of ['take back', 'release'] as const) {
      const effects = worldEffects(newWorld({untracked: ['uploads/a.png']}));
      const context = flowContext(effects, scriptedCalls([]).call);

      effects.files.set(exclude, '/mine.log');

      const takeBack = excludeUntracked(context);

      effects.appendFile(exclude, other);

      if (restore === 'take back') takeBack();
      else releaseExcluded(context);

      expect(effects.files.get(exclude)).toBe(`/mine.log\n${other}`);
    }
  });
});
