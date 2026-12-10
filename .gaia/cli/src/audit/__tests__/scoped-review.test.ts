import {describe, expect, test} from 'vitest';
import {firstReviewRange, fixReviewRange} from '../scoped-review.js';
import {fakeEffects, ok} from './fake-effects.js';
import {AUDIT, flowContext, MACHINERY} from './fix-world.js';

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
      {...finding, summary: 'a secret'},
    ]);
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
