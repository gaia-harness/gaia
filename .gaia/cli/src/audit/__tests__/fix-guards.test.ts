import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {approvedWording} from '../approved-wording.js';
import {realEffects} from '../effects.js';
import {
  approvedLines,
  approvedWordingCheck,
  askAboutApprovedWording,
  fixTreeChecks,
  proseOnlyCheck,
} from '../fix-guards.js';
import {runFix} from '../fix.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {ok} from './fake-effects.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const APPROVED_SENTENCE =
  'The audit reviews only what changed since its last record.';

let scratch: string;
let root: string;

const git = (...args: string[]): void => {
  const result = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8'});

  if (result.status !== 0) throw new Error(result.stderr);
};

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
  writeFileSync(path.join(root, file), text);
};

const context = (approved: string): FlowContext => {
  const approvedFile = path.join(scratch, 'approved.md');

  writeFileSync(approvedFile, approved);

  return {
    approvedFile,
    auditFolder: scratch,
    base: 'HEAD',
    briefFile: path.join(scratch, 'brief.md'),
    call: async () => {
      throw new Error('no model call');
    },
    effects: realEffects,
    hasRequirements: false,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: scratch,
    mainRoot: scratch,
    pr: 1,
    preAuditHead: 'HEAD',
    root,
    runFolder: scratch,
    state: emptyAuditState(),
  };
};

beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), 'fix-guards-'));
  root = path.join(scratch, 'repo');
  mkdirSync(root);
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write('wiki/page.md', `# Page\n\n${APPROVED_SENTENCE}\n`);
  write('src/a.ts', 'export const a = 1; // one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  // The merge-base copies that name no protected or enforcement path here.
  mkdirSync(path.join(scratch, '.gaia/scripts'), {recursive: true});
  writeFileSync(
    path.join(scratch, '.gaia/scripts/autonomy-lib.sh'),
    'autonomy_protected_globs() { printf "guarded/**"; }\nautonomy_protected_match() { return 1; }\n'
  );
  writeFileSync(
    path.join(scratch, '.gaia/scripts/audit-fix-verify-state-lib.sh'),
    "ENFORCEMENT_PATHS=('enforced.sh')\n"
  );
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

describe('approvedWording', () => {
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

const notInstruction = (): boolean => false;

const checkAll = (label: string): (string | undefined)[] =>
  fixTreeChecks(context(''), label).map((check) => check(context(''))?.message);

describe('proseOnlyCheck', () => {
  test('passes a comment-only edit', () => {
    write('src/a.ts', 'export const a = 1; // the first\n');

    expect(proseOnlyCheck(notInstruction)(context(''))).toBeUndefined();
  });

  test('refuses a code edit', () => {
    write('src/a.ts', 'export const a = 2; // one\n');

    expect(proseOnlyCheck(notInstruction)(context(''))?.guard).toEqual({
      kind: 'needs-code',
      why: 'src/a.ts changes code',
    });
  });

  test('refuses a file mode change with no content change', () => {
    chmodSync(path.join(root, 'src/a.ts'), 0o755);

    expect(proseOnlyCheck(notInstruction)(context(''))?.message).toContain(
      'src/a.ts changes its file mode'
    );
  });

  test("the prose loop's fix is held to prose in any tier, other fixes are not", () => {
    write('src/a.ts', 'export const a = 2; // one\n');

    expect(checkAll('prose')).toContain(
      'the prose fix is not prose only: src/a.ts changes code'
    );
    expect(checkAll('review').filter(Boolean)).toEqual([]);
  });

  test("a full run's prose fix passes a comment in a file the proof cannot read", () => {
    write('src/view.tsx', '// one\nexport const view = <p />;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'view');
    write('src/view.tsx', '// the view\nexport const view = <p />;\n');

    expect(checkAll('prose').filter(Boolean)).toEqual([]);
    expect(proseOnlyCheck(notInstruction)(context(''))?.message).toContain(
      'src/view.tsx holds JSX'
    );
  });

  test.each([
    [
      'JSX code',
      'src/view.tsx',
      '// one\nexport const view = <p />;\n',
      '// one\nexport const view = <b />;\n',
      'src/view.tsx holds JSX',
    ],
    [
      'JSX text that looks like a comment',
      'src/view.tsx',
      'export const view = (\n  <p>\n    // one\n  </p>\n);\n',
      'export const view = (\n  <p>\n    // two\n  </p>\n);\n',
      'src/view.tsx holds JSX',
    ],
    [
      'a settings file',
      '.claude/settings.json',
      '{"allow": []}\n',
      '{"allow": ["Bash"]}\n',
      '.claude/settings.json is not a file whose comments the proof reads',
    ],
  ])(
    "a full run's prose fix is refused for %s",
    (_kind, file, before, after, why) => {
      write(file, before);
      git('add', '-A');
      git('commit', '-q', '-m', 'before');
      write(file, after);

      expect(checkAll('prose').filter(Boolean)).toEqual([
        expect.stringContaining(why),
      ]);
    }
  );

  // `refusal` is empty where the fix commits.
  test.each([
    [
      'delta',
      '.claude/settings.json',
      '{"allow": []}\n',
      '{"allow": ["Bash"]}\n',
      '.claude/settings.json is not a file whose comments the proof reads',
    ],
    [
      'full',
      '.claude/settings.json',
      '{"allow": []}\n',
      '{"allow": ["Bash"]}\n',
      '.claude/settings.json is not a file whose comments the proof reads',
    ],
    [
      'delta',
      'src/view.tsx',
      '// one\nexport const view = <p />;\n',
      '// one\nexport const view = <b />;\n',
      'src/view.tsx holds JSX',
    ],
    [
      'full',
      'src/view.tsx',
      '// one\nexport const view = <p />;\n',
      '// one\nexport const view = <b />;\n',
      'src/view.tsx holds JSX',
    ],
    [
      'delta',
      'src/view.tsx',
      'export const view = (\n  <p>\n    // one\n  </p>\n);\n',
      'export const view = (\n  <p>\n    // two\n  </p>\n);\n',
      'src/view.tsx holds JSX',
    ],
    [
      'full',
      'src/view.tsx',
      'export const view = (\n  <p>\n    // one\n  </p>\n);\n',
      'export const view = (\n  <p>\n    // two\n  </p>\n);\n',
      'src/view.tsx holds JSX',
    ],
    [
      'delta',
      'src/view.tsx',
      '// one\nexport const view = <p />;\n',
      '// the view\nexport const view = <p />;\n',
      '',
    ],
    [
      'full',
      'src/view.tsx',
      '// one\nexport const view = <p />;\n',
      '// the view\nexport const view = <p />;\n',
      '',
    ],
  ] as const)(
    "a %s run's prose fix of %s from %j to %j commits only when provably comment only",
    async (tier, file, before, after, refusal) => {
      const world = newWorld();
      const effects = worldEffects(world);
      const {call} = scriptedCalls([fixer(world, effects, {changes: [file]})]);
      const flow = flowContext(effects, call);
      const {files, run, runs} = effects;

      files.set(`/tree/${file}`, after);

      effects.run = (command, args, options) => {
        if (command === 'git' && args.includes('status')) {
          return ok(world.changed.map((changed) => ` M ${changed}\0`).join(''));
        }

        return command === 'git' && args.includes(`HEAD:${file}`) ?
            ok(before)
          : run(command, args, options);
      };
      flow.state.tier = {
        ancestor: 'a'.repeat(40),
        isPrReviewed: true,
        isSpecialistSeed: false,
        paths: [file],
        priorFindings: [],
        reason: `a ${tier} run`,
        tier,
      };

      const isRefused = refusal !== '';
      const outcome = await runFix(flow, 'prose', [finding({file})]);

      expect(outcome.abandoned?.message ?? '').toContain(refusal);
      expect(outcome.abandoned === undefined).toBe(!isRefused);
      expect(outcome.isCommitted).toBe(!isRefused);
      expect(world.runs.filter((argv) => argv.includes('commit'))).toHaveLength(
        isRefused ? 0 : 1
      );
      expect(world.runs.filter((argv) => argv.includes('push'))).toHaveLength(
        isRefused ? 0 : 1
      );
      expect(
        runs.filter((spawned) => spawned.args.includes('reset'))
      ).toHaveLength(isRefused ? 1 : 0);
    }
  );

  test('refuses a new file, which the uncommitted listing includes', () => {
    write('src/b.ts', '// new\n');

    expect(proseOnlyCheck(notInstruction)(context(''))?.message).toContain(
      'src/b.ts is added or deleted'
    );
  });
});
