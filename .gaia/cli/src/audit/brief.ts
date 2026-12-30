/**
 * The brief: the requirement list every review, challenger, fixer and judge
 * works against. A Sonnet call, retried once on an unreadable reply, distills
 * it from the branch's captured prompts, menu answers and relayed messages,
 * the issues the PR closes, and the PR description, which counts only when none
 * of the others states a requirement and never by its design choices. A closing
 * issue whose author cannot write to the repository is context only, never a
 * source.
 * Captures and the brief stay under the gitignored
 * `.gaia/local`; only the distilled list ever reaches GitHub.
 */
import {z} from 'zod';
import path from 'node:path';
import {
  APPROVED_WORDING_HEADING,
  bodySection,
  DESIGN_CHOICES_HEADING,
  withoutSection,
} from './approved-wording.js';
import {AuditStop} from './audit-stop.js';
import {readCaptureRows, readPullRequest} from './brief-sources.js';
import {withoutContextOnlySources} from './context-only-requirements.js';
import {
  withoutDescriptionLabels,
  withoutDescriptionQuotes,
  withStatedSources,
} from './description-demands.js';
import {DESCRIPTION_FILE_NAME} from './description-review.js';
import {fitDistillerInput, renderDistillerInput} from './distiller-input.js';
import type {Effects} from './effects.js';
import type {CallResult, CallSpec} from './model.js';
import {REDACTED, redactSecrets, UNCHECKED_REDACTED} from './redact-secrets.js';
import type {QuotedRequirement, QuoteDrop} from './requirement-quotes.js';
import {
  oneLine,
  trackedFileReader,
  withQuotedSources,
} from './requirement-quotes.js';
import {requirementSchema} from './state.js';

export type Brief = {
  /** The PR body's approved wording, verbatim; empty when it has none. */
  approvedFile: string;
  briefFile: string;
  /** The whole PR description, GAIA's own spans left out; absent when it is empty. */
  descriptionFile?: string;
  /** The design choices the PR body states, verbatim; empty when it has none. */
  designChoicesFile: string;
  requirements: QuotedRequirement[];
  sources: BriefSources;
};

export type BriefInput = {
  auditFolder: string;
  effects: Effects;
  /** The trusted machinery copy (machinery.ts). */
  machineryRoot: string;
  mainRoot: string;
  pr: number;
  root: string;
  /**
   * Rulings a person made on any head of this PR, security ones left out, as
   * list items ready for the brief.
   */
  rulings?: readonly string[];
  /** The branch's run folder, holding `captures.list`. */
  runFolder: string;
};

/** What the brief was built from, for the `brief-sources` event and the summary's lines on what the audit did not use. */
export type BriefSources = {
  captureRows: number;
  /** Distilled requirements the context-only filter dropped; `withoutContextOnlySources` says which. */
  contextOnlyDropped?: number;
  /** Closing issues read as context only: absent from runs before the rule. */
  contextOnlyIssues?: number[];
  /** Requirements dropped because only the PR description states them. */
  descriptionDropped?: number;
  /** Oldest capture rows left out to keep the input under the cap. */
  droppedRows: number;
  /** The closing issues that state requirements; context-only ones are left out. */
  issues: number[];
  /** Closing references not read, so neither source nor context. */
  leftOutIssues?: string[];
  /** Requirements the quote check dropped, each with its reason. */
  quoteDropped?: QuoteDrop[];
  sessions: number;
  usedPrDescription: boolean;
};

/** The distiller's own parked stop, apart from a tree change `call` parks on. */
class DistillationStop extends AuditStop {
  override readonly isUnfinishedOnly: boolean = true;

  constructor(message: string) {
    super('parked', message);
  }
}

/** The brief's text when no source recorded any requirement. */
export const NO_REQUIREMENTS_LINE =
  'No requirements were recorded for this change.';

const quotedRequirementSchema = requirementSchema.extend({quote: z.string()});

const distilledSchema = z.object({
  /** The input's last line, echoed back: catches a distiller that stopped early. */
  endMarker: z.string(),
  /** Every read check in the input, echoed back: catches a skipped Read page. */
  readChecks: z.array(z.string()).optional(),
  requirements: z.array(quotedRequirementSchema.partial({quote: true})),
});

// The schema sent with the call requires the `readChecks` field and each
// requirement's `quote`, though an empty or partial array satisfies the first
// (`provesRead` rejects a reply missing any check) and the quote check drops a
// requirement with an empty quote. The parse still tolerates both fields'
// absence.
export const DISTILLER_OUTPUT_SCHEMA = z.toJSONSchema(
  distilledSchema.required({readChecks: true}).extend({
    requirements: z.array(quotedRequirementSchema),
  })
);

