/**
 * The judge's one batched ruling, in the full loop, on the Minors on the pull
 * request's own lines that the last fix round left unfixed: defer for a rare
 * edge or a design decision the issue did not make, refute as out of the
 * threat model, or redirect the repair once. A finding it gives no usable
 * ruling stays unfixed, and the run parks on it before the final gate.
 */
import {z} from 'zod';
import path from 'node:path';
import {explainedPark} from './audit-stop.js';
import {citedFileLines} from './challenge-verdict.js';
import {freshStep} from './challenge.js';
import {citesResolvableFileLine} from './citation.js';
import {firstSentence} from './comment-format.js';
import {fixFilesField} from './fix-files.js';
import {RULING_REASONING_LIMIT} from './judge.js';
import {THREAT_MODEL_PAGE, threatModelFile} from './machinery.js';
import {readPrompt} from './model.js';
import {withWordingRepair} from './prompt-parts.js';
import {comparableFile} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, readStructuredReply} from './step-helpers.js';

const PROMPT = 'judge-minors';
const REVIEW_PROMPT = '.gaia/audit/prompts/review.md';
const HEAD_READ_TIMEOUT_SECONDS = 30;

const minorDecisions = [
  'defer-design',
  'defer-edge',
  'out-of-model',
  'redirect',
] as const;

const minorRulingSchema = z.object({
  approach: z.string(),
  decision: z.literal(minorDecisions),
  evidence: z.string(),
  fix_files: z.array(z.string()),
  id: z.string(),
  reasoning: z.string(),
});

const minorRulingsSchema = z.object({rulings: z.array(minorRulingSchema)});

const MINOR_RULINGS_SCHEMA = z.toJSONSchema(minorRulingsSchema);

const minorRepliesSchema = z.object({
  rulings: z.array(minorRulingSchema.extend({fix_files: fixFilesField})),
});

/** One finding's ruling; `evidence` is checked before an out-of-model ruling stands. */
export type MinorRuling = Omit<
  z.infer<typeof minorRulingSchema>,
  'fix_files' | 'id'
> & {
  finding: Finding;
  /** The files a redirect's approach has to change, as the judge listed them. */
  fixFiles?: string[];
};

// The lines of the merge base's review prompt that name the threat model page.
const machineryLines = (context: FlowContext): Set<string> =>
  new Set(
    (
      context.effects.readFile(
        path.join(context.machineryRoot, REVIEW_PROMPT)
      ) ?? ''
    )
      .split('\n')
      .filter((line) => line.includes(THREAT_MODEL_PAGE))
  );

const reviewPromptAtHead = (context: FlowContext): string[] => {
  const shown = context.effects.run(
    'git',
    ['-C', context.root, 'cat-file', 'blob', `HEAD:${REVIEW_PROMPT}`],
    {timeoutSeconds: HEAD_READ_TIMEOUT_SECONDS}
  );

  return shown.exitCode === 0 ? shown.stdout.split('\n') : [];
};

// Whether `evidence` cites the line of the audited branch's review prompt that
// holds, word for word, the merge base's machinery line.
const citesMachineryLine = (
  context: FlowContext,
  evidence: string
): boolean => {
  const lines = citedFileLines(evidence)
    .filter(({file}) => comparableFile(file) === REVIEW_PROMPT)
    .map(({line}) => line);

  if (lines.length === 0) return false;

  const base = machineryLines(context);
  const atHead = reviewPromptAtHead(context);

  return lines.some((line) => {
    const text = line >= 1 ? atHead[line - 1] : undefined;

    return text !== undefined && base.has(text);
  });
};

// Out of model refutes the finding, so it needs the machinery line it rests
// on, and like the judge's redirect a redirect needs an approach; without one
// the finding stays unfixed.
const isStanding = (context: FlowContext, ruling: MinorRuling): boolean => {
  if (ruling.decision === 'redirect') return ruling.approach.trim() !== '';

  return (
    ruling.decision !== 'out-of-model' ||
    citesMachineryLine(context, ruling.evidence)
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

  // The machinery comes from the merge base, and a branch cut before the
  // judge shipped has no prompt for it.
  if (
    context.effects.readFile(
      path.join(context.machineryRoot, '.gaia/audit/prompts', `${PROMPT}.md`)
    ) === undefined
  ) {
    throw explainedPark(
      `the merge base has no ${PROMPT} prompt, so no judge ruled on the Minors the fix round left unfixed`,
      findings
    );
  }

  const result = await callStep(context, {
    jsonSchema: MINOR_RULINGS_SCHEMA,
    kind: 'judge',
    label: 'Judge: unfixed Minors',
    model: 'opus',
    prompt: withWordingRepair(
      context,
      readPrompt(context, PROMPT, {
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
        THREAT_MODEL_FILE: threatModelFile(context.machineryRoot),
      })
    ),
    shape: 'readOnly',
    step: freshStep(context, PROMPT),
  });

  if (!result.isOk) return [];

  const replies =
    readStructuredReply(minorRepliesSchema, result.structured, result.result)
      ?.rulings ?? [];
  const rulings = replies.flatMap(({fix_files: fixFiles, id, ...reply}) => {
    const finding = findings.find((candidate) => candidate.id === id);

    return finding === undefined ? [] : [{...reply, finding, fixFiles}];
  });
  const standing = [
    ...new Map(
      rulings
        .filter((ruling) => isStanding(context, ruling))
        .map((ruling) => [ruling.finding, ruling])
    ).values(),
  ];

  for (const {decision, finding, reasoning} of standing) {
    logEvent(context, {
      decision,
      finding: finding.id,
      kind: 'judge-minor',
      reasoning: reasoning.slice(0, RULING_REASONING_LIMIT),
    });
  }

  return standing;
};
