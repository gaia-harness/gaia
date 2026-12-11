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
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {
  approvedLines,
  approvedWordingCheck,
  askAboutApprovedWording,
  fixTreeChecks,
  proseOnlyCheck,
} from '../fix-guards.js';
import {runFix} from '../fix.js';
import {AuditStop} from '../model.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {argvOf} from './fake-effects.js';
import {
  finding,
  fixer,
  MACHINERY,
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

const checkAll = (label: string): (string | undefined)[] =>
  fixTreeChecks(label).map((check) => check(context(''))?.message);

const refusalOf = (label: string, flow: FlowContext): string | undefined =>
  fixTreeChecks(label)
    .map((check) => check(flow)?.message)
    .find(Boolean);

// A default audit whose specialist-audit signal, read at `signalHead`, did
// not fire.
const unoffered = (base: string, signalHead: string): FlowContext => {
  const flow = {...context(''), base};

  flow.state.route = 'default';
  flow.state.signalHead = signalHead;
  flow.state.specialistAuditSignal = {
    findingCounts: {critical: 0, major: 0, security: 0},
    firedPaths: [],
    isFired: false,
    reasons: [],
  };

  return flow;
};

const commit = (file: string, text: string): void => {
  write(file, text);
  git('add', '-A');
  git('commit', '-q', '-m', file);
};

// The edit a later fix makes to a signal path.
const rewrite =
  (text: string) =>
  (file: string): void => {
    write(file, text);
  };

// Commits `before` so that the branch, what lies past `merge-base`, either
// changes `file` or changes only another one.
const commitBranch = (
  file: string,
  before: string,
  isChangedByBranch: boolean
): void => {
  if (!isChangedByBranch) commit(file, before);
  git('branch', 'merge-base');

  if (isChangedByBranch) commit(file, before);
  else commit('src/branch.ts', '// branch\n');
};

// Every git call but the push runs for real; there is no remote to push to.
const isRealGit = (command: string, args: readonly string[]): boolean =>
  command === 'git' && !args.includes('push');

// Runs one real fix, with git on the scratch repo and the model, verifier,
// gate and push scripted, and returns the commits it added.
const runLaterFix = async (
  flow: FlowContext,
  label: string,
  edit: () => void,
  signalPaths: {
    enforced?: string[];
    isListUnread?: boolean;
    specialist?: string[];
  } = {},
  findings: readonly Finding[] = [finding()]
): Promise<{
  commits: string[];
  parked: string | undefined;
  refusal: string | undefined;
}> => {
  const world = newWorld({enforcementPaths: signalPaths.enforced ?? []});
  const scripted = worldEffects(world);

  if (signalPaths.specialist !== undefined) {
    scripted.files.set(
      `${MACHINERY}/.gaia/audit/path-classes.json`,
      JSON.stringify({schema: 1, specialist: signalPaths.specialist})
    );
  }

  const effects: Effects = {
    ...scripted,
    readFile: (file) => scripted.files.get(file) ?? realEffects.readFile(file),
    run: (command, args, options) => {
      const result = (isRealGit(command, args) ? realEffects : scripted).run(
        command,
        args,
        options
      );

      return signalPaths.isListUnread && args[2] === 'enforcement-paths' ?
          {...result, exitCode: 1}
        : result;
    },
    runAsync: async (command, args, options) => {
      const argv = argvOf({args, command});

      return isRealGit(argv[0] ?? '', argv) ?
          realEffects.run('git', argv.slice(1))
        : scripted.runAsync(command, args, options);
    },
  };
  const {call} = scriptedCalls([
    (spec) => {
      edit();

      return fixer(world, scripted)(spec);
    },
  ]);
  const head = (): string =>
    realEffects.run('git', ['-C', root, 'rev-parse', 'HEAD']).stdout.trim();
  const before = head();

  let refusal: string | undefined;
  let parked: string | undefined;

  try {
    const outcome = await runFix(
      {...flow, call, effects, machineryRoot: MACHINERY},
      label,
      findings
    );

    refusal = outcome.abandoned?.guard?.kind;
  } catch (error) {
    // An unoffered path parks the run, naming the path.
    if (!(error instanceof AuditStop)) throw error;

    refusal = 'unoffered-machinery';
    parked = error.message;
  }

  return {
    commits: realEffects
      .run('git', ['-C', root, 'log', '--format=%s', `${before}..HEAD`])
      .stdout.split('\n')
      .filter(Boolean),
    parked,
    refusal,
  };
};

describe('proseOnlyCheck', () => {
  test('passes a comment-only edit', () => {
    write('src/a.ts', 'export const a = 1; // the first\n');

    expect(proseOnlyCheck(context(''))).toBeUndefined();
  });

  test('refuses a code edit', () => {
    write('src/a.ts', 'export const a = 2; // one\n');

    expect(proseOnlyCheck(context(''))?.guard).toEqual({
      kind: 'needs-code',
      why: 'src/a.ts changes code',
    });
  });

  test('refuses a file mode change with no content change', () => {
    chmodSync(path.join(root, 'src/a.ts'), 0o755);

    expect(proseOnlyCheck(context(''))?.message).toContain(
      'src/a.ts changes its file mode'
    );
  });

  test("the prose loop's fix is held to prose, other fixes are not", () => {
    write('src/a.ts', 'export const a = 2; // one\n');

    expect(checkAll('prose')).toContain(
      'the prose fix is not prose only: src/a.ts changes code'
    );
    expect(checkAll('review').filter(Boolean)).toEqual([]);
  });

  test("the prose loop's fix passes a provably comment-only JSX edit", () => {
    write('src/view.tsx', '// one\nexport const view = <p />;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'view');
    write('src/view.tsx', '// the view\nexport const view = <p />;\n');

    expect(checkAll('prose').filter(Boolean)).toEqual([]);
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
    [
      "an agent's frontmatter",
      '.claude/agents/reviewer.md',
      '---\ntools: Read\n---\n\nReview it.\n',
      '---\ntools: Read, Bash\n---\n\nReview it.\n',
      '.claude/agents/reviewer.md changes its frontmatter',
    ],
    [
      "the audit's own prompt, which the branch does not change",
      '.gaia/audit/prompts/review.md',
      'Report every finding.\n',
      'Report each finding.\n',
      ".gaia/audit/prompts/review.md is the audit's own machinery",
    ],
  ])(
    "the prose loop's fix is refused for %s",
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

  test.each([
    [
      'frontmatter added to a page',
      'wiki/other.md',
      'Read it.\n',
      '---\nstatus: active\n---\nRead it.\n',
      false,
      ['wiki/other.md changes its frontmatter'],
    ],
    [
      'frontmatter removed from a page',
      'wiki/other.md',
      '---\nstatus: active\n---\nRead it.\n',
      'Read it.\n',
      false,
      ['wiki/other.md changes its frontmatter'],
    ],
    [
      'frontmatter in a Markdown file the branch itself changes',
      'wiki/other.md',
      '---\nstatus: active\n---\n\nRead it.\n',
      '---\nstatus: retired\n---\n\nRead it.\n',
      true,
      ['wiki/other.md changes its frontmatter'],
    ],
    [
      'a blank line put before the frontmatter',
      'wiki/other.md',
      '---\nstatus: active\n---\nRead it.\n',
      '\n---\nstatus: active\n---\nRead it.\n',
      false,
      ['wiki/other.md changes its frontmatter'],
    ],
    [
      "a blank line put before an agent's frontmatter",
      '.claude/agents/reviewer.md',
      '---\ntools: Read\n---\nReview it.\n',
      '\n---\ntools: Read\n---\nReview it.\n',
      true,
      ['.claude/agents/reviewer.md changes its frontmatter'],
    ],
    [
      "a space put before an agent's opening line",
      '.claude/agents/reviewer.md',
      '---\ntools: Read\n---\nReview it.\n',
      ' ---\ntools: Read\n---\nReview it.\n',
      true,
      ['.claude/agents/reviewer.md changes its frontmatter'],
    ],
    [
      "an agent's tools edited in a file that starts with a blank line",
      '.claude/agents/reviewer.md',
      '\n---\ntools: Read\n---\nReview it.\n',
      '\n---\ntools: Read, Bash\n---\nReview it.\n',
      true,
      ['.claude/agents/reviewer.md changes its frontmatter'],
    ],
    [
      "an agent's tools edited in a file whose opening line is indented",
      '.claude/agents/reviewer.md',
      '  ---\ntools: Read\n---\nReview it.\n',
      '  ---\ntools: Read, Bash\n---\nReview it.\n',
      true,
      ['.claude/agents/reviewer.md changes its frontmatter'],
    ],
    [
      "an agent's closing line indented",
      '.claude/agents/reviewer.md',
      '---\ntools: Read\n---\nReview it.\n',
      '---\ntools: Read\n ---\nReview it.\n',
      true,
      ['.claude/agents/reviewer.md changes its frontmatter'],
    ],
    [
      "a heading put before a rule's frontmatter",
      '.claude/rules/scoped.md',
      "---\npaths:\n  - 'app/**'\n---\nFollow it.\n",
      "# Scoped\n---\npaths:\n  - 'app/**'\n---\nFollow it.\n",
      true,
      ['.claude/rules/scoped.md changes its frontmatter'],
    ],
    [
      "the audit's own prompt, while the branch changes another file",
      '.gaia/audit/prompts/review.md',
      'Report every finding.\n',
      'Report each finding.\n',
      false,
      [".gaia/audit/prompts/review.md is the audit's own machinery"],
    ],
    [
      "the audit's own prompt, which the branch does change (allowed)",
      '.gaia/audit/prompts/review.md',
      'Report every finding.\n',
      'Report each finding.\n',
      true,
      [],
    ],
  ])(
    "the prose loop's fix is held to frontmatter and machinery: %s",
    (_kind, file, before, after, isChangedByBranch, refusals) => {
      commitBranch(file, before, isChangedByBranch);
      write(file, after);

      const flow = {...context(''), base: 'merge-base'};
      const refused = fixTreeChecks('prose')
        .map((check) => check(flow)?.message)
        .filter(Boolean)
        .join('\n');

      expect(refused.split('\n').filter(Boolean)).toHaveLength(refusals.length);

      for (const why of refusals) expect(refused).toContain(why);
    }
  );

  const MACHINERY_SCRIPT = '.gaia/scripts/audit-light-route.sh';

  // The signal read the head before `MACHINERY_SCRIPT`'s only branch change,
  // which a later fix committed.
  const driverChanged = ({isUncommitted = true} = {}): FlowContext => {
    commit(MACHINERY_SCRIPT, 'echo one\n');
    git('branch', 'merge-base');
    git('branch', 'signal-read');
    commit(MACHINERY_SCRIPT, 'echo two\n');
    if (isUncommitted) write(MACHINERY_SCRIPT, 'echo three\n');

    return unoffered('merge-base', 'signal-read');
  };

  test.each(['ci', 'final-gate', 'prose'])(
    'a default audit with no offer refuses a %s fix of machinery the signal never read',
    (label) => {
      expect(refusalOf(label, driverChanged())).toContain(
        `${MACHINERY_SCRIPT} is the audit's own machinery`
      );
    }
  );

  const OTHER_MACHINERY_SCRIPT = '.gaia/scripts/audit-fix-verify.sh';
  const NEW_PROMPT = '.gaia/audit/prompts/extra.md';

  test.each([
    [
      'ci',
      'a script only a later driver commit changed',
      () => {
        write(MACHINERY_SCRIPT, 'echo three\n');
      },
    ],
    [
      'final-gate',
      'a script only a later driver commit changed',
      () => {
        write(MACHINERY_SCRIPT, 'echo three\n');
      },
    ],
    [
      'prose',
      'a script only a later driver commit changed',
      () => {
        write(MACHINERY_SCRIPT, '# the second\necho two\n');
      },
    ],
    [
      'ci',
      'a script the branch never changed',
      () => {
        write(OTHER_MACHINERY_SCRIPT, 'echo two\n');
      },
    ],
    [
      'final-gate',
      'a prompt the fix adds',
      () => {
        write(NEW_PROMPT, 'Report nothing.\n');
      },
    ],
    [
      'ci',
      'a script the fix deletes',
      () => {
        rmSync(path.join(root, OTHER_MACHINERY_SCRIPT));
      },
    ],
  ])(
    'a default audit with no offer commits no %s fix of audit machinery the signal never read: %s',
    async (label, _kind, edit) => {
      commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
      const flow = driverChanged({isUncommitted: false});

      await expect(runLaterFix(flow, label, edit)).resolves.toEqual({
        commits: [],
        parked: expect.stringContaining(
          'no specialist audit was offered for: .gaia/'
        ),
        refusal: 'unoffered-machinery',
      });
    }
  );

  const ENFORCEMENT_PATH = '.claude/hooks/enforced.sh';
  const SPECIALIST_PATH = 'app/sessions/cookie.ts';
  const NOT_FIRED = 'the signal did not fire';
  const FIRED = 'the signal fired';
  const signalsByOutcome = {
    [FIRED]: {
      findingCounts: {critical: 0, major: 0, security: 1},
      firedPaths: [],
      isFired: true,
      reasons: ['the review raised 1 security finding'],
    },
    [NOT_FIRED]: {
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: [],
      isFired: false,
      reasons: [],
    },
  };

  // [label, edited path, what the edit is, the signal's outcome, the edit]
  test.each<
    [
      string,
      string,
      string,
      keyof typeof signalsByOutcome,
      (file: string) => void,
    ]
  >([
    [
      'ci',
      OTHER_MACHINERY_SCRIPT,
      'audit machinery the branch never changed',
      FIRED,
      rewrite('echo two\n'),
    ],
    [
      'ci',
      ENFORCEMENT_PATH,
      'an enforcement path the branch never changed',
      NOT_FIRED,
      rewrite('echo two\n'),
    ],
    [
      'final-gate',
      ENFORCEMENT_PATH,
      'an enforcement path the branch never changed',
      FIRED,
      rewrite('echo two\n'),
    ],
    [
      'ci',
      SPECIALIST_PATH,
      'a specialist glob path the branch never changed',
      NOT_FIRED,
      rewrite('export const maxAge = 2;\n'),
    ],
    [
      'final-gate',
      SPECIALIST_PATH,
      'a specialist glob path the branch never changed',
      FIRED,
      rewrite('export const maxAge = 2;\n'),
    ],
  ])(
    'a default audit commits no %s fix of a signal path the branch had not changed at the signal read: %s, %s, %s',
    async (label, file, _kind, outcome, edit) => {
      commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
      commit(ENFORCEMENT_PATH, 'echo one\n');
      commit(SPECIALIST_PATH, 'export const maxAge = 1;\n');
      const flow = driverChanged({isUncommitted: false});
      flow.state.specialistAuditSignal = signalsByOutcome[outcome];

      await expect(
        runLaterFix(flow, label, () => edit(file), {
          enforced: [ENFORCEMENT_PATH],
          specialist: ['app/sessions/**'],
        })
      ).resolves.toEqual({
        commits: [],
        parked: expect.stringContaining(
          `no specialist audit was offered for: ${file}`
        ),
        refusal: 'unoffered-machinery',
      });
    }
  );

  test('a default audit abandons and parks a fix made after the signal when the enforcement list cannot be read', async () => {
    const flow = driverChanged({isUncommitted: false});

    // The edited file is on no signal path, so only the unread list refuses it.
    await expect(
      runLaterFix(
        flow,
        'ci',
        () => {
          write('src/a.ts', 'export const a = 2; // one\n');
        },
        {isListUnread: true}
      )
    ).resolves.toEqual({
      commits: [],
      parked: expect.stringContaining('the enforcement list could not be read'),
      refusal: 'unoffered-machinery',
    });
  });

  test.each([
    ['its only finding is a security finding', [{isSecurity: true}]],
    [
      'a security finding follows one that is not',
      [{isSecurity: false}, {id: 'review#2', isSecurity: true}],
    ],
    [
      'a security finding precedes one that is not',
      [{isSecurity: true}, {id: 'review#2', isSecurity: false}],
    ],
  ])(
    'the park reason for a refused unoffered path does not name the path when %s',
    async (_kind, overrides) => {
      commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
      const flow = driverChanged({isUncommitted: false});

      const result = await runLaterFix(
        flow,
        'ci',
        () => {
          write(OTHER_MACHINERY_SCRIPT, 'echo two\n');
        },
        {},
        overrides.map((override) => finding(override))
      );

      expect(result.commits).toEqual([]);
      expect(result.parked).toContain('no specialist audit was offered for');
      expect(result.parked).not.toContain(
        path.basename(OTHER_MACHINERY_SCRIPT)
      );
      // The path was there to leak: the local record names it.
      expect(flow.state.fixes.at(-1)?.outcome).toContain(
        OTHER_MACHINERY_SCRIPT
      );
    }
  );

  test('a default audit with no offer commits a later fix of machinery the branch had changed when the signal read it', async () => {
    commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
    git('branch', 'merge-base');
    commit(OTHER_MACHINERY_SCRIPT, 'echo two\n');
    git('branch', 'signal-read');

    await expect(
      runLaterFix(unoffered('merge-base', 'signal-read'), 'ci', () => {
        write(OTHER_MACHINERY_SCRIPT, 'echo three\n');
      })
    ).resolves.toEqual({
      commits: ['fix(audit): address ci findings'],
      refusal: undefined,
    });
  });

  test.each([
    [
      'the specialist route',
      (flow: FlowContext) => {
        flow.state.route = 'specialist';
      },
    ],
    [
      'a fired signal that read the change',
      (flow: FlowContext) => {
        git('branch', '-f', 'signal-read', 'HEAD');
        flow.state.specialistAuditSignal = {
          ...flow.state.specialistAuditSignal!,
          firedPaths: [MACHINERY_SCRIPT],
          isFired: true,
        };
      },
    ],
    [
      'a default audit that has not read the signal yet',
      (flow: FlowContext) => {
        flow.state.specialistAuditSignal = undefined;
      },
    ],
  ])('%s has no offer left to protect', (_name, change) => {
    const flow = driverChanged();

    change(flow);

    expect(refusalOf('ci', flow)).toBeUndefined();
  });

  test('offered paths that cannot be read are named as the reason', () => {
    const flow = driverChanged();

    flow.state.signalHead = 'no-such-ref';

    expect(refusalOf('ci', flow)).toContain(
      'the offered paths could not be read'
    );
  });

  test('refuses a new file, which the uncommitted listing includes', () => {
    write('src/b.ts', '// new\n');

    expect(proseOnlyCheck(context(''))?.message).toContain(
      'src/b.ts is added or deleted'
    );
  });
});