/**
 * One requirement as the brief lists it, its quote on the indented line below.
 * Every field is collapsed to one line, so none can open a line of its own.
 */
const requirementLine = ({
  id,
  quote,
  source,
  text,
}: QuotedRequirement): string => {
  const head = `- ${oneLine(id)} (${oneLine(source)}): ${oneLine(text)}`;

  return quote === undefined ? head : `${head}\n  Quote: "${oneLine(quote)}"`;
};

/** The brief's note on quotes, so every step that reads it holds to it. */
const quoteNote = (requirements: readonly QuotedRequirement[]): string =>
  requirements.some(({quote}) => quote !== undefined) ?
    "Each `Quote:` line holds the words of the requirement's source it rests on; a requirement binds only as far as its quote supports it.\n\n"
  : '';

/** A person's ruling binds the judging steps the way a requirement does. */
const renderBrief = (
  requirements: readonly QuotedRequirement[],
  rulings: readonly string[]
): string => {
  const listed =
    requirements.length === 0 ?
      `# Requirements\n\n${NO_REQUIREMENTS_LINE}\n`
    : `# Requirements\n\n${quoteNote(requirements)}${requirements.map(requirementLine).join('\n')}\n`;

  return rulings.length === 0 ?
      listed
    : `${listed}\n# Rulings by a person\n\n${rulings.join('\n')}\n`;
};

type DistillAttempt = {isRetried?: boolean} & (
  | {kind: 'invalid'}
  | {kind: 'ok'; requirements: QuotedRequirement[]}
  | {kind: 'unread'}
);

/** What a reply must echo; an absent part is one the prompt never asks for. */
type ReadProof = {marker?: string; readChecks?: readonly string[]};

const provesRead = (
  proof: ReadProof,
  reply: z.infer<typeof distilledSchema>
): boolean => {
  if (proof.marker !== undefined && reply.endMarker.trim() !== proof.marker) {
    return false;
  }
  if (proof.readChecks === undefined) return true;

  const echoed = new Set((reply.readChecks ?? []).map((check) => check.trim()));

  return proof.readChecks.every((check) => echoed.has(check));
};

const distill = async (
  call: (spec: Omit<CallSpec, 'deadlineSeconds'>) => Promise<CallResult>,
  prompt: string,
  proof: ReadProof
): Promise<QuotedRequirement[]> => {
  const attempt = async ({
    isFinalTry,
    label,
    step,
  }: {
    isFinalTry: boolean;
    label: string;
    step: string;
  }): Promise<DistillAttempt> => {
    const result = await call({
      isFinalTry,
      jsonSchema: DISTILLER_OUTPUT_SCHEMA,
      kind: 'distiller',
      label,
      model: 'sonnet',
      prompt,
      shape: 'readOnly',
      step,
    });

    if (result.isRateLimited) {
      throw new AuditStop('interrupted', 'the distiller hit a rate limit');
    }

    const {isOk, isRetried, structured} = result;
    const parsed = distilledSchema.safeParse(structured);

    if (!isOk || !parsed.success) return {isRetried, kind: 'invalid'};

    return provesRead(proof, parsed.data) ?
        {kind: 'ok', requirements: parsed.data.requirements}
      : {isRetried, kind: 'unread'};
  };
  const first = await attempt({
    isFinalTry: false,
    label: 'Brief',
    step: 'distiller-1',
  });
  const final =
    first.kind === 'ok' || first.isRetried === true ?
      first
    : await attempt({
        isFinalTry: true,
        label: 'Brief (retry)',
        step: 'distiller-2',
      });

  if (final.kind === 'ok') return final.requirements;

  throw new DistillationStop(
    final.kind === 'unread' ?
      'the requirement distiller did not read its whole input'
    : 'the distiller returned no requirement list twice'
  );
};

/**
 * Builds the brief and writes `brief.md` into the audit folder, with the
 * approved wording beside it in `approved.md` and the stated design choices in
 * `design-choices.md`: the distiller paraphrases, and drops a choice that is no
 * requirement, so both reach their readers only as written. The whole
 * description goes to `description.md`, for the first review.
 */
