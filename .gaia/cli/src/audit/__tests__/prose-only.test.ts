import {describe, expect, test} from 'vitest';
import {whyNotProse} from '../prose-only.js';

const proven = (
  file: string,
  before: string,
  after: string
): string | undefined => whyNotProse({after, before, file});

const page = (sentence: string): string =>
  `# Title\n\n---\n<!-- gaia:maintainer-only:start -->\n${sentence}\n\n\`\`\`bash\nrun\n\`\`\`\n<!-- gaia:maintainer-only:end -->\n`;

const steps = (sentence: string): string =>
  `${sentence}\n\n- ~~~bash\n  run\n  ~~~\n`;

describe('whyNotProse: Markdown', () => {
  test.each([
    [
      'a tools line',
      '---\ntools: Read\n---\nBody.\n',
      '---\ntools: Read, Bash\n---\nBody.\n',
    ],
    [
      'a leading blank line that moves the block',
      '---\ntools: Read\n---\nBody.\n',
      '\n---\ntools: Read\n---\nBody.\n',
    ],
  ])('a frontmatter change is refused: %s', (_kind, before, after) => {
    expect(proven('.claude/agents/a.md', before, after)).toBe(
      '.claude/agents/a.md changes its frontmatter'
    );
  });

  test.each([
    '.gaia/tests/forensics/fixtures/a.md',
    '.gaia/cli/src/codify/__tests__/fixtures/a.md',
    'src/__tests__/a.md',
    '.gaia/cli/test-fixtures/residue/recorded-residual-section.md',
    'src/__fixtures__/a.md',
    'src/__snapshots__/a.md',
    'test/a.md',
    '.gaia/tests/a.md',
    'CHANGELOG.md',
    'src/Tests/golden.md',
    'src/Fixtures/a.md',
    'src/spec/a.md',
    'packages/x/testdata/expected.md',
    'src/snapshots/a.md',
    'src/e2e/a.md',
    'wiki/concepts/GitHub Labels.md',
  ])('Markdown that code reads as data is refused: %s', (file) => {
    expect(proven(file, 'Old.\n', 'New.\n')).toBe(
      `${file} is Markdown that code reads as data`
    );
  });

  test.each([
    [
      'a command inside a fence',
      'Run:\n\n```bash\nrm -rf build\n```\n',
      'Run:\n\n```bash\nrm -rf /\n```\n',
    ],
    ['inline code', 'Run `rm -rf build` now.\n', 'Run `rm -rf /` now.\n'],
    [
      'a fence in a blockquote',
      '> ~~~\n> rm -rf build\n> ~~~\n',
      '> ~~~\n> rm -rf /\n> ~~~\n',
    ],
    [
      'a fence in a list item',
      '- ~~~bash\n  rm -rf build\n  ~~~\n',
      '- ~~~bash\n  rm -rf /\n  ~~~\n',
    ],
    ['a fence that never closes', '```\nrm -rf build\n', '```\nrm -rf /\n'],
    [
      'an indented code block',
      'Run:\n\n    rm -rf build\n',
      'Run:\n\n    rm -rf /\n',
    ],
    [
      'an HTML pre block',
      '<pre>\nrm -rf build\n</pre>\n',
      '<pre>\nrm -rf /\n</pre>\n',
    ],
    [
      'an HTML code element',
      'Run <code>rm -rf build</code> now.\n',
      'Run <code>rm -rf /</code> now.\n',
    ],
    [
      'a line after an indented fence line inside a fence',
      '```markdown\n1. Install:\n    ```\n2. Then delete build\n```\n',
      '```markdown\n1. Install:\n    ```\n2. Then delete dist\n```\n',
    ],
    [
      'a line after an indented fence line that opens no fence',
      '    ```\n\n```\n\ndelete build\n\n```\n',
      '    ```\n\n```\n\ndelete dist\n\n```\n',
    ],
    [
      'a fence in a blockquote in a list item',
      '- > ~~~\n  > delete build\n  > ~~~\n',
      '- > ~~~\n  > delete dist\n  > ~~~\n',
    ],
    [
      'a line after a fence line that leaves its list item',
      '- ```\n  run\n```\ndelete build\n',
      '- ```\n  run\n```\ndelete dist\n',
    ],
  ])('a changed code sample is refused: %s', (_kind, before, after) => {
    expect(proven('docs/setup.md', before, after)).toBeDefined();
  });

  test.each(['> ~~~', '- ~~~', '> ```', '- > ~~~'])(
    'the language of a fence in a blockquote or list item is no prose: %s',
    (opener) => {
      const sample = (language: string, sentence: string): string =>
        `${opener}${language}\n\n${sentence}\n`;

      expect(
        proven('docs/a.md', sample('bash', 'Old.'), sample('sh', 'Old.'))
      ).toBeDefined();
    }
  );

  test('a reworded sentence beside an unchanged fence in a list item is prose only', () => {
    expect(proven('docs/a.md', steps('Old.'), steps('New.'))).toBeUndefined();
  });

  test('a reworded Markdown page is prose only', () => {
    expect(proven('wiki/a.md', 'Old.\n', 'New.\n')).toBeUndefined();
  });

  test.each([
    [
      'a TypeScript comment',
      'a.ts',
      'const a = 1; // one\n',
      'const a = 1; // the first\n',
    ],
    ['a shell comment', 'a.sh', '# old\nrun\n', '# new\nrun\n'],
    ['a YAML comment', 'a.yml', 'a: 1 # old\n', 'a: 1 # new\n'],
    ['an MDX page', 'a.mdx', 'Old.\n', 'New.\n'],
  ])(
    'a comment-only change outside Markdown is refused: %s',
    (_kind, file, before, after) => {
      expect(proven(file, before, after)).toBe(`${file} is not Markdown`);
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
});
