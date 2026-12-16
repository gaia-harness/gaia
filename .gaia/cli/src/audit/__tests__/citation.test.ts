import {describe, expect, test} from 'vitest';
import {requireCitation, VERDICT_TEXT_LIMIT} from '../citation.js';
import {flowContext} from './challenge-fixtures.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

type Entry = {content: string; mode: string};

// `entries` is what HEAD holds, keyed by path; an entry's `mode` (`040000` for
// a directory, `120000` for a symlink) is what `ls-tree` reports for it.
// `listed` is what `ls-files` reports for a basename glob.
const contextWith = (entries: Record<string, Entry>, listed: string[] = []) => {
  const spawned: string[][] = [];
  const effects = fakeEffects({
    onRun: (call) => {
      if (call.command !== 'git') return undefined;
      spawned.push([...call.args]);

      const target = call.args.at(-1) ?? '';

      if (call.args.includes('ls-files')) {
        const name = target.replace(/^:\(glob\)\*\*\//, '');

        return ok(
          listed
            .filter((path) => path === name || path.endsWith(`/${name}`))
            .map((path) => `${path}\0`)
            .join('')
        );
      }

      if (call.args.includes('ls-tree')) {
        const entry = entries[target];

        return entry === undefined ?
            ok('')
          : ok(`${entry.mode} blob abc\t${target}\n`);
      }

      const entry = entries[target.replace(/^HEAD:/, '')];

      return call.args.includes('cat-file') && entry !== undefined ?
          ok(entry.content)
        : fail('missing', 128);
    },
  });

  return {
    context: flowContext(async () => {
      throw new Error('no model call');
    }, effects),
    spawned,
  };
};

const regular = (lines: number): Entry => ({
  content: 'line\n'.repeat(lines),
  mode: '100644',
});

const isStands = (reply: string): boolean => reply.startsWith('STANDS');

describe('requireCitation', () => {
  test('keeps a refute that cites a line of a regular file at HEAD', () => {
    const {context} = contextWith({'src/b.ts': regular(20)});
    const reply = 'REFUTED: the guard at src/b.ts:12 rejects it.';

    expect(requireCitation(context, reply)).toBe(reply);
  });

  test('a directory is not a citation', () => {
    const {context} = contextWith({'src/audit': {content: '', mode: '040000'}});

    expect(
      isStands(
        requireCitation(context, 'REFUTED: the guard lives in src/audit:3')
      )
    ).toBe(true);
  });

  test('a symlink is not a citation', () => {
    const {context} = contextWith({
      'src/link.ts': {content: 'target.ts', mode: '120000'},
    });

    expect(
      isStands(requireCitation(context, 'REFUTED: see src/link.ts:1'))
    ).toBe(true);
  });

  test('an empty file has no line to cite', () => {
    const {context} = contextWith({'src/empty.ts': regular(0)});

    expect(
      isStands(requireCitation(context, 'REFUTED: see src/empty.ts:1'))
    ).toBe(true);
  });

  test('a citation that comes after the first sentence stands, since the comment shows only the first', () => {
    const {context} = contextWith({'src/b.ts': regular(20)});

    expect(
      isStands(
        requireCitation(
          context,
          'REFUTED: That path is unreachable. The guard at src/b.ts:12 rejects it.'
        )
      )
    ).toBe(true);
  });

  test('a line number cut by the record limit does not resolve as a shorter one', () => {
    const {context} = contextWith({'src/b.ts': regular(5)});
    const prefix = 'REFUTED: ';
    const padding = 'x'.repeat(
      VERDICT_TEXT_LIMIT - prefix.length - 'src/b.ts:1'.length - 1
    );
    const reply = `${prefix}${padding} src/b.ts:123`;

    expect(reply.slice(0, VERDICT_TEXT_LIMIT).endsWith('src/b.ts:1')).toBe(
      true
    );
    expect(isStands(requireCitation(context, reply))).toBe(true);
  });

  test('a shared basename resolves through the full path the rest of the reply names', () => {
    const {context} = contextWith({'src/b.ts': regular(20)}, [
      'src/b.ts',
      'lib/b.ts',
    ]);
    const reply = 'REFUTED: the guard at b.ts:12 rejects it. See src/b.ts:12.';

    expect(requireCitation(context, reply)).toBe(reply);
  });

  test.each([
    ['a diff prefix', 'b/src/b.ts:12'],
    ['two spellings of it', 'src/b.ts:12 and b/src/b.ts:12'],
  ])(
    'a shared basename resolves through the full path the reply names in %s',
    (_name, hint) => {
      const {context} = contextWith({'src/b.ts': regular(20)}, ['src/b.ts']);
      const reply = `REFUTED: the guard at b.ts:12 rejects it. See ${hint}.`;

      expect(requireCitation(context, reply)).toBe(reply);
    }
  );

  test('a path under a real top-level b/ folder is looked up as written', () => {
    const {context} = contextWith(
      {'b/lib/util.ts': regular(10), 'lib/util.ts': regular(200)},
      ['b/lib/util.ts', 'lib/util.ts']
    );

    expect(
      isStands(
        requireCitation(
          context,
          'REFUTED: the guard at util.ts:150 rejects it. See b/lib/util.ts:150.'
        )
      )
    ).toBe(true);
  });

  test.each([
    ['a path outside the tree', '/elsewhere/b.ts:12'],
    ['a path outside the tree with no line', '/elsewhere/x/b.ts'],
    ['an untracked path with no line', 'lib/b.ts'],
    ['an untracked path', 'lib/b.ts:12'],
    ['two paths, one of them tracked', 'src/b.ts:12 and ../vendor/b.ts:3'],
  ])(
    'a basename the reply names %s for stands rather than resolve to the one tracked file of that name',
    (_name, hint) => {
      const {context} = contextWith({'src/b.ts': regular(20)}, ['src/b.ts']);

      expect(
        isStands(
          requireCitation(
            context,
            `REFUTED: the guard at b.ts:12 rejects it. Compare ${hint}.`
          )
        )
      ).toBe(true);
    }
  );

  describe('when three tracked files share the basename, one at the root', () => {
    const shared = {
      'b.ts': regular(50),
      'lib/b.ts': regular(10),
      'src/b.ts': regular(60),
    };

    test.each([
      ['a tracked path too short for the line', 'lib/b.ts:40'],
      ['an untracked path', 'vendor/b.ts:40'],
    ])(
      'a refute the reply hints with %s stands rather than resolve to another file',
      (_name, hint) => {
        const {context} = contextWith(shared, Object.keys(shared));

        expect(
          isStands(
            requireCitation(
              context,
              `REFUTED: the guard at b.ts:40 rejects it. See ${hint}.`
            )
          )
        ).toBe(true);
      }
    );

    test('a refute that names no path for the basename stands', () => {
      const {context} = contextWith(shared, Object.keys(shared));

      expect(
        isStands(requireCitation(context, 'REFUTED: the guard at b.ts:40.'))
      ).toBe(true);
    });

    test.each(['./b.ts:40', '/tree/b.ts:40'])(
      'an explicit top-level path %s is looked up as written',
      (cited) => {
        const {context} = contextWith(shared, Object.keys(shared));
        const reply = `REFUTED: the guard at ${cited} rejects it.`;

        expect(requireCitation(context, reply)).toBe(reply);
      }
    );
  });

  test.each(['./b.ts:40', '/tree/b.ts:40'])(
    'a shared basename resolves through the explicit top-level path %s the reply names',
    (hint) => {
      const shared = {
        'b.ts': regular(50),
        'lib/b.ts': regular(10),
        'src/b.ts': regular(60),
      };
      const {context} = contextWith(shared, Object.keys(shared));
      const reply = `REFUTED: the guard at b.ts:40 rejects it. See ${hint}.`;

      expect(requireCitation(context, reply)).toBe(reply);
    }
  );

  test('a basename the reply names as an untracked top-level path stands rather than resolve to the one tracked file of that name', () => {
    const {context} = contextWith({'src/b.ts': regular(20)}, ['src/b.ts']);

    expect(
      isStands(
        requireCitation(
          context,
          'REFUTED: the guard at b.ts:12 rejects it. See ./b.ts:12.'
        )
      )
    ).toBe(true);
  });

  test('a basename only a root file has resolves to it', () => {
    const {context} = contextWith({'b.ts': regular(20)}, ['b.ts']);
    const reply = 'REFUTED: the guard at b.ts:12 rejects it.';

    expect(requireCitation(context, reply)).toBe(reply);
  });

  test('a named path with no diff prefix to drop is looked up once', () => {
    const {context, spawned} = contextWith({'src/b.ts': regular(20)}, [
      'src/b.ts',
    ]);

    requireCitation(context, 'REFUTED: the guard at b.ts:12. See lib/b.ts:12.');

    expect(
      spawned.filter(
        (args) => args.includes('ls-tree') && args.at(-1) === 'lib/b.ts'
      )
    ).toHaveLength(1);
  });

  test('checks only the first few citations', () => {
    const {context, spawned} = contextWith({});
    const tokens = Array.from({length: 30}, (_, index) => `src/f${index}.ts:1`);

    requireCitation(context, `REFUTED: ${tokens.join(' ')}`);

    expect(spawned.length).toBeLessThanOrEqual(6);
  });
});
