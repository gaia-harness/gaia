import {z} from 'zod';
/**
 * The brief: the requirement list every review, challenger, fixer and judge
 * works against. A Sonnet call, retried once on an unreadable reply, distills
 * it from the branch's captured prompts, menu answers and relayed messages,
 * the issues the PR closes, and the PR description. A closing issue whose
 * author cannot write to the repository is context only, never a source.
 * Captures and the brief stay under the gitignored
 * `.gaia/local`; only the distilled list ever reaches GitHub.
 */
import path from 'node:path';
import {approvedWording} from './approved-wording.js';
import {closingReferenceSchema, readClosingIssues} from './closing-issues.js';
import {withoutContextOnlySources} from './context-only-requirements.js';
import type {CaptureRow, PullRequestContext} from './distiller-input.js';
import {fitDistillerInput, renderDistillerInput} from './distiller-input.js';
import type {Effects} from './effects.js';
import type {CallResult, CallSpec} from './model.js';
import {AuditStop} from './model.js';
import type {QuotedRequirement, QuoteDrop} from './requirement-quotes.js';
import {
  collapseWhitespace,
  trackedFileReader,
  withQuotedSources,
} from './requirement-quotes.js';
import {captureKinds, requirementSchema} from './state.js';
import {GH_TIMEOUT_SECONDS, parseJson} from './step-helpers.js';

export type Brief = {
  /** The PR body's approved wording, verbatim; empty when it has none. */
  approvedFile: string;
  briefFile: string;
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
  /** Rulings a person made on earlier heads, one brief line each. */
  rulings?: readonly string[];
  /** The branch's run folder, holding `captures.list`. */
  runFolder: string;
};

