import {describe, expect, test} from 'vitest';
import {requireCitation, VERDICT_TEXT_LIMIT} from '../citation.js';
import {flowContext} from './challenge-fixtures.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

type Entry = {content: string; mode: string};

// `entries` is what HEAD holds, keyed by path; an entry's `mode` (`040000` for
// a directory, `120000` for a symlink) is what `ls-tree` reports for it.
const contextWith = (entries: Record<string, Entry>) => {
  const spawned: string[][] = [];
  const effects = fakeEffects({
    onRun: (call) => {
      if (call.command !== 'git') return undefined;
      spawned.push([...call.args]);

      const target = call.args.at(-1) ?? '';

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

  test('checks only the first few citations', () => {
    const {context, spawned} = contextWith({});
    const tokens = Array.from({length: 30}, (_, index) => `src/f${index}.ts:1`);

    requireCitation(context, `REFUTED: ${tokens.join(' ')}`);

    expect(spawned.length).toBeLessThanOrEqual(6);
  });
});
