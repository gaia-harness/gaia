/** The count of findings a park withheld as security, carried through the run a person's accepts start. */
import {describe, expect, test} from 'vitest';
import {runStagesAfterAcceptedPark} from '../accepted-park-stages.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {runLoopStagesAfterAcceptedPark} from '../loop-flow.js';
import {publishVerdict} from '../publish.js';
import {problemKey} from '../security-record.js';
import type {AuditState, Finding} from '../state.js';
import {PR_BODY_FILE} from '../state.js';
import {RECORD} from './accept-heads-world.js';
import {rerun} from './accepted-park-world.js';
import type {FakeEffects} from './fake-effects.js';
import {
  parked,
  published,
  rerunAcceptedPark,
  seedAccepts,
} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, summary} from './publish-world.js';
import {
  flagged,
  plain,
  SECURITY_RECORD,
  WORDS,
} from './security-words-fixtures.js';

// Accepts everything the park in `effects` stopped on, and reruns.
const rerunState = async (effects: FakeEffects): Promise<AuditState> => {
  seedAccepts(effects, HEAD, [1, 2]);

  return rerunAcceptedPark(effects);
};

describe('a Minor a park withheld', () => {
  const park = {
    isEveryStageRun: true,
    stoppingFindings: parked.stoppingFindings,
    verdict: 'parked',
  } as const;
  const deferred = plain({
    deferral: {by: 'driver', criterion: 5, reason: 'too late'},
    outcome: 'deferred',
  });

  test('is still counted by the run a person’s accepts end, and by its retry', async () => {
    const effects = published({
      ...park,
      findings: [flagged({outcome: 'fixed'}), deferred],
    });

    expect(effects.files.get(RECORD)).not.toContain('unsigned name');

    // The second pass is a retry, which reads the record the first one wrote.
    for (const verdict of ['parked', 'clean'] as const) {
      const state = await rerunState(effects);

      publishVerdict(
        contextFor(effects),
        summary({...state, ...park, verdict})
      );

      const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

      expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
      expect(comment).toContain('<!-- gaia-audit-diverted: 1 -->');
      expect(comment).not.toContain(NO_RESIDUALS);
    }
  });

  test('is still counted when it was recorded, not deferred', async () => {
    const effects = published({
      ...park,
      findings: [flagged({outcome: 'fixed'}), plain()],
    });

    const {withheldDeferred} = await rerunState(effects);

    expect(withheldDeferred).toBe(1);
  });

  test('is still counted when an interrupted run replaced the park’s record', async () => {
    const effects = published({
      ...park,
      findings: [flagged({outcome: 'fixed'}), deferred],
    });

    publishVerdict(contextFor(effects), summary({verdict: 'interrupted'}));

    const {withheldDeferred} = await rerunState(effects);

    expect(withheldDeferred).toBe(1);
  });

  // The rerun's PR review reads the whole pull request, so it can raise the Minor
  // again.
  describe.each([
    ['the specialist route', runStagesAfterAcceptedPark],
    ['the full loop', runLoopStagesAfterAcceptedPark],
  ])('over a cut-short park, in %s', (_route, runStages) => {
    test.each<[string, Partial<Finding>]>([
      ['a tracked file', {}],
      [
        'the pull request’s description',
        {file: PR_BODY_FILE, trackedFile: undefined},
      ],
    ])(
      'is no longer counted once the rerun’s PR review raised it again on %s',
      async (_name, cited) => {
        const {context: rerunContext} = await rerun([], {
          prReview: [
            flagged({id: 'pr-review#1', outcome: 'recorded', ...cited}),
          ],
          runStages,
          securityRecord: [flagged(cited)],
          withheldDeferred: 1,
        });

        expect(rerunContext.state.hasPrReviewRun).toBe(true);
        expect(rerunContext.state.withheldDeferred).toBeUndefined();
      }
    );

    // The record can hold one finding twice, and a rerun can raise one twice, so
    // one problem in one file takes off one, whatever the ids and lines.
    test.each([
      ['two findings are raised again', 'review#8', 40, 40],
      ['one is held twice, its line moved', flagged().id, 40, 40],
      ['one is held twice, under a new id', 'pr-review#1', 10, 40],
      ['one is held twice, both changed', 'pr-review#1', 12, 40],
      ['one of two is raised twice', 'review#8', 40, 10],
    ])('takes off one when %s', async (_name, id, line, raisedLine) => {
      const {context: rerunContext} = await rerun([], {
        prReview: [
          flagged({id: 'pr-review#1', line: 10, outcome: 'recorded'}),
          flagged({id: 'pr-review#2', line: raisedLine, outcome: 'recorded'}),
        ],
        runStages,
        securityRecord: [flagged({line: 10}), flagged({id, line})],
        withheldDeferred: 2,
      });

      expect(rerunContext.state.withheldDeferred).toBe(1);
    });

    test('is still counted when that PR review does not raise it again', async () => {
      const {context: rerunContext} = await rerun([], {
        runStages,
        securityRecord: [flagged()],
        withheldDeferred: 1,
      });

      expect(rerunContext.state.hasPrReviewRun).toBe(true);
      expect(rerunContext.state.withheldDeferred).toBe(1);
    });

    // A later run reuses an id for another finding.
    test('is no longer counted once raised again, whatever finding an earlier accept gave its id', async () => {
      const accept = {
        finding: {
          ...flagged({file: 'src/other.ts', summary: 'Another problem.'}),
          number: 1,
        },
        reason: 'by design',
      };
      const {context: rerunContext} = await rerun([], {
        earlierAccepts: [accept],
        prReview: [flagged({id: 'pr-review#1', outcome: 'recorded'})],
        runStages,
        securityRecord: [flagged()],
        withheldDeferred: 1,
      });

      expect(rerunContext.state.withheldDeferred).toBeUndefined();
    });

    // The park's count never held a finding an accept settles, whatever id a
    // review gave it.
    test('is still counted when the rerun raises an accepted finding instead', async () => {
      const settled = flagged({
        file: 'src/other.ts',
        summary: 'Another problem.',
      });
      const {context: rerunContext} = await rerun([], {
        earlierAccepts: [
          {
            finding: {...settled, id: 'review#7', number: 1},
            reason: 'by design',
          },
        ],
        prReview: [{...settled, id: 'pr-review#1', outcome: 'recorded'}],
        runStages,
        securityRecord: [flagged(), settled],
        withheld: [flagged()],
        withheldDeferred: 1,
      });

      expect(rerunContext.state.withheldDeferred).toBe(1);
    });

    // One comes off only when the raise is proven to be a finding the count
    // covers: a count too high is acceptable, one too low is not.
    test.each<[string, Parameters<typeof rerun>[1]]>([
      [
        'an accepted finding that differs only in its fix',
        {
          earlierAccepts: [
            {
              finding: {
                ...flagged({summary: `${WORDS} Fix: sign it.`}),
                number: 1,
              },
              reason: 'by design',
            },
          ],
          prReview: [
            flagged({id: 'pr-review#1', summary: `${WORDS} Fix: sign it.`}),
          ],
        },
      ],
      [
        'an accepted finding, now more severe',
        {
          earlierAccepts: [
            {finding: {...flagged(), number: 1}, reason: 'by design'},
          ],
          prReview: [flagged({id: 'pr-review#1', severity: 'Major'})],
        },
      ],
      [
        'an older entry of the record',
        {
          prReview: [flagged({id: 'pr-review#1'})],
          withheld: [flagged({file: 'src/other.ts'})],
        },
      ],
      [
        'an entry of a record that does not say what the count covers',
        {isCoverRecorded: false, prReview: [flagged({id: 'pr-review#1'})]},
      ],
      [
        'the problem marked only by an accept’s words, settled as disputed',
        {
          earlierAccepts: [
            {
              finding: {...flagged({file: 'src/other.ts'}), number: 1},
              reason: 'by design',
            },
          ],
          prReview: [
            flagged({
              id: 'pr-review#1',
              isFlaggedSecurity: false,
              isSecurityByWords: true,
              outcome: 'disputed',
            }),
          ],
        },
      ],
      [
        'the problem in a file of the same name under a folder `a/`',
        {prReview: [flagged({file: 'a/src/flagged.ts', id: 'pr-review#1'})]},
      ],
      [
        'the problem in no file, as the counted one',
        {
          prReview: [
            flagged({file: '', id: 'pr-review#1', trackedFile: undefined}),
          ],
          withheld: [flagged({file: '', trackedFile: undefined})],
        },
      ],
      [
        'an accepted finding whose accept cites a diff’s path',
        {
          earlierAccepts: [
            {
              finding: {...flagged({file: 'b/src/flagged.ts'}), number: 1},
              reason: 'by design',
            },
          ],
          prReview: [flagged({id: 'pr-review#1'})],
        },
      ],
    ])('is still counted when the rerun raises %s', async (_name, raise) => {
      const {context: rerunContext} = await rerun([], {
        runStages,
        securityRecord: [flagged({summary: `${WORDS} Fix: drop it.`})],
        withheldDeferred: 1,
        ...raise,
      });

      expect(rerunContext.state.withheldDeferred).toBe(1);
    });

    test('is still counted when that PR review did not run', async () => {
      const {context: rerunContext} = await rerun([], {
        runPrReview: async () => {
          throw new Error('rate limit');
        },
        runStages,
        withheldDeferred: 1,
      });

      expect(rerunContext.state.withheldDeferred).toBe(1);
    });
  });
});

// What the park published is what its rerun, and a rerun of that, count from.
test('a cut-short park’s count covers the findings it withheld, not those it stopped on', () => {
  const withheld = plain({outcome: 'recorded'});
  const stopping = flagged({outcome: 'open', severity: 'Major'});
  const {files} = published({
    findings: [stopping, withheld],
    isEveryStageRun: false,
    stoppingFindings: [stopping],
    verdict: 'parked',
    withheldDeferred: 1,
    withheldProblems: ['an earlier one'],
  });

  expect(JSON.parse(files.get(SECURITY_RECORD) ?? '')).toMatchObject({
    withheldProblems: [problemKey(withheld), 'an earlier one'],
  });
  expect(JSON.parse(files.get(RECORD) ?? '')).toMatchObject({
    withheld_deferred: 2,
  });
});
