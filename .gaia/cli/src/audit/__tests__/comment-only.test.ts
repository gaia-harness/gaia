import ts from 'typescript';
import {describe, expect, test} from 'vitest';
import {isCommentOnly} from '../comment-only.js';

const compare = (before: string, after: string, file = 'src/a.ts'): boolean =>
  isCommentOnly(ts, {after, before, file});

const page = (text: string): string => `const a = <p>${text}</p>;\n`;

describe('isCommentOnly', () => {
  test.each([
    ['a comment above a line', '// Adds one\nadd(1);\n', 'add(1);\n'],
    ['a trailing comment', 'add(1); // one\n', 'add(1); // two\n'],
    [
      'a JSDoc block',
      '/** Adds. */\nconst add = () => 1;\n',
      '/** Sums. */\nconst add = () => 1;\n',
    ],
    [
      'a comment inside an empty block',
      'try { go(); } catch { /* ignored */ }\n',
      'try { go(); } catch { /* best effort */ }\n',
    ],
    ['a comment that ends the file', 'add(1);\n// end\n', 'add(1);\n'],
  ])('a change to %s is comments only', (_kind, before, after) => {
    expect(compare(before, after)).toBe(true);
  });

  test.each([
    ['one line of code beside a comment', '// a\nadd(1);\n', '// b\nadd(2);\n'],
    ['a string that looks like a comment', "x('// a');\n", "x('// b');\n"],
    [
      'a line break that ends a return',
      'f(() => { return /*\n*/ 1; });\n',
      'f(() => { return 1; });\n',
    ],
    [
      'a lint directive',
      '// eslint-disable-next-line no-console\nlog(1);\n',
      'log(1);\n',
    ],
    [
      'a tag that keeps an unused export',
      '/** @public */\nexport const a = 1;\n',
      'export const a = 1;\n',
    ],
    [
      'a Turbopack magic comment',
      'const a = import(/* turbopackIgnore: true */ name);\n',
      'const a = import(name);\n',
    ],
    [
      'the line a directive covers',
      '// @ts-expect-error -- untyped\n// why\nlog(1);\n',
      '// @ts-expect-error -- untyped\nlog(1);\n',
    ],
    [
      'the shebang',
      '#!/usr/bin/env node\nadd(1);\n',
      '#!/usr/bin/env bun\nadd(1);\n',
    ],
    ['a text that does not parse', '// a\nadd(1;\n', '// b\nadd(1;\n'],
  ])('a change to %s is a code change', (_kind, before, after) => {
    expect(compare(before, after)).toBe(false);
  });

  test('text in JSX is code, and so is the white space around it', () => {
    expect(compare(page('// a'), page('// b'), 'src/a.tsx')).toBe(false);
    expect(compare(page('<b /> a'), page('<b />a'), 'src/a.tsx')).toBe(false);
  });

  test('a JSDoc type is code in JavaScript, which the typecheck reads', () => {
    const before = '/** @type {string} */\nlet a;\n';
    const after = '/** @type {number} */\nlet a;\n';

    expect(compare(before, after, 'src/a.js')).toBe(false);
    expect(compare(before, after, 'src/a.ts')).toBe(true);
  });

  test.each(['src/a.css', 'src/__fixtures__/a.ts', 'test-fixtures/a.ts'])(
    'the comments of %s are never told from its code',
    (file) => {
      expect(compare('/* a */\n', '/* b */\n', file)).toBe(false);
    }
  );
});
