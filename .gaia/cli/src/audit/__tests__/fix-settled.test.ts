import {describe, expect, test} from 'vitest';
import {settleAcceptedOverBudget} from '../accept-settle.js';
import {acceptKey, acceptRulings, numberStopping} from '../accept.js';
import {renderComment} from '../comment.js';
import {runFix} from '../fix.js';
import {acceptableStopping, settleLeftovers} from '../leftover-settle.js';
import {AuditStop} from '../model.js';
import {namesFile} from '../names-file.js';
import {addFindings} from '../review.js';
import {summary as auditSummary} from './comment-fixtures.js';
import type {World} from './fix-world.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const HEAD_FILES = {
  'src/a.ts': 'export const oldName = 1;\n',
  'src/b.ts': "import {oldName} from './a.js';\n",
  'src/d.ts': '// reads oldName from the config\n',
};

type Entries = NonNullable<NonNullable<Parameters<typeof fixer>[2]>['entries']>;

const fixOnce = (
  world: World,
  changes: string[],
  target: ReturnType<typeof finding>,
  entries?: Entries
) => {
  const effects = worldEffects(world);

  effects.files.set('/tree/src/a.ts', 'export const newName = 1;\n');
  const {call, specs} = scriptedCalls([
    fixer(world, effects, {changes, entries}),
  ]);
  const context = flowContext(effects, call);

  return {context, effects, run: runFix(context, 'round-1', [target]), specs};
};

const acceptedOverBudget = (summary: string) => {
  const [parked] = numberStopping([
    finding({outcome: 'scope-exceeded', summary}),
  ]);

  return parked === undefined ? [] : [{finding: parked, reason: 'by design'}];
};

