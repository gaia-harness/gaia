import {describe, expect, test} from 'vitest';
import {publishVerdict} from '../publish.js';
import {addFindings} from '../review.js';
import {firstReviewRange, fixReviewRange} from '../scoped-review.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  AUDIT,
  finding as buildFinding,
  flowContext,
  MACHINERY,
} from './fix-world.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

const ANCESTOR = 'a'.repeat(40);

/**
 * A context whose git answers `changed` for any name listing and `enforced`
 * for the enforcement list; the protected check says no.
 */
const scopedContext = ({
  changed = ['src/a.ts'],
  enforced = [] as string[],
  hasDeltaPrompt = true,
} = {}): ReturnType<typeof flowContext> => {
  const effects = fakeEffects({
    onRun: ({args, command}) => {
      if (command === 'git' && args.includes('--name-only')) {
        return ok(`${changed.join('\0')}\0`);
      }

      if (command === 'git' && args.includes('-W')) {
        return ok('@@ the widened hunk @@\n');
      }

      if (command === 'bash' && args.includes('enforcement-paths')) {
        return ok(enforced.join('\n'));
      }

      if (command === 'bash' && args.includes('confirm-protected-path')) {
        return {exitCode: 1, stderr: '', stdout: ''};
      }

      return undefined;
    },
  });

  if (hasDeltaPrompt) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
      '{{CONTEXT_FILE}}'
    );
  }

  return flowContext(effects, async () => {
    throw new Error('no model call');
  });
};

describe('firstReviewRange', () => {
  test('a full plan reviews the whole branch', () => {
    expect(firstReviewRange(scopedContext())).toEqual({range: 'base...HEAD'});
  });

  test('a delta plan reviews the changes since its ancestor, with the hunks and findings written', () => {
    const context = scopedContext();

    context.state.tier = {
      ancestor: ANCESTOR,
      isPrReviewed: false,
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [{file: 'src/a.ts', severity: 'Major', summary: 'x'}],
      reason: 'changes since aaaaaaaaa',
      tier: 'delta',
    };

    expect(firstReviewRange(context)).toEqual({
      range: `${ANCESTOR}..HEAD`,
      scope: {
        contextFile: `${AUDIT}/review-context.diff`,
        priorFindingsFile: `${AUDIT}/review-prior-findings.json`,
      },
    });
    expect(
      (context.effects as ReturnType<typeof fakeEffects>).files.get(
        `${AUDIT}/review-context.diff`
      )
    ).toBe('@@ the widened hunk @@\n');
  });
});

