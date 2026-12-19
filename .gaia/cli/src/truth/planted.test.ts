import {describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  PLANTED_CLAIMS,
  PLANTED_RULES,
  PLANTED_SCRIPTS,
} from './fixtures/planted.js';
import {groupBy} from './group-by.js';

const countBy = (names: readonly string[]): Record<string, number> =>
  Object.fromEntries(
    [...groupBy(names, (name) => name)].map(([name, held]) => [
      name,
      held.length,
    ])
  );

describe('the planted text', () => {
  test.each(PLANTED_CLAIMS.map(({path, quote}) => [quote, path]))(
    '%s stands on exactly one line',
    (quote, path) => {
      expect(
        PLANTED_SCRIPTS[path]
          ?.split('\n')
          .filter((line) => line.includes(quote))
      ).toHaveLength(1);
    }
  );

  test.each(Object.entries(PLANTED_SCRIPTS))('%s parses', (_path, text) => {
    expect(() =>
      execFileSync('bash', ['-n'], {input: text, stdio: 'pipe'})
    ).not.toThrow();
  });

  test('holds the cases the checks count', () => {
    const passages = Object.values(PLANTED_RULES).flat();

    expect(
      countBy(
        PLANTED_CLAIMS.filter(({surface}) => surface === 'comment').map(
          ({expected}) => expected
        )
      )
    ).toStrictEqual({correct: 3, delete: 3, trim: 3, untouched: 1});
    expect(
      PLANTED_CLAIMS.filter(({surface}) => surface === 'message')
    ).toHaveLength(1);
    expect(passages.filter(({kind}) => kind !== undefined)).toHaveLength(20);
    expect(passages.filter(({kind}) => kind === undefined)).toHaveLength(20);
    expect(new Set(passages.map(({text}) => text)).size).toBe(40);
  });
});
