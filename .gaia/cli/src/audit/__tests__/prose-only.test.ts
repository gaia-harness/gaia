import {describe, expect, test} from 'vitest';
import {whyNotProse} from '../prose-only.js';

const proven = (
  file: string,
  before: string,
  after: string
): string | undefined => whyNotProse({after, before, file});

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
    [
      'a whole-line YAML comment added',
      'a.yml',
      'a:\n  b: 1\n',
      'a:\n  # new\n  b: 1\n',
    ],
    [
      'a directive moved only across a blank line',
      'a.ts',
      '// eslint-disable-next-line no-console -- x\nconst a = 1;\n',
      '\n// eslint-disable-next-line no-console -- x\nconst a = 1;\n',
    ],
    [
      'a comment reworded below a whole-file directive',
      'a.ts',
      '/* eslint-disable no-console */\n/** Module doc. */\nexport const a = 1;\n',
      '/* eslint-disable no-console */\n/**\n * Module doc.\n */\nexport const a = 1;\n',
    ],
    [
      'shell re-indentation around a comment',
      'a.sh',
      'if x; then\n  run\nfi\n',
      'if x; then\n    # why\n    run\nfi\n',
    ],
  ])('%s', (_kind, file, before, after) => {
    expect(proven(file, before, after)).toBeUndefined();
  });
});

