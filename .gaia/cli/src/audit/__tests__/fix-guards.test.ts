import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {APPROVED_WORDING_HEADING, bodySection} from '../approved-wording.js';
import {AuditStop} from '../audit-stop.js';
import {publicStem} from '../challenge.js';
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {
  approvedLines,
  approvedWordingCheck,
  askAboutApprovedWording,
  fixTreeChecks,
} from '../fix-guards.js';
import {changedByBranch} from '../fix-siblings.js';
import {runFix} from '../fix.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {argvOf} from './fake-effects.js';
import {
  finding,
  fixer,
  MACHINERY,
  newWorld,
  scriptedCalls,
  TEMPORARY_ROOT,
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
    branch: 'feat/x',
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
    temporaryRoot: TEMPORARY_ROOT,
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

const commitFile = (file: string, subject: string): void => {
  write(file, `${subject}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', subject);
};

describe('changedByBranch', () => {
  test("leaves out what only an audit run's fix commits changed", () => {
    const flow = context('');
    const base = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).stdout.trim();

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

const refusalOf = (flow: FlowContext): string | undefined =>
  fixTreeChecks.map((check) => check(flow)?.message).find(Boolean);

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
  findings: readonly Finding[] = [finding()],
  onEvents?: (events: string) => void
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
      // The run's audit folder is real, so a folder made there is too.
      const isReal =
        isRealGit(command, args) ||
        args.some((argument) => argument.startsWith(`${scratch}/`));
      const result = (isReal ? realEffects : scripted).run(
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

      // A fixer declares the files it adds, or the gate refuses them.
      const added = realEffects
        .run('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'])
        .stdout.split('\n')
        .filter(Boolean);

      return fixer(world, scripted, {declared: ['src/a.ts', ...added]})(spec);
    },
  ]);
  const head = (): string =>
    realEffects.run('git', ['-C', root, 'rev-parse', 'HEAD']).stdout.trim();
  const before = head();

  let refusal: string | undefined;
  let parked: string | undefined;

  try {
    const outcome = await runFix(
      {
        ...flow,
        branch: realEffects
          .run('git', ['-C', root, 'branch', '--show-current'])
          .stdout.trim(),
        call,
        effects,
        machineryRoot: MACHINERY,
        preAuditHead: before,
      },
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

  onEvents?.(scripted.files.get(`${flow.auditFolder}/events.jsonl`) ?? '');

  return {
    commits: realEffects
      .run('git', ['-C', root, 'log', '--format=%s', `${before}..HEAD`])
      .stdout.split('\n')
      .filter(Boolean),
    parked,
    refusal,
  };
};

describe('the tree checks', () => {
  test.each(['prose', 'review'])(
    'a %s fix that changes code commits: every fix is held to the same checks',
    async (label) => {
      await expect(
        runLaterFix({...context(''), base: 'HEAD'}, label, () => {
          write('src/a.ts', 'export const a = 2; // one\n');
        })
      ).resolves.toEqual({
        commits: [`fix(audit): address ${label} findings`],
        refusal: undefined,
      });
    }
  );

  test('a judge redirect commit never names its finding id', async () => {
    const outcome = await runLaterFix(
      {...context(''), base: 'HEAD'},
      'judge-redirect-review-3',
      () => {
        write('src/a.ts', 'export const a = 2; // one\n');
      }
    );

    expect(outcome.commits).toEqual([
      'fix(audit): address judge redirect findings',
    ]);
  });

  test.each(['', '-minors'])(
    'no commit message of a judge redirect%s fix names the finding id',
    async (suffix) => {
      const redirected = finding({id: 'zebra#7'});
      const flow = {...context(''), base: 'HEAD'};
      const label = `judge-redirect-${publicStem(flow, redirected)}${suffix}`;
      const before = realEffects
        .run('git', ['-C', root, 'rev-parse', 'HEAD'])
        .stdout.trim();

      expect(label).toContain('zebra');

      const outcome = await runLaterFix(
        flow,
        label,
        () => {
          write('src/a.ts', 'export const a = 2; // one\n');
        },
        {},
        [redirected]
      );
      const messages = realEffects.run('git', [
        '-C',
        root,
        'log',
        '--format=%B',
        `${before}..HEAD`,
      ]).stdout;

      expect(outcome.commits).toEqual([
        'fix(audit): address judge redirect findings',
      ]);
      expect(messages).not.toContain('zebra');
    }
  );

  test.each([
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
    'a fix is held to the machinery check: %s',
    (_kind, file, before, after, isChangedByBranch, refusals) => {
      commitBranch(file, before, isChangedByBranch);
      write(file, after);

      const flow = {...context(''), base: 'merge-base'};
      const refused = fixTreeChecks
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

  test('a default audit with no offer refuses a fix of machinery the signal never read', () => {
    expect(refusalOf(driverChanged())).toContain(
      `${MACHINERY_SCRIPT} is the audit's own machinery`
    );
  });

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

      await expect(
        // The finding names the new prompt, so the scope budget admits it.
        runLaterFix(flow, label, edit, {}, [
          finding({direction: `add ${NEW_PROMPT}`}),
        ])
      ).resolves.toEqual({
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
    [
      'the run holds a security finding on it that the fix does not target',
      [{isSecurity: false}],
      [{file: OTHER_MACHINERY_SCRIPT, id: 'review#9', isSecurity: true}],
    ],
  ])(
    'the park reason for a refused unoffered path does not name the path when %s',
    async (_kind, overrides, held = []) => {
      commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
      const flow = driverChanged({isUncommitted: false});

      flow.state.findings.push(...held.map((override) => finding(override)));
      let events = '';

      const result = await runLaterFix(
        flow,
        'ci',
        () => {
          write(OTHER_MACHINERY_SCRIPT, 'echo two\n');
        },
        {},
        overrides.map((override) => finding(override)),
        (written) => {
          events = written;
        }
      );

      // The local record names the path, so the park reason's omission of it
      // below is not vacuous.
      expect(
        events.split('\n').find((line) => line.includes('"fix-abandoned"'))
      ).toContain(OTHER_MACHINERY_SCRIPT);
      expect(result.commits).toEqual([]);
      expect(result.parked).toContain('no specialist audit was offered for');
      expect(result.parked).not.toContain(
        path.basename(OTHER_MACHINERY_SCRIPT)
      );
      expect(flow.state.fixes.at(-1)?.outcome).toBe(
        'not committed: it touches a path no specialist audit was offered for'
      );
    }
  );

  test('a default audit with no offer commits a later fix of machinery the branch had changed when the signal read it', async () => {
    commit(OTHER_MACHINERY_SCRIPT, 'echo one\n');
    git('branch', 'merge-base');
    commit(OTHER_MACHINERY_SCRIPT, 'echo two\n');
    git('branch', 'signal-read');

    await expect(
      runLaterFix(
        unoffered('merge-base', 'signal-read'),
        'ci',
        () => {
          write(OTHER_MACHINERY_SCRIPT, 'echo three\n');
        },
        {},
        [finding({direction: `change ${OTHER_MACHINERY_SCRIPT} too`})]
      )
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
      'the full loop',
      (flow: FlowContext) => {
        flow.state.route = 'loop';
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

    expect(refusalOf(flow)).toBeUndefined();
  });

  test('offered paths that cannot be read are named as the reason', () => {
    const flow = driverChanged();

    flow.state.signalHead = 'no-such-ref';

    expect(refusalOf(flow)).toContain('the offered paths could not be read');
  });
});
