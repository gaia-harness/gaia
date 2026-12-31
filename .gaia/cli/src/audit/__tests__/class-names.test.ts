import ts from 'typescript';
import {describe, expect, test} from 'vitest';
import {isCommentOnly, isCommentOrClassOnly} from '../comment-only.js';

const compare = (before: string, after: string, file = 'src/a.tsx'): boolean =>
  isCommentOrClassOnly(ts, {after, before, file});

const withImport = (text: string): string =>
  `import {clsx, cn, cva, twMerge} from '~/utils';\n${text}`;

describe('isCommentOrClassOnly', () => {
  test.each([
    [
      'className',
      'const a = <p className="text-sm">Hi</p>;\n',
      'const a = <p className="text-base">Hi</p>;\n',
    ],
    [
      'class',
      'const a = <p class="text-sm">Hi</p>;\n',
      'const a = <p class="text-base">Hi</p>;\n',
    ],
    [
      'className in braces',
      "const a = <p className={'text-sm'}>Hi</p>;\n",
      "const a = <p className={'text-base'}>Hi</p>;\n",
    ],
    [
      'an element shown on a condition',
      'const a = isOpen && <p className="text-sm">Hi</p>;\n',
      'const a = isOpen && <p className="text-base">Hi</p>;\n',
    ],
    ...['clsx', 'cn', 'cva', 'twMerge'].map((name) => [
      name,
      withImport(`const a = ${name}('text-sm', other);\n`),
      withImport(`const a = ${name}('text-base', other);\n`),
    ]),
    [
      'a call inside className',
      withImport("const a = <p className={cn('p-1', size)} />;\n"),
      withImport("const a = <p className={cn('p-2', size)} />;\n"),
    ],
    [
      'a call inside a call',
      withImport("const a = cn(cva('p-1')(), twMerge('p-1', size));\n"),
      withImport("const a = cn(cva('p-1')(), twMerge('p-2', size));\n"),
    ],
    [
      'className beside a comment',
      '// a\nconst a = <p className="text-sm">Hi</p>;\n',
      '// b\nconst a = <p className="text-base">Hi</p>;\n',
    ],
  ])('a change to %s is not code', (_kind, before = '', after = '') => {
    expect(compare(before, after)).toBe(true);
  });

  test.each([
    [
      'a class chosen by a ternary',
      "const a = <p className={isOpen ? 'a' : 'b'} />;\n",
      "const a = <p className={isOpen ? 'a' : 'c'} />;\n",
    ],
    [
      'a class chosen by &&',
      withImport("const a = cn('p-1', isOpen && 'a');\n"),
      withImport("const a = cn('p-1', isOpen && 'b');\n"),
    ],
    [
      'a class held in an object key',
      withImport("const a = clsx({'a': isOpen});\n"),
      withImport("const a = clsx({'b': isOpen});\n"),
    ],
    [
      'a class in a template expression',

      'const a = <p className={`p-1 ${size}`} />;\n',

      'const a = <p className={`p-2 ${size}`} />;\n',
    ],
    [
      'a call chosen by a ternary',
      withImport("const a = isOpen ? cn('a') : cn('b');\n"),
      withImport("const a = isOpen ? cn('a') : cn('c');\n"),
    ],
    [
      'a class held in a variable',
      "const size = 'text-sm';\n",
      "const size = 'text-base';\n",
    ],
    [
      'another attribute',
      '<a className="p-1" href="/a" />;\n',
      '<a className="p-1" href="/b" />;\n',
    ],
    [
      'a className that is added',
      'const a = <p>Hi</p>;\n',
      'const a = <p className="p-1">Hi</p>;\n',
    ],
    [
      'a function of the same name the file declares',
      "const cn = (key: string) => remove(key);\ncn('a');\n",
      "const cn = (key: string) => remove(key);\ncn('b');\n",
    ],
    [
      'a function of another name imported as a class function',
      "import {remove as cn} from './db';\nconst a = cn('a');\n",
      "import {remove as cn} from './db';\nconst a = cn('b');\n",
    ],
    [
      'an import an inner parameter hides',
      withImport("each((cn) => { const a = cn('a'); });\n"),
      withImport("each((cn) => { const a = cn('b'); });\n"),
    ],
    [
      'a call whose result is compared',
      withImport("const a = cn('a') === size;\n"),
      withImport("const a = cn('b') === size;\n"),
    ],
    [
      'a call whose result another function reads',
      withImport("find(cn('a'));\n"),
      withImport("find(cn('b'));\n"),
    ],
    [
      'a call whose result is destructured into an object',
      withImport("const {length} = cn('a b');\n"),
      withImport("const {length} = cn('a b c');\n"),
    ],
    [
      'a call whose result is destructured into an array',
      withImport("const [first] = cn('a');\n"),
      withImport("const [first] = cn('b');\n"),
    ],
    [
      'a method named like a class function',
      withImport("const a = store.cn('a');\n"),
      withImport("const a = store.cn('b');\n"),
    ],
    [
      'an attribute that only ends like a class',
      '<Page data-class="a" />;\n',
      '<Page data-class="b" />;\n',
    ],
    [
      'the element a class is on',
      '<p className="a" />;\n',
      '<b className="b" />;\n',
    ],
    [
      'a string beside a class of the same text',
      '<p className="a" id="a" />;\n',
      '<p className="b" id="b" />;\n',
    ],
    [
      'a comment a tool reads, beside a class',
      '// eslint-disable-next-line x -- y\nconst a = <p className="a" />;\n',
      'const a = <p className="b" />;\n',
    ],
    [
      'a deprecation the lint rule reads',
      '/** @deprecated */\nexport const a = 1;\n',
      'export const a = 1;\n',
    ],
    [
      'a React Doctor directive',
      '// react-doctor-disable-next-line x\nconst a = 1;\n',
      'const a = 1;\n',
    ],
    [
      'a line-limit exemption',
      '// gaia-line-limit: exempt until this file is split\nexport const a = 1;\n',
      'export const a = 1;\n',
    ],
    [
      'a Jest environment',
      '// @jest-environment node\nexport const a = 1;\n',
      '// @jest-environment jsdom\nexport const a = 1;\n',
    ],
    [
      'a Node coverage directive',
      '/* node:coverage ignore next */\nconst a = 1;\n',
      'const a = 1;\n',
    ],
    [
      'a Stryker directive',
      '// Stryker disable next-line all\nconst a = 1;\n',
      'const a = 1;\n',
    ],
    [
      'the text beside a class',
      '<p className="text-sm">Hi</p>;\n',
      '<p className="text-base">Bye</p>;\n',
    ],
  ])('a change to %s is code', (_kind, before, after) => {
    expect(compare(before, after)).toBe(false);
  });

  test('the comment-only proof still counts a class as code', () => {
    expect(
      isCommentOnly(ts, {
        after: 'const a = <p className="text-base" />;\n',
        before: 'const a = <p className="text-sm" />;\n',
        file: 'src/a.tsx',
      })
    ).toBe(false);
  });
});
