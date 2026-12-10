import {describe, expect, test} from 'vitest';
import {whyNotProse} from '../prose-only.js';

const proven = (
  file: string,
  before: string,
  after: string,
  isInstruction = false
): string | undefined => whyNotProse({after, before, file, isInstruction});

describe('whyNotProse: changes that are prose only', () => {
  test.each([
    ['a Markdown page', 'wiki/a.md', 'Old.\n', 'New.\n'],
    [
      'a TypeScript line comment',
      'a.ts',
      'const a = 1; // one\n',
      'const a = 1; // the first\n',
    ],
    [
      'a TypeScript block comment',
      'a.ts',
      '/** Reads. */\nexport const a = 1;\n',
      '/**\n * Reads once.\n */\nexport const a = 1;\n',
    ],
    [
      'a shell comment',
      'a.sh',
      '#!/usr/bin/env bash\n# old\necho "#not"\n',
      '#!/usr/bin/env bash\n# new\necho "#not"\n',
    ],
    ['a YAML comment', 'a.yml', 'a: 1 # old\n', 'a: 1 # new\n'],
  ])('%s', (_kind, file, before, after) => {
    expect(proven(file, before, after)).toBeUndefined();
  });
});

describe('whyNotProse: changes that are not', () => {
  test.each([
    ['code', 'a.ts', 'const a = 1;\n', 'const a = 2;\n', 'a.ts changes code'],
    [
      'a string that looks like a comment',
      'a.ts',
      "const a = '// x';\n",
      "const a = '// y';\n",
      'a.ts changes code',
    ],
    [
      'a URL in a template literal',
      'a.ts',
      // eslint-disable-next-line no-template-curly-in-string -- a template literal inside the source text under test, not a template
      'const u = `http://a/${b}`;\n',
      // eslint-disable-next-line no-template-curly-in-string -- a template literal inside the source text under test, not a template
      'const u = `http://c/${b}`;\n',
      'a.ts changes code',
    ],
    [
      'a regular expression holding a slash pair',
      'a.ts',
      'const r = /a\\/\\/b/;\n',
      'const r = /a\\/\\/c/;\n',
      'a.ts changes code',
    ],
    [
      'a lint directive',
      'a.ts',
      'const a = 1;\n',
      '// eslint-disable-next-line no-console -- x\nconst a = 1;\n',
      'a.ts changes a directive comment',
    ],
    [
      'a JSDoc type in JavaScript',
      'a.js',
      '/** A. */\nconst a = 1;\n',
      '/** @type {string} */\nconst a = 1;\n',
      'a.js changes a directive comment',
    ],
    [
      'a shellcheck directive',
      'a.sh',
      'echo hi\n',
      '# shellcheck disable=SC2086\necho hi\n',
      'a.sh changes a directive comment',
    ],
    [
      'a heredoc body',
      'a.sh',
      'cat <<EOF\n# kept\nEOF\n',
      'cat <<EOF\n# changed\nEOF\n',
      'a.sh changes code',
    ],
    [
      'a YAML block scalar',
      'a.yml',
      'run: |\n  # one\n',
      'run: |\n  # two\n',
      'a.yml changes code',
    ],
    [
      'a file the proof cannot read',
      'a.json',
      '{"a": 1}\n',
      '{"a": 2}\n',
      'a.json is not a file whose comments the proof reads',
    ],
  ])('%s', (_kind, file, before, after, why) => {
    expect(proven(file, before, after)).toBe(why);
  });

  test('instruction prose is never prose only', () => {
    expect(proven('.claude/rules/a.md', 'Old.\n', 'New.\n', true)).toBe(
      '.claude/rules/a.md is instruction prose'
    );
  });

  test('an added or deleted file is never prose only', () => {
    expect(
      whyNotProse({
        after: '// new\n',
        before: undefined,
        file: 'a.ts',
        isInstruction: false,
      })
    ).toBe('a.ts is added or deleted');
  });

  test('text the scanner cannot close is a refusal, not a pass', () => {
    expect(proven('a.ts', 'const a = 1;\n', 'const a = `open;\n')).toBe(
      'a.ts could not be scanned'
    );
  });
});