/** What the brief was built from, for the comment's sources line. */
export type BriefSources = {
  captureRows: number;
  /** Distilled requirements the context-only filter dropped; `withoutContextOnlySources` says which. */
  contextOnlyDropped?: number;
  /** Closing issues read as context only: absent from runs before the rule. */
  contextOnlyIssues?: number[];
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
export class DistillationStop extends AuditStop {
  constructor(message: string) {
    super('parked', message);
  }
}

/** The brief's text when no source recorded any requirement. */
export const NO_REQUIREMENTS_LINE =
  'No requirements were recorded for this change.';

const captureRowSchema = z.looseObject({
  answer: z.unknown().optional(),
  kind: z.literal(captureKinds),
  notes: z.string().optional(),
  question: z.string().optional(),
  text: z.string().optional(),
  ts: z.string(),
});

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

const captureRow = (row: z.infer<typeof captureRowSchema>): CaptureRow => {
  if (row.kind !== 'answer') {
    return {kind: row.kind, text: row.text ?? '', ts: row.ts};
  }

  const answer =
    typeof row.answer === 'string' ? row.answer : JSON.stringify(row.answer);
  const notes = row.notes === undefined ? '' : `\nNotes: ${row.notes}`;

  return {
    kind: row.kind,
    text: `Question: ${row.question ?? ''}\nAnswer: ${answer}${notes}`,
    ts: row.ts,
    userTexts: row.notes === undefined ? [answer] : [answer, row.notes],
  };
};

/** Every capture row of the listed sessions, oldest first, repeats dropped. */
export const readCaptureRows = (
  effects: Effects,
  mainRoot: string,
  runFolder: string
): {rows: CaptureRow[]; sessions: number} => {
  const sessionIds = (
    effects.readFile(path.join(runFolder, 'captures.list')) ?? ''
  )
    .split('\n')
    .filter((line) => /^[\w-]{1,128}$/.test(line));
  const sessions = new Set(sessionIds);
  const rows: CaptureRow[] = [];

  for (const sessionId of sessions) {
    const file = path.join(
      mainRoot,
      '.gaia/local/captures',
      `${sessionId}.jsonl`
    );

    for (const line of (effects.readFile(file) ?? '').split('\n')) {
      const row = captureRowSchema.safeParse(parseJson(line));

      if (row.success) rows.push(captureRow(row.data));
    }
  }

  // A stable sort keeps a session's own order among rows of the same second.
  const ordered = rows.toSorted((a, b) => a.ts.localeCompare(b.ts));
  const seenPrompts = new Set<string>();

  // A /loop or wakeup re-fires the same prompt word for word: it adds nothing.
  const deduplicated = ordered.filter((row) => {
    if (row.kind !== 'prompt') return true;
    if (seenPrompts.has(row.text)) return false;
    seenPrompts.add(row.text);

    return true;
  });

  return {rows: deduplicated, sessions: sessions.size};
};

// GAIA's own spans in a PR body (build cost, audit sections, stamps) are not
// the author's description of the change.
const GAIA_SPAN_PATTERN =
  /<!-- ?(gaia[:-][\w:-]*?):start ?-->[\s\S]*?<!-- ?\1:end ?-->/g;
const GAIA_COMMENT_PATTERN = /<!-- ?gaia[:-][^>]*-->/g;

/** A PR description without GAIA's marker spans. */
export const stripGaiaSpans = (body: string): string =>
  body
    .replaceAll(GAIA_SPAN_PATTERN, '')
    .replaceAll(GAIA_COMMENT_PATTERN, '')
    .trim();

const readPullRequest = (
  effects: Effects,
  root: string,
  pr: number
): PullRequestContext & {leftOut: string[]} => {
  const view = effects.run(
    'gh',
    ['pr', 'view', String(pr), '--json', 'body,closingIssuesReferences'],
    {cwd: root, timeoutSeconds: GH_TIMEOUT_SECONDS}
  );

  if (view.exitCode !== 0) {
    throw new Error(`gh pr view ${pr} failed: ${view.stderr.trim()}`);
  }

  const parsed = z
    .object({
      body: z.string().nullable(),
      closingIssuesReferences: z.array(closingReferenceSchema),
    })
    .parse(JSON.parse(view.stdout));
  const {issues, leftOut} = readClosingIssues(
    effects,
    root,
    parsed.closingIssuesReferences
  );

  return {description: stripGaiaSpans(parsed.body ?? ''), issues, leftOut};
};

const REDACTED = '[redacted: held a secret]';

/**
 * Replaces any requirement text or quote the secret-write hook would refuse to
 * write, so a key pasted into a prompt never reaches the PR comment. A hook
 * that cannot run redacts too: posting an unchecked line is the unsafe
 * direction.
 */
export const redactSecrets = (
  effects: Effects,
  {machineryRoot, root}: {machineryRoot: string; root: string},
  requirements: readonly QuotedRequirement[]
): QuotedRequirement[] => {
  const hook = path.join(machineryRoot, '.claude/hooks/block-secrets-write.sh');

  const isSafe = (content: string): boolean => {
    const payload = JSON.stringify({
      tool_input: {content, file_path: 'brief.md'},
      tool_name: 'Write',
    });
    const checked = effects.run('bash', [hook], {cwd: root, input: payload});

    return checked.exitCode === 0 && !checked.stdout.includes('"deny"');
  };

  return requirements.map((requirement) => {
    const {quote, text} = requirement;

    // One hook run covers the usual case where neither holds a secret.
    if (isSafe(quote === undefined ? text : `${text}\n${quote}`)) {
      return requirement;
    }

    const isTextSafe = isSafe(text);
    const isQuoteSafe = quote === undefined || isSafe(quote);
    // A secret that spans the join, or a hook that fails only on the longer
    // input, flags neither part alone: redact both.
    const isNeitherFlagged = isTextSafe && isQuoteSafe;

    return {
      ...requirement,
      ...((!isTextSafe || isNeitherFlagged) && {text: REDACTED}),
      ...(quote !== undefined &&
        (!isQuoteSafe || isNeitherFlagged) && {quote: REDACTED}),
    };
  });
};

// U+0085 is a line break that `\s` does not match.
const oneLine = (text: string): string =>
  collapseWhitespace(text.replaceAll('\u0085', ' '));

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

/**
 * The `brief.md` every later step reads by absolute path. A person's ruling
 * binds the judging steps the way a requirement does.
 */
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

type DistillAttempt =
  | {kind: 'invalid'}
  | {kind: 'ok'; requirements: QuotedRequirement[]}
  | {kind: 'unread'};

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
  const attempt = async (
    step: string,
    label: string
  ): Promise<DistillAttempt> => {
    const result = await call({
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

    const parsed = distilledSchema.safeParse(result.structured);

    if (!result.isOk || !parsed.success) return {kind: 'invalid'};

    return provesRead(proof, parsed.data) ?
        {kind: 'ok', requirements: parsed.data.requirements}
      : {kind: 'unread'};
  };
  const first = await attempt('distiller-1', 'Brief');
  const final =
    first.kind === 'ok' ? first : await attempt('distiller-2', 'Brief (retry)');

  if (final.kind === 'ok') return final.requirements;

  throw new DistillationStop(
    final.kind === 'unread' ?
      'the requirement distiller did not read its whole input'
    : 'the distiller returned no requirement list twice'
  );
};

/**
 * Builds the brief and writes `brief.md` into the audit folder, with the
 * approved wording beside it in `approved.md`: the distiller paraphrases, and
 * approved text reaches the fixer only as written.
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
  const {context, dropped, kept} = fitDistillerInput(
    rows,
    readPullRequest(effects, root, pr)
  );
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
    let quoted: QuotedRequirement[] = trusted.map(
      ({quote: _unchecked, ...rest}) => rest
    );

    if (template.includes('`quote`')) {
      const checked = withQuotedSources(trusted, {
        context,
        readRepositoryFile: trackedFileReader(effects, root),
        rows: kept,
      });

      quoted = checked.kept;
      sources.quoteDropped = checked.dropped;
    }

    requirements = redactSecrets(effects, {machineryRoot, root}, quoted);

    // A redacted quote is evidence of nothing, so its requirement goes.
    if (sources.quoteDropped !== undefined) {
      const held = requirements.filter(({quote}) => quote === REDACTED);

      requirements = requirements.filter(({quote}) => quote !== REDACTED);
      sources.quoteDropped = [
        ...sources.quoteDropped,
        ...held.map(({id}) => ({id, reason: 'quote held a secret' as const})),
      ];
    }
  }

  effects.writeFile(briefFile, renderBrief(requirements, rulings));

  const approvedFile = path.join(auditFolder, 'approved.md');
  const approved = approvedWording(context.description);

  effects.writeFile(approvedFile, approved === '' ? '' : `${approved}\n`);

  return {approvedFile, briefFile, requirements, sources};
};