const page = (sentence: string): string =>
  `# Title\n\n---\n<!-- gaia:maintainer-only:start -->\n${sentence}\n\n\`\`\`bash\nrun\n\`\`\`\n<!-- gaia:maintainer-only:end -->\n`;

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
      'a workflow lint suppression',
      'a.yml',
      'a: 1\n',
      '# zizmor: ignore[template-injection]\na: 1\n',
      'a.yml changes a directive comment',
    ],
    [
      'a Renovate annotation',
      'a.yml',
      'a: 1\n',
      '# renovate: datasource=npm depName=x\na: 1\n',
      'a.yml changes a directive comment',
    ],
    ...[
      'stylelint-disable',
      'markdownlint-disable-next-line',
      'yamllint disable-line',
      'pylint: disable=x',
      'hadolint ignore=DL3008',
      'noqa',
      'gitleaks:allow',
      'pragma: allowlist secret',
      'nosemgrep: javascript.express.security.audit.xss',
      'NOSONAR',
      'checkov:skip=CKV_GHA_7',
      'kics-scan ignore-line',
      'lgtm[js/xss]',
      'codeql[js/xss]',
      'cspell:disable',
      'spellchecker:disable',
    ].map((marker) => [
      `the \`${marker}\` marker`,
      'a.yml',
      'a: 1\n',
      `a: 1 # ${marker}\n`,
      'a.yml changes a directive comment',
    ]),
    [
      'a bundler ignore comment',
      'a.ts',
      'const a = import(/* the path */ b);\n',
      'const a = import(/* @vite-ignore */ b);\n',
      'a.ts changes a directive comment',
    ],
    [
      'a shellcheck directive',
      'a.sh',
      'echo hi\n',
      '# shellcheck disable=SC2086\necho hi\n',
      'a.sh changes a directive comment',
    ],
    [
      'a lint directive moved to another line',
      'a.ts',
      '// eslint-disable-next-line no-console -- x\nconst a = 1;\nconst b = 2;\n',
      'const a = 1;\n// eslint-disable-next-line no-console -- x\nconst b = 2;\n',
      'a.ts changes a directive comment',
    ],
    [
      'a plain comment removed from between a next-line directive and its code',
      'a.ts',
      '// eslint-disable-next-line no-console -- x\n// note\nconsole.log(a);\n',
      '// eslint-disable-next-line no-console -- x\nconsole.log(a);\n',
      'a.ts changes a directive comment',
    ],
    [
      'a blank line removed from between a next-line directive and its code',
      'a.ts',
      '// eslint-disable-next-line no-console -- x\n\nconsole.log(a);\n',
      '// eslint-disable-next-line no-console -- x\nconsole.log(a);\n',
      'a.ts changes a directive comment',
    ],
    [
      'a comment added between a shellcheck directive and its command',
      'a.sh',
      '# shellcheck disable=SC2086\necho $a\n',
      '# shellcheck disable=SC2086\n# note\necho $a\n',
      'a.sh changes a directive comment',
    ],
    [
      'a plain comment removed after a YAML next-line directive',
      'a.yml',
      '# yamllint disable-line rule:line-length\n# note\na: 1\n',
      '# yamllint disable-line rule:line-length\na: 1\n',
      'a.yml changes a directive comment',
    ],
    [
      'a line directive moved from its own line onto the code line above',
      'a.ts',
      'foo();\n// eslint-disable-line no-console\n',
      'foo(); // eslint-disable-line no-console\n',
      'a.ts changes a directive comment',
    ],
    [
      'a shellcheck directive moved to another command',
      'a.sh',
      '# shellcheck disable=SC2086\necho $a\necho $b\n',
      'echo $a\n# shellcheck disable=SC2086\necho $b\n',
      'a.sh changes a directive comment',
    ],
    [
      'a YAML directive moved to another key',
      'a.yml',
      '# gaia-lint-ignore x: y\na: 1\nb: 2\n',
      'a: 1\n# gaia-lint-ignore x: y\nb: 2\n',
      'a.yml changes a directive comment',
    ],
    [
      'a `#` after an escaped quote in a shell ANSI-C string',
      'a.sh',
      "echo $'x\\' #y'\n",
      "echo $'x\\' #rm -rf'\n",
      'a.sh changes code',
    ],
    [
      'a `#` after an escaped quote in a YAML double-quoted scalar',
      'a.yml',
      'a: "x \\" # y"\n',
      'a: "x \\" # z"\n',
      'a.yml changes code',
    ],
    [
      'a `#` joined to a command substitution',
      'a.sh',
      'echo $(date)#v1\n',
      'echo $(date)#v2\n',
      'a.sh could not be scanned',
    ],
    [
      'a `#` a continuation joins to a command substitution',
      'a.sh',
      'echo $(date)\\\n#v1\n',
      'echo $(date)\\\n#v2\n',
      'a.sh could not be scanned',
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
      'YAML indentation',
      'a.yml',
      'a:\n  b: 1\n  c: 2\n',
      'a:\n  b: 1\nc: 2\n',
      'a.yml changes code',
    ],
    [
      'whitespace inside a TypeScript string',
      'a.ts',
      "const a = 'x  y';\n",
      "const a = 'x y';\n",
      'a.ts changes code',
    ],
    [
      'indentation inside a template literal',
      'a.ts',
      'const a = `x\n  y`;\n',
      'const a = `x\ny`;\n',
      'a.ts changes code',
    ],
    [
      'whitespace inside a shell string',
      'a.sh',
      'echo "x  y"\n',
      'echo "x y"\n',
      'a.sh changes code',
    ],
    [
      'code after a URL in JSX text',
      'a.tsx',
      'const a = <p>See https://docs</p>;\n',
      'const a = <p>See https://other</p>;\n',
      'a.tsx holds JSX, whose comments the proof cannot tell from text',
    ],
    [
      'an MDX page',
      'a.mdx',
      'Old.\n',
      'New.\n',
      'a.mdx is not a file whose comments the proof reads',
    ],
    [
      'a triple-slash directive',
      'a.ts',
      '/// <reference types="vite/client" />\n',
      '/// <reference types="node" />\n',
      'a.ts changes a directive comment',
    ],
    [
      'a file the proof cannot read',
      'a.json',
      '{"a": 1}\n',
      '{"a": 2}\n',
      'a.json is not a file whose comments the proof reads',
    ],
    [
      'a comment added inside a shell continuation',
      'a.sh',
      'rm -rf "$d" \\\n--one-file-system\n',
      'rm -rf "$d" \\\n# why\n--one-file-system\n',
      'a.sh changes code',
    ],
    [
      'a `#` line a continuation joins to the previous word',
      'a.sh',
      'echo a\\\n#x\n',
      'echo a\\\n#y\n',
      'a.sh changes code',
    ],
    [
      'a shell file converted from CRLF line endings',
      'a.sh',
      'echo hi\r\n',
      'echo hi\n',
      'a.sh changes code',
    ],
    [
      'a no-break space replaced by a space in shell',
      'a.sh',
      'run a b\n',
      'run a b\n',
      'a.sh changes code',
    ],
    [
      'a block comment losing the line break inside it',
      'a.ts',
      'return /*\n*/ x;\n',
      'return /* */ x;\n',
      'a.ts changes code',
    ],
    [
      'an ESLint inline config comment',
      'a.ts',
      'const a = 1;\n',
      '/* eslint no-restricted-imports: off */\nconst a = 1;\n',
      'a.ts changes a directive comment',
    ],
  ])('%s', (_kind, file, before, after, why) => {
    expect(proven(file, before, after)).toBe(why);
  });

  test.each([
    [
      'a shell command argument',
      'a.sh',
      'rm -r build\n',
      'rm -r dist\n',
      'a.sh',
    ],
    [
      'a shell command commented out',
      'a.sh',
      'set -e\ncheck\n',
      'set -e\n# check\n',
      'a.sh',
    ],
    [
      'a shell command uncommented',
      'a.sh',
      '# rm -rf build\n',
      'rm -rf build\n',
      'a.sh',
    ],
    [
      'a shell command changed with its comment',
      'a.sh',
      'run --safe # old\n',
      'run --force # new\n',
      'a.sh',
    ],
    ['a YAML value', 'a.yml', 'a: read\n', 'a: write\n', 'a.yml'],
    [
      'a YAML key commented out',
      'a.yml',
      'a: 1\nb: 2\n',
      'a: 1\n# b: 2\n',
      'a.yml',
    ],
    [
      'a `#` after an escaped blank',
      'a.sh',
      'echo a\\ #b\n',
      'echo a\\ #c\n',
      'a.sh',
    ],
    [
      'a heredoc body under a backslash-quoted delimiter',
      'a.sh',
      'cat <<\\EOF\n# one\nEOF\n',
      'cat <<\\EOF\n# two\nEOF\n',
      'a.sh',
    ],
    [
      'a `#` in a string nested in a quoted command substitution',
      'a.sh',
      'x="$(echo " # one")"\n',
      'x="$(echo " # two")"\n',
      'a.sh',
    ],
    [
      'a `#` in a parameter expansion default',
      'a.sh',
      // eslint-disable-next-line no-template-curly-in-string -- shell source text under test, not a template
      'echo ${a:- #one}\n',
      // eslint-disable-next-line no-template-curly-in-string -- shell source text under test, not a template
      'echo ${a:- #two}\n',
      'a.sh',
    ],
    [
      'a YAML block scalar with an indentation and chomping indicator',
      'a.yml',
      'run: |2-\n  # one\n',
      'run: |2-\n  # two\n',
      'a.yml',
    ],
    [
      'an anchored YAML block scalar',
      'a.yml',
      'run: &script |\n  # one\n',
      'run: &script |\n  # two\n',
      'a.yml',
    ],
    [
      'a tagged YAML block scalar',
      'a.yml',
      'run: !!str |\n  # one\n',
      'run: !!str |\n  # two\n',
      'a.yml',
    ],
  ])(
    'a shell or YAML change to program text is refused: %s',
    (_kind, file, before, after, refused) => {
      expect(proven(file, before, after)).toContain(`${refused} `);
    }
  );

  test.each([
    ['a deleted marker', 'A.\n<!-- gaia:maintainer-only:end -->\n', 'A.\n'],
    [
      'a next-line directive moved away from its line',
      '<!-- prettier-ignore -->\n|a|\n',
      '<!-- prettier-ignore -->\n\n|a|\n',
    ],
    [
      'a stand-alone value-set marker moved away from its list',
      '<!-- subset of .gaia/x.json -->\n- a\n',
      '<!-- subset of .gaia/x.json -->\n\n- a\n',
    ],
  ])('a Markdown directive change is refused: %s', (_kind, before, after) => {
    expect(proven('wiki/a.md', before, after)).toBe(
      'wiki/a.md changes a directive comment'
    );
  });

  test.each([
    [
      'a maintainer-only end marker moved past the next paragraph',
      '<!-- gaia:maintainer-only:start -->\nA.\n<!-- gaia:maintainer-only:end -->\n\nB.\n',
      '<!-- gaia:maintainer-only:start -->\nA.\n\nB.\n<!-- gaia:maintainer-only:end -->\n',
    ],
    [
      'a generated-region marker moved above a hand-written paragraph',
      '<!-- gaia:labels:generated-start -->\nRow.\n\nHand.\n<!-- gaia:labels:generated-end -->\n',
      '<!-- gaia:labels:generated-start -->\nRow.\n<!-- gaia:labels:generated-end -->\n\nHand.\n',
    ],
    [
      'text swapped across a marker at an equal line count',
      '<!-- gaia:maintainer-only:start -->\nNote.\n<!-- gaia:maintainer-only:end -->\nPublic.\n',
      '<!-- gaia:maintainer-only:start -->\nPublic.\n<!-- gaia:maintainer-only:end -->\nNote.\n',
    ],
    [
      'a marker moved past a paragraph reworded with it',
      '<!-- gaia:maintainer-only:start -->\nA.\n<!-- gaia:maintainer-only:end -->\nB.\n',
      '<!-- gaia:maintainer-only:start -->\nA.\nB, reworded.\n<!-- gaia:maintainer-only:end -->\n',
    ],
    [
      'a sentence rewrapped across an end marker',
      '<!-- gaia:maintainer-only:start -->\nA.\n<!-- gaia:maintainer-only:end -->\nB. C.\n',
      '<!-- gaia:maintainer-only:start -->\nA. B.\n<!-- gaia:maintainer-only:end -->\nC.\n',
    ],
    [
      'a reworded line moved into a generated region with a line added',
      '<!-- gaia:labels:generated-start -->\nRow.\n<!-- gaia:labels:generated-end -->\nHand.\n',
      '<!-- gaia:labels:generated-start -->\nRow.\nHand, reworded.\n<!-- gaia:labels:generated-end -->\nNew.\n',
    ],
    [
      'a reworded sentence moved across two markers',
      '<!-- gaia:maintainer-only:start -->\nKeep this secret note.\n<!-- gaia:maintainer-only:end -->\nMiddle.\n<!-- gaia:labels:generated-start -->\nRow.\n',
      '<!-- gaia:maintainer-only:start -->\n<!-- gaia:maintainer-only:end -->\nMiddle.\n<!-- gaia:labels:generated-start -->\nKeep this private note.\nRow.\n',
    ],
    [
      'a verbatim sentence moved across a marker past a longer stretch',
      '<!-- gaia:maintainer-only:start -->\nKeep this note.\n<!-- gaia:maintainer-only:end -->\nA longer public paragraph that the moved sentence jumps over.\n',
      '<!-- gaia:maintainer-only:start -->\n<!-- gaia:maintainer-only:end -->\nA longer public paragraph that the moved sentence jumps over.\nKeep this note.\n',
    ],
    [
      'a rule line moved past a line of text',
      'A.\n---\nB.\nC.\n',
      'A.\nB.\n---\nC.\n',
    ],
    [
      'an inline marker moved past text on its own line',
      'Alpha <!-- gaia:maintainer-only:start --> beta gamma.\n',
      'Alpha beta <!-- gaia:maintainer-only:start --> gamma.\n',
    ],
  ])('text moved across a marker is refused: %s', (_kind, before, after) => {
    expect(proven('wiki/a.md', before, after)).toBe(
      'wiki/a.md moves text across a directive comment or a wordless line'
    );
  });

  test.each([
    [
      'a marker moved past a rule line',
      'A.\n---\n<!-- gaia:maintainer-only:start -->\nB.\n',
      'A.\n<!-- gaia:maintainer-only:start -->\n---\nB.\n',
    ],
    [
      'a marker moved past a fence line',
      'A.\n<!-- gaia:maintainer-only:start -->\n```\nB.\n```\n',
      'A.\n```\n<!-- gaia:maintainer-only:start -->\nB.\n```\n',
    ],
    [
      'a fenced example removed in one section and added in another',
      'A.\n```bash\nold\n```\n<!-- prettier-ignore -->\n|a|\n',
      'A.\n<!-- prettier-ignore -->\n|a|\n\n```bash\nnew\n```\n',
    ],
    ['a wordless line added', 'A.\n\nB.\n', 'A.\n\n***\n\nB.\n'],
  ])('a wordless line change is refused: %s', (_kind, before, after) => {
    expect(proven('wiki/a.md', before, after)).toBe(
      'wiki/a.md changes a wordless line or where a directive sits among them'
    );
  });

  test('a wording fix beside fences, rules and markers is prose only', () => {
    expect(
      proven('wiki/a.md', page('Run it once.'), page('Run the check once.'))
    ).toBeUndefined();
  });

  test.each([
    [
      'a line deleted above a marker and another added below it',
      'A.\nStale.\n<!-- prettier-ignore -->\n|a|\n|---|\n',
      'A.\n<!-- prettier-ignore -->\n|a|\n|---|\n\nAdded.\n',
    ],
    [
      'a common word deleted on one side and added on the other',
      'Run the check.\n<!-- prettier-ignore -->\nSee notes.\n',
      'Run check.\n<!-- prettier-ignore -->\nSee the notes.\n',
    ],
  ])('edits on both sides of a marker are prose only: %s', (_k, was, now) => {
    expect(proven('wiki/a.md', was, now)).toBeUndefined();
  });

  test('a sentence reworded beside unmoved markers is prose only', () => {
    expect(
      proven(
        'wiki/a.md',
        '<!-- gaia:maintainer-only:start -->\nOld.\n<!-- gaia:maintainer-only:end -->\n',
        '<!-- gaia:maintainer-only:start -->\nNew.\n<!-- gaia:maintainer-only:end -->\n'
      )
    ).toBeUndefined();
  });

  test('lines added or deleted above an unmoved marker are prose only', () => {
    const marked =
      '<!-- gaia:maintainer-only:start -->\nNote.\n<!-- gaia:maintainer-only:end -->\n';

    expect(
      proven('wiki/a.md', `A.\n${marked}`, `A.\nAdded.\n${marked}`)
    ).toBeUndefined();
    expect(
      proven('wiki/a.md', `A.\nStale.\n${marked}`, `A.\n${marked}`)
    ).toBeUndefined();
  });

  test('an added or deleted file is never prose only', () => {
    expect(
      whyNotProse({
        after: '// new\n',
        before: undefined,
        file: 'a.ts',
      })
    ).toBe('a.ts is added or deleted');
  });

  test('text the scanner cannot close is a refusal, not a pass', () => {
    expect(proven('a.ts', 'const a = 1;\n', 'const a = `open;\n')).toBe(
      'a.ts could not be scanned'
    );
  });
});
