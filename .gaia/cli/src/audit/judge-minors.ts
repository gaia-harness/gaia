/**
 * The judge's one batched ruling, in the full loop, on the Minors on the pull
 * request's own lines that the last fix round left unfixed: defer for a rare
 * edge or a design decision the issue did not make, refute as out of the
 * threat model, or redirect the repair once. A finding it gives no usable
 * ruling stays unfixed, and the run parks on it before the final gate.
 */
import {z} from 'zod';
import {citedFileLines} from './challenge-verdict.js';
import {findingLocation, freshStep} from './challenge.js';
import {citesResolvableFileLine, VERDICT_TEXT_LIMIT} from './citation.js';
import {firstSentence} from './comment-format.js';
import {readPrompt} from './model.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, readStructuredReply} from './step-helpers.js';

const minorDecisions = [
  'defer-design',
  'defer-edge',
  'out-of-model',
  'redirect',
] as const;

const minorRulingsSchema = z.object({
  rulings: z.array(
    z.object({
      approach: z.string(),
      decision: z.literal(minorDecisions),
      evidence: z.string(),
      id: z.string(),
      reasoning: z.string(),
    })
  ),
});

const MINOR_RULINGS_SCHEMA = z.toJSONSchema(minorRulingsSchema);

/** One finding's ruling; `evidence` is checked before an out-of-model ruling stands. */
export type MinorRuling = Omit<
  z.infer<typeof minorRulingsSchema>['rulings'][number],
  'id'
> & {
  finding: Finding;
};

// Out of model refutes the finding, so like the judge's own refute it needs a
// `file:line` the driver can resolve, and like its redirect a redirect needs an
// approach; without one the finding stays unfixed.
const isStanding = (context: FlowContext, ruling: MinorRuling): boolean => {
  if (ruling.decision === 'redirect') return ruling.approach.trim() !== '';

  return (
    ruling.decision !== 'out-of-model' ||
    citesResolvableFileLine(context, ruling.evidence)
  );
};

/**
 * The refutation an out-of-model ruling records: its reasoning's first
 * sentence, which the comment shows, led by the resolved `file:line` from its
 * evidence when that sentence cites none.
 */
export const minorRefutation = (
  context: FlowContext,
  {evidence, reasoning}: Pick<MinorRuling, 'evidence' | 'reasoning'>
): string => {
  const reason = firstSentence(reasoning);

  if (citesResolvableFileLine(context, reason)) return reason;

  const cited = citedFileLines(evidence)
    .map(({file, line}) => `${file}:${line}`)
    .find((citation) => citesResolvableFileLine(context, citation));

  return cited === undefined ? reason : `${cited}: ${reason}`;
};

/** Asks the judge, in one call, to rule on each of `findings`; a failed call rules on none. */
export const judgeMinors = async (
  context: FlowContext,
  findings: readonly Finding[]
): Promise<MinorRuling[]> => {
  if (findings.length === 0) return [];

  const result = await callStep(context, {
    jsonSchema: MINOR_RULINGS_SCHEMA,
    kind: 'judge',
    label: 'Judge: unfixed Minors',
    model: 'opus',
    prompt: readPrompt(context, 'judge-minors', {
      BRIEF_FILE: context.briefFile,
      FINDINGS: JSON.stringify(
        findings.map((finding) => ({
          failure_scenario: finding.failureScenario,
          file: finding.file,
          id: finding.id,
          line: finding.line,
          notes: finding.notes,
          summary: finding.summary,
        })),
        undefined,
        2
      ),
    }),
    shape: 'readOnly',
    step: freshStep(context, 'judge-minors'),
  });

  if (!result.isOk) return [];

  const replies =
    readStructuredReply(minorRulingsSchema, result.structured, result.result)
      ?.rulings ?? [];
  const rulings = replies.flatMap((reply) => {
    const finding = findings.find((candidate) => candidate.id === reply.id);

    return finding === undefined ? [] : [{...reply, finding}];
  });
  const standing = [
    ...new Map(
      rulings
        .filter((ruling) => isStanding(context, ruling))
        .map((ruling) => [ruling.finding, ruling])
    ).values(),
  ];

  for (const {decision, finding, reasoning} of standing) {
    context.state.rulings.push({
      findingId: finding.id,
      securityText: `Judge on a security finding: ${decision}.`,
      text: `Judge on ${finding.id} (${findingLocation(finding)}): ${decision}. ${reasoning.slice(0, VERDICT_TEXT_LIMIT)}`,
    });
    logEvent(context, {decision, finding: finding.id, kind: 'judge-minor'});
  }

  return standing;
};