describe('an accept of a finding past its budget', () => {
  test('the same defect raised again under another id is not retried or re-parked', async () => {
    const quiet = scriptedCalls([]);
    const context = flowContext(worldEffects(newWorld()), quiet.call);
    const again = finding({id: 'review#3'});

    context.state.everyAccept = acceptedOverBudget(again.summary);
    context.state.findings.push(again);
    await runFix(context, 'round-1', [again]);

    expect(quiet.specs).toHaveLength(0);
    expect(again.outcome).toBe('scope-exceeded');
    expect(() => {
      settleLeftovers(context);
    }).not.toThrow();
  });

  test('another defect under the accepted id and file still parks', () => {
    const context = flowContext(
      worldEffects(newWorld()),
      scriptedCalls([]).call
    );

    context.state.everyAccept = acceptedOverBudget('the first defect');
    context.state.findings.push(finding({outcome: 'scope-exceeded'}));

    expect(() => {
      settleLeftovers(context);
    }).toThrow(AuditStop);
  });

  test('a full run settles a reworded re-raise that echoes the accept key', async () => {
    const quiet = scriptedCalls([]);
    const context = flowContext(worldEffects(newWorld()), quiet.call);
    const accepts = acceptedOverBudget('the accepted defect');
    const key = /\(key: (accepted#\w+)\)$/.exec(
      acceptRulings(accepts)[0] ?? ''
    )?.[1];

    context.state.everyAccept = accepts;
    const raised = addFindings(context, 'review', [
      {
        file: 'src/a.ts',
        id: key,
        severity: 'Major',
        summary: 'the same defect in other words',
      },
    ]);
    await runFix(context, 'round-1', raised);

    expect(key).toBeDefined();
    expect(quiet.specs).toHaveLength(0);
    expect(raised).toMatchObject([
      {
        id: key,
        notes: ['a person accepted this as by design: not retried'],
        outcome: 'scope-exceeded',
      },
    ]);
    expect(() => {
      settleLeftovers(context);
    }).not.toThrow();
  });

  test('a settle by an echoed key with another summary shows both summaries in the comment', () => {
    const context = flowContext(
      worldEffects(newWorld()),
      scriptedCalls([]).call
    );
    const accepts = acceptedOverBudget('the accepted defect');

    context.state.everyAccept = accepts;
    const [raised] = addFindings(context, 'review', [
      {
        file: 'src/a.ts',
        id: accepts.map((accept) => acceptKey(accept))[0],
        severity: 'Major',
        summary: 'a different defect',
      },
    ]);
    settleAcceptedOverBudget(accepts, context.state.findings);

    expect(raised?.outcome).toBe('scope-exceeded');

    const text = renderComment(
      auditSummary({findings: context.state.findings, verdict: 'clean'})
    );

    expect(text).toContain('### Settled by an earlier accept');
    expect(text).toContain('a different defect');
    expect(text).toContain('Accepted as: the accepted defect.');
  });

  test('a carried finding settled by its echoed key alone shows both summaries', () => {
    const context = flowContext(
      worldEffects(newWorld()),
      scriptedCalls([]).call
    );
    const accepts = acceptedOverBudget('the accepted defect');
    const id = accepts.map((accept) => acceptKey(accept))[0] ?? '';

    context.state.everyAccept = accepts;
    context.state.tier = {
      ancestor: 'a'.repeat(40),
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [
        {
          file: 'src/a.ts',
          id,
          outcome: 'scope-exceeded',
          severity: 'Major',
          summary: 'a different defect',
        },
      ],
      reason: 'delta',
      tier: 'delta',
    };
    addFindings(context, 'review', [
      {file: 'src/a.ts', id, severity: 'Major', summary: 'again'},
    ]);

    const text = renderComment(
      auditSummary({findings: context.state.findings, verdict: 'clean'})
    );

    expect(text).toContain('### Settled by an earlier accept');
    expect(text).toContain('Accepted as: the accepted defect.');
  });

  test('another Major on the accepted file with no key still goes to the fixer', async () => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {changes: ['src/a.ts']}),
    ]);
    const context = flowContext(effects, call);

    context.state.everyAccept = acceptedOverBudget('the accepted defect');
    const raised = addFindings(context, 'review', [
      {file: 'src/a.ts', severity: 'Major', summary: 'another defect'},
    ]);
    await runFix(context, 'round-1', raised);

    expect(specs.length).toBeGreaterThan(0);
    expect(raised[0]?.outcome).not.toBe('scope-exceeded');
  });

  test.each([
    [
      'its own security flag',
      {security: true},
      [],
      {isFlaggedSecurity: true, isSecurity: true},
    ],
    [
      'a shared-file mark',
      {},
      [finding({id: 'review#9', isFlaggedSecurity: true, isSecurity: true})],
      {isFlaggedSecurity: false, isSecurity: true},
    ],
  ])(
    'a security finding takes no accept key, echoed or given, by %s',
    (_kind, flag, earlier, security) => {
      const context = flowContext(
        worldEffects(newWorld()),
        scriptedCalls([]).call
      );
      const accepts = acceptedOverBudget('the accepted defect');
      const keys = accepts.map((accept) => acceptKey(accept));

      context.state.everyAccept = accepts;
      context.state.findings.push(...earlier);
      const [raised] = addFindings(context, 'review', [
        {
          ...flag,
          file: 'src/a.ts',
          id: keys[0],
          severity: 'Major',
          summary: 'the same defect in other words',
        },
      ]);
      settleAcceptedOverBudget(accepts, context.state.findings);

      expect(keys).toEqual([expect.stringMatching(/^accepted#/)]);
      expect(raised).toMatchObject({isSecurity: true, outcome: 'open'});
      expect(raised?.notes).toEqual([]);

      // Past its budget, it still parks for a person.
      Object.assign(raised ?? {}, {outcome: 'scope-exceeded'});

      expect(() => {
        settleLeftovers(context);
      }).toThrow(AuditStop);

      const securityAccepts = numberStopping([
        finding({...security, outcome: 'scope-exceeded'}),
      ]).map((parked) => ({finding: parked, reason: 'by design'}));

      expect(securityAccepts.map((accept) => acceptKey(accept))).toEqual([
        undefined,
      ]);
      expect(acceptRulings(securityAccepts)).toEqual([]);
    }
  );

  test('a later park does not offer the accepted finding again', () => {
    const accepted = finding({outcome: 'scope-exceeded'});
    const unrelated = finding({id: 'review#2', summary: 'another defect'});

    expect(
      acceptableStopping([unrelated], [accepted, unrelated], {
        accepts: acceptedOverBudget(accepted.summary),
      })
    ).toEqual([unrelated]);
  });
});

describe('what a stopped fix still records', () => {
  test('a reported sibling is recorded when the push fails', async () => {
    const world = newWorld({headFiles: HEAD_FILES, pushExit: 1});
    const {context, run} = fixOnce(world, ['src/a.ts'], finding(), [
      {
        changed_paths: ['src/a.ts'],
        disposition: 'fixed',
        siblings: ['src/d.ts'],
      },
    ]);

    await expect(run).rejects.toThrow('could not push');
    expect(context.state.findings).toEqual([
      expect.objectContaining({file: 'src/d.ts', outcome: 'recorded'}),
    ]);
  });
});

describe('a refused push', () => {
  test('parks naming what the push printed', async () => {
    const world = newWorld({headFiles: HEAD_FILES, pushExit: 1});
    const {run} = fixOnce(world, ['src/a.ts'], finding(), [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
    ]);

    await expect(run).rejects.toThrow('could not push the fix commit: refused');
  });

  test("keeps the refusal's own lines when git's push lines follow them", async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        '  absent on merge base 0123abcd:',
        '    app/a.ts\texports\tunusedAfterFix',
        `FAIL  knip apps/web: ${'x'.repeat(250)}`,
        "error: failed to push some refs to 'github.com:o/r.git'",
        'To github.com:o/r.git',
      ].join('\n'),
    });
    const {run} = fixOnce(world, ['src/a.ts'], finding(), [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
    ]);

    await expect(run).rejects.toThrow('unusedAfterFix');
    await expect(run).rejects.not.toThrow('failed to push some refs');
  });

  test("leaves the server's remote lines out of the park reason", async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        'remote: secret scanning refused https://internal.example/repo',
        'FAIL  knip apps/web',
      ].join('\n'),
    });
    const {run} = fixOnce(world, ['src/a.ts'], finding(), [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
    ]);

    await expect(run).rejects.toThrow('FAIL  knip apps/web');
    await expect(run).rejects.not.toThrow('internal.example');
  });

  test('keeps a refusal line that starts like git\'s "To" line', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        'To fix this, remove the unused export',
        'To github.com:o/r.git',
      ].join('\n'),
    });
    const {run} = fixOnce(world, ['src/a.ts'], finding(), [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
    ]);

    await expect(run).rejects.toThrow(
      /could not push the fix commit: To fix this, remove the unused export$/
    );
  });

  test("keeps stdout's last line apart from stderr's first", async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: 'To github.com:o/r.git',
      pushStdout: 'FAIL  knip apps/web',
    });
    const {run} = fixOnce(world, ['src/a.ts'], finding(), [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
    ]);

    await expect(run).rejects.toThrow(
      /^could not push the fix commit: FAIL {2}knip apps\/web$/
    );
  });

  test('says only that the push failed when git printed nothing else', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        "error: failed to push some refs to 'github.com:o/r.git'",
        'To github.com:o/r.git',
      ].join('\n'),
    });
    const {run} = fixOnce(world, ['src/a.ts'], finding(), [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
    ]);

    await expect(run).rejects.toThrow(/^could not push the fix commit$/);
  });

  test('starts the kept tail at a whole line', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [`early ${'x'.repeat(700)}`, 'FAIL  knip apps/web'].join(
        '\n'
      ),
    });
    const {run} = fixOnce(world, ['src/a.ts'], finding(), [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
    ]);

    await expect(run).rejects.toThrow(
      /^could not push the fix commit: FAIL {2}knip apps\/web$/
    );
  });
});