export const buildBrief = async (
  input: BriefInput,
  call: (spec: Omit<CallSpec, 'deadlineSeconds'>) => Promise<CallResult>
): Promise<Brief> => {
  const {
    auditFolder,
    effects,
    machineryRoot,
    mainRoot,
    pr,
    root,
    rulings = [],
    runFolder,
  } = input;
  const {rows, sessions} = readCaptureRows(effects, mainRoot, runFolder);
  const pullRequest = readPullRequest(effects, root, pr);
  const {context, dropped, kept} = fitDistillerInput(rows, {
    ...pullRequest,
    description: withoutSection(
      pullRequest.description,
      DESIGN_CHOICES_HEADING
    ),
  });
  const sources: BriefSources = {
    captureRows: kept.length,
    contextOnlyIssues: context.issues
      .filter((issue) => !issue.isRequirementSource)
      .map((issue) => issue.number),
    droppedRows: dropped,
    issues: context.issues
      .filter((issue) => issue.isRequirementSource)
      .map((issue) => issue.number),
    leftOutIssues: context.leftOut,
    sessions,
    usedPrDescription: context.description !== '',
  };
  const briefFile = path.join(auditFolder, 'brief.md');
  const hasSource =
    kept.length > 0 || sources.issues.length > 0 || sources.usedPrDescription;
  let requirements: QuotedRequirement[] = [];

  if (hasSource) {
    const inputFile = path.join(auditFolder, 'distiller-input.md');
    const template = effects.readFile(
      path.join(machineryRoot, '.gaia/audit/prompts/distiller.md')
    );

    if (template === undefined) {
      throw new Error('cannot read .gaia/audit/prompts/distiller.md');
    }

    const distillerInput = renderDistillerInput(kept, context, dropped);

    effects.writeFile(inputFile, distillerInput.text);
    const distilled = await distill(
      call,
      template.replaceAll('{{INPUT_FILE}}', inputFile),
      // The prompt comes from the merge base, and one that never asks for
      // the marker or the read checks would have the distiller guess them.
      {
        marker:
          template.includes('endMarker') ? distillerInput.marker : undefined,
        readChecks:
          template.includes('readChecks') ?
            distillerInput.readChecks
          : undefined,
      }
    );

    const trusted = withoutContextOnlySources(distilled, context, kept);

    sources.contextOnlyDropped = distilled.length - trusted.length;

    // A prompt from a merge base that never asks for a quote still gets one,
    // forced by the schema and never asked to be verbatim, so it is removed
    // unchecked: checking would drop requirements over a quote nobody asked for,
    // and showing it would pass a guess off as evidence.
    let demands = withoutDescriptionLabels(
      trusted.map(({quote: _unchecked, ...rest}) => rest)
    );

    if (template.includes('`quote`')) {
      const quoteSources = {
        context,
        readRepositoryFile: trackedFileReader(effects, root),
        rows: kept,
      };
      const labelled = withStatedSources(trusted, quoteSources);
      const checked = withQuotedSources(labelled, quoteSources);

      demands = withoutDescriptionQuotes(
        checked.kept,
        quoteSources,
        labelled.filter((requirement) => !checked.kept.includes(requirement))
      );
      sources.quoteDropped = checked.dropped;
    }

    // Settled before the secret check: a requirement it drops still shows that
    // the user stated one.
    sources.descriptionDropped = demands.dropped;

    const redacted: QuoteDrop[] = [];

    requirements = await redactSecrets(
      effects,
      {
        machineryRoot,
        onQuoteRedacted: (id, reason) => redacted.push({id, reason}),
        root,
      },
      demands.kept
    );

    // A redacted quote is evidence of nothing, so its requirement goes.
    if (sources.quoteDropped !== undefined) {
      requirements = requirements.filter(
        ({quote}) => quote !== REDACTED && quote !== UNCHECKED_REDACTED
      );
      sources.quoteDropped = [...sources.quoteDropped, ...redacted];
    }
  }

  effects.writeFile(briefFile, renderBrief(requirements, rulings));

  const writeSection = (name: string, heading: string): string => {
    const file = path.join(auditFolder, name);
    const section = bodySection(pullRequest.description, heading);

    effects.writeFile(file, section === '' ? '' : `${section}\n`);

    return file;
  };

  const descriptionFile = path.join(auditFolder, DESCRIPTION_FILE_NAME);
  const isDescribed = pullRequest.description !== '';

  if (isDescribed) {
    effects.writeFile(descriptionFile, `${pullRequest.description}\n`);
  }

  return {
    approvedFile: writeSection('approved.md', APPROVED_WORDING_HEADING),
    briefFile,
    ...(isDescribed ? {descriptionFile} : {}),
    designChoicesFile: writeSection(
      'design-choices.md',
      DESIGN_CHOICES_HEADING
    ),
    requirements,
    sources,
  };
};