describe('fixReviewRange', () => {
  const fix = {after: 'after', before: 'before'};

  test('reviews only the fix commits, with the findings so far', () => {
    expect(fixReviewRange(scopedContext(), 'fix-review-1', fix)).toEqual({
      range: 'before...after',
      scope: {
        contextFile: `${AUDIT}/fix-review-1-context.diff`,
        priorFindingsFile: `${AUDIT}/fix-review-1-prior-findings.json`,
      },
    });
  });

  test('re-checks the findings the fix claims to have repaired, not the refuted ones', () => {
    const context = scopedContext();
    const finding = {file: 'src/a.ts', severity: 'Major' as const};

    context.state.findings = [
      {...finding, outcome: 'fixed', summary: 'claimed fixed'},
      {...finding, isSecurity: true, outcome: 'fixed', summary: 'a secret'},
      {...finding, outcome: 'refuted', summary: 'refuted'},
    ] as never;

    fixReviewRange(context, 'fix-review-1', fix);

    expect(
      JSON.parse(
        (context.effects as ReturnType<typeof fakeEffects>).files.get(
          `${AUDIT}/fix-review-1-prior-findings.json`
        ) ?? '[]'
      )
    ).toEqual([
      {...finding, summary: 'claimed fixed'},
      {...finding, security: true, summary: 'a secret'},
    ]);
  });

  test('a security finding reported again by the fix review stays off the pull request', () => {
    const context = scopedContext();
    const shared = {file: 'src/a.ts', line: 3, severity: 'Major' as const};
    const secret = 'an expired token is accepted at the callback';
    const plain = 'the list renders its rows twice';

    context.state.findings = [
      buildFinding({outcome: 'fixed', summary: plain}),
      buildFinding({
        id: 'review#2',
        isSecurity: true,
        outcome: 'fixed',
        summary: secret,
      }),
      buildFinding({id: 'review#3', outcome: 'refuted', summary: 'refuted'}),
    ];

    fixReviewRange(context, 'fix-review-1', fix);

    const handed = JSON.parse(
      (context.effects as ReturnType<typeof fakeEffects>).files.get(
        `${AUDIT}/fix-review-1-prior-findings.json`
      ) ?? '[]'
    ) as unknown[];

    expect(handed).toEqual([
      {...shared, summary: plain},
      {...shared, security: true, summary: secret},
    ]);

    // The review reports every earlier finding again, as it was handed over.
    const reported = addFindings(context, 'fix-review-1', handed);
    const effects = fakeEffects({
      onRun: (call) => {
        if (isGh(call, 'repo')) return ok('owner/repository\n');

        return isGh(call, 'pr', 'view') ? ok(`${HEAD}\n`) : undefined;
      },
    });

    publishVerdict(
      contextFor(effects),
      summary({
        findings: reported,
        isReviewed: true,
        reason: 'findings still stand',
        verdict: 'parked',
      })
    );

    const comment = effects.files.get(`${FOLDER}/pr-comment.md`);
    const sent = JSON.stringify(effects.runs.map((run) => run.args));

    expect(comment).toContain(plain);
    expect(comment).not.toContain(secret);
    expect(sent).not.toContain(secret);
  });

  test('a fix that touched an enforcement path re-reviews the whole branch', () => {
    const context = scopedContext({
      changed: ['.claude/settings.json'],
      enforced: ['.claude/settings.json'],
    });

    expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
      range: 'base...HEAD',
    });
  });

  test('a scope git cannot write reviews the whole branch, and a first review stops calling itself delta', () => {
    const context = scopedContext();
    const effects = context.effects as ReturnType<typeof fakeEffects>;
    const run = effects.run.bind(effects);

    context.effects = {
      ...effects,
      run: (command, args, options) =>
        args.includes('check-attr') ?
          {exitCode: 129, stderr: 'unknown option', stdout: ''}
        : run(command, args, options),
    };

    expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
      range: 'base...HEAD',
    });

    context.state.tier = {
      ancestor: ANCESTOR,
      isPrReviewed: false,
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [],
      reason: 'changes since aaaaaaaaa',
      tier: 'delta',
    };

    expect(firstReviewRange(context)).toEqual({range: 'base...HEAD'});
    expect(context.state.tier.tier).toBe('full');
  });

  test('a delta whose scope cannot be written keeps its unpublished files as it widens', () => {
    const context = scopedContext();
    const effects = context.effects as ReturnType<typeof fakeEffects>;
    const run = effects.run.bind(effects);

    context.effects = {
      ...effects,
      run: (command, args, options) =>
        args.includes('check-attr') ?
          {exitCode: 129, stderr: 'unknown option', stdout: ''}
        : run(command, args, options),
    };
    context.state.tier = {
      ancestor: ANCESTOR,
      isPrReviewed: false,
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [
        {file: 'src/a.ts', severity: 'Major', summary: 'x', unpublished: true},
      ],
      reason: 'changes since aaaaaaaaa',
      tier: 'delta',
    };

    firstReviewRange(context);

    expect(context.state.tier).toMatchObject({
      tier: 'full',
      unpublishedFiles: ['src/a.ts'],
    });
  });

  test('a merge base without the scoped prompt reviews the fix range as before', () => {
    expect(
      fixReviewRange(
        scopedContext({hasDeltaPrompt: false}),
        'fix-review-1',
        fix
      )
    ).toEqual({range: 'before...after'});
  });
});