describe('a finding that names no file', () => {
  test('a rename in a file the pull request changes widens its budget', async () => {
    const {run} = fixOnce(
      newWorld({headFiles: HEAD_FILES}),
      ['src/a.ts', 'src/d.ts'],
      finding({file: '', source: 'final-gate'}),
      [
        {
          changed_paths: ['src/a.ts', 'src/d.ts'],
          disposition: 'fixed',
          renamed: [{from: 'oldName', to: 'newName'}],
        },
      ]
    );

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a listing git cannot give abandons the fix without a scope park', async () => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {run} = effects;

    effects.run = (command, args, options) =>
      args.includes('-z') && args.at(-1) === 'base...head-1' ?
        {exitCode: 128, stderr: 'refused', stdout: ''}
      : run(command, args, options);
    const {call} = scriptedCalls([
      fixer(world, effects, {changes: ['src/a.ts']}),
    ]);
    const context = flowContext(effects, call);
    const target = finding({file: '', source: 'final-gate'});

    await expect(runFix(context, 'round-1', [target])).resolves.toMatchObject({
      isCommitted: false,
    });
    expect(context.state.fixes[0]?.outcome).toContain('could not list');
    expect(target.outcome).not.toBe('scope-exceeded');
  });
});

describe('the CHANGELOG check', () => {
  test('a diff with no readable hunk header abandons the fix', async () => {
    const world = newWorld({
      headFiles: {...HEAD_FILES, 'CHANGELOG.md': '## [Unreleased]\n\n- a\n'},
      hunks: '\u001B[36m@@ -9 +9 @@\u001B[m\n',
    });
    const {context, effects, run} = fixOnce(
      world,
      ['src/a.ts', 'CHANGELOG.md'],
      finding()
    );

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('could not be checked');
    expect(effects.runs.find(({args}) => args.includes('-U0'))?.args).toEqual(
      expect.arrayContaining(['--no-color', '--no-ext-diff'])
    );
  });
});

describe('a bare basename', () => {
  test.each([
    ['a bare mention', 'bump package.json\n', 'apps/web/package.json', false],
    ['a sourced path', '. "$dir/lib.sh"\n', 'scripts/lib.sh', true],
    ['a quoted folder', '. "$dir"/lib.sh\n', 'scripts/lib.sh', true],
  ])('%s', (_kind, text, target, isNamed) => {
    expect(namesFile(text, 'scripts/run.sh', target)).toBe(isNamed);
  });
});
