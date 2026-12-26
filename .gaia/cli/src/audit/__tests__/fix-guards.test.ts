import {describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {APPROVED_WORDING_HEADING, bodySection} from '../approved-wording.js';
import {
  approvedLines,
  approvedWordingCheck,
  askAboutApprovedWording,
} from '../fix-guards.js';
import {changedByBranch} from '../fix-siblings.js';
import {
  APPROVED_SENTENCE,
  commitFile,
  context,
  git,
  repository,
  useScratchRepository,
  write,
} from './fix-guards-world.js';
import {finding} from './fix-world.js';

useScratchRepository();

describe('changedByBranch', () => {
  test("leaves out what only an audit run's fix commits changed", () => {
    const flow = context('');
    const base = spawnSync(
      'git',
      ['-C', repository.root, 'rev-parse', 'HEAD'],
      {
        encoding: 'utf8',
      }
    ).stdout.trim();

    commitFile('src/authored.ts', 'fix(audit): log who did what');
    commitFile('src/earlier.ts', 'fix(audit): address review findings');
    commitFile('src/later.ts', 'docs: describe it');

    expect(changedByBranch({...flow, base})).toEqual(
      new Set(['src/authored.ts', 'src/later.ts'])
    );
  });
});

const approvedWording = (description: string): string =>
  bodySection(description, APPROVED_WORDING_HEADING);

describe('bodySection', () => {
  test('takes the section verbatim up to the next level-two heading', () => {
    expect(
      approvedWording(
        `Intro.\n\n## Approved wording\n\n> ${APPROVED_SENTENCE}\n\n## Test plan\n\nRun it.`
      )
    ).toBe(`> ${APPROVED_SENTENCE}`);
  });

  test('keeps a level-two line inside a fenced block in the section', () => {
    expect(
      approvedWording(
        '## Approved wording\n\n```markdown\n## Heading in a sample\n```\n\nAfter the fence.\n\n## Test plan\n'
      )
    ).toBe('```markdown\n## Heading in a sample\n```\n\nAfter the fence.');
  });

  test('is empty when the body has no such section', () => {
    expect(approvedWording('## Summary\n\nText.')).toBe('');
  });

  test('finds the heading in any case, and not inside a fenced sample', () => {
    expect(
      approvedWording(
        `\`\`\`markdown\n## Approved wording\nSample.\n\`\`\`\n\n## Approved Wording\n\n${APPROVED_SENTENCE}\n`
      )
    ).toBe(APPROVED_SENTENCE);
  });

  test.each([
    ['an inline code span', '```ts foo``` is renamed.'],
    ['a line indented four spaces', '    ```'],
    ['a fence never closed', '```markdown'],
  ])('still finds the section after %s', (_name, line) => {
    expect(
      approvedWording(
        `## Summary\n\n${line}\n\n## Approved wording\n\n${APPROVED_SENTENCE}\n`
      )
    ).toBe(APPROVED_SENTENCE);
  });

  const sample = '```markdown\n## Approved wording\nSample.\n```';

  test('a fence never closed leaves the closed fences before it hiding their samples', () => {
    expect(
      approvedWording(
        `${sample}\n\n\`\`\`\n\n## Approved wording\n\n${APPROVED_SENTENCE}\n`
      )
    ).toBe(APPROVED_SENTENCE);
    expect(approvedWording(`${sample}\n\n\`\`\`\n`)).toBe('');
  });

  test('a fence never closed in the section leaves a closed fence after it hiding its heading line', () => {
    const section =
      '~~~\n\n```markdown\n## Heading in a sample\n```\n\nAfter the fence.';

    expect(approvedWording(`## Approved wording\n\n${section}\n`)).toBe(
      section
    );
  });
});

describe('approvedLines', () => {
  test('strips quote and list markers and drops lines too short to prove anything', () => {
    expect(
      approvedLines(`> ${APPROVED_SENTENCE}\n- Keep the flag.\n1. Short\n`)
    ).toEqual([APPROVED_SENTENCE, 'Keep the flag.']);
  });
});

describe('approvedWordingCheck', () => {
  test('passes while every approved line in HEAD is still in the tree', () => {
    write('wiki/page.md', `# Page\n\nNew intro.\n\n${APPROVED_SENTENCE}\n`);

    expect(
      approvedWordingCheck(context(`> ${APPROVED_SENTENCE}\n`))
    ).toBeUndefined();
  });

  test('finds the file holding an approved line with git colour forced on', () => {
    git('config', 'color.ui', 'always');
    write('wiki/page.md', '# Page\n\nThe audit reviews what changed.\n');

    const problem = approvedWordingCheck(context(`> ${APPROVED_SENTENCE}\n`));

    expect(problem?.guard).toEqual({
      kind: 'approved-wording',
      lines: [APPROVED_SENTENCE],
    });
  });

  test('fails when the fix rewords an approved line', () => {
    write('wiki/page.md', '# Page\n\nThe audit reviews what changed.\n');

    const problem = approvedWordingCheck(context(`> ${APPROVED_SENTENCE}\n`));

    expect(problem?.guard).toEqual({
      kind: 'approved-wording',
      lines: [APPROVED_SENTENCE],
    });
  });

  test('a line HEAD never held is not the fix to answer for, and is recorded as unchecked', () => {
    const flow = context('A sentence nobody committed yet.\n');

    expect(approvedWordingCheck(flow)).toBeUndefined();
    expect(flow.state.leftovers.map(({summary}) => summary)).toEqual([
      expect.stringContaining('A sentence nobody committed yet.'),
    ]);
  });

  test('a short line no file holds is recorded for a person, a fence is not', () => {
    const flow = context('Run it now.\n```bash\n---\n');

    expect(approvedWordingCheck(flow)).toBeUndefined();
    expect(flow.state.leftovers.map(({summary}) => summary)).toEqual([
      'approved wording found in no file, so no fix is checked against it: "Run it now."',
    ]);
  });

  test('fails when the fix rewords a short approved line', () => {
    write('wiki/page.md', '# Page\n\n## Run it now.\n');
    git('commit', '-q', '-a', '-m', 'heading');
    write('wiki/page.md', '# Page\n\n## Run it later.\n');

    expect(approvedWordingCheck(context('## Run it now.\n'))?.guard).toEqual({
      kind: 'approved-wording',
      lines: ['Run it now.'],
    });
  });

  test('a short inline code span is wording, not a fence', () => {
    write('wiki/page.md', '# Page\n\n```ci```\n');
    git('commit', '-q', '-a', '-m', 'span');
    write('wiki/page.md', '# Page\n');

    expect(approvedWordingCheck(context('```ci```\n'))?.guard).toEqual({
      kind: 'approved-wording',
      lines: ['```ci```'],
    });
  });

  test('a short line many files hold is not the fix to answer for', () => {
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      write(`scripts/${name}.sh`, 'if true; then\n  :\nfi\n');
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'scripts');
    write('scripts/a.sh', ':\n');

    const flow = context('```bash\nfi\n```\n');

    expect(approvedWordingCheck(flow)).toBeUndefined();
    expect(flow.state.leftovers.map(({summary}) => summary)).toEqual([
      'approved wording found in more than 5 files, so no fix is checked against it: "fi"',
    ]);
  });

  test('a line the file wraps is still checked, and surviving elsewhere does not excuse it', () => {
    const wrapped =
      'The audit reviews only what changed\nsince its last record.';

    write('wiki/page.md', `# Page\n\n${wrapped}\n`);
    git('commit', '-q', '-a', '-m', 'wrap');
    write('wiki/page.md', '# Page\n\nThe audit reviews what changed.\n');
    write('wiki/other.md', `${APPROVED_SENTENCE}\n`);

    expect(
      approvedWordingCheck(context(`> ${APPROVED_SENTENCE}\n`))?.guard
    ).toEqual({kind: 'approved-wording', lines: [APPROVED_SENTENCE]});
  });

  test('turns the abandoned fix findings into questions, each left open', () => {
    const major = finding({severity: 'Major'});
    const minor = finding({id: 'review#2', severity: 'Minor'});

    askAboutApprovedWording([major, minor], [APPROVED_SENTENCE]);

    expect([major.outcome, minor.outcome]).toEqual(['open', 'open']);
    expect(major.question).toContain(APPROVED_SENTENCE);
  });

  test('asks only about the finding whose repair touched the approved text', () => {
    const touching = finding({file: 'wiki/page.md'});
    const other = finding({id: 'review#2'});

    expect(
      askAboutApprovedWording(
        [touching, other],
        [APPROVED_SENTENCE],
        (candidate) => candidate.file === 'wiki/page.md'
      )
    ).toEqual([touching]);
    expect(other.question).toBeUndefined();
  });
});
