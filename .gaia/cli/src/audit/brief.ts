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
import type {CaptureRow, PullRequestContext} from './distiller-input.js';
import {capRows, renderDistillerInput} from './distiller-input.js';
import type {Effects} from './effects.js';
import type {CallResult, CallSpec} from './model.js';
import {AuditStop} from './model.js';
import type {Requirement} from './state.js';
import {captureKinds, requirementSchema} from './state.js';
import {parseJson} from './step-helpers.js';

export type Brief = {
  /** The PR body's approved wording, verbatim; empty when it has none. */
  approvedFile: string;
  briefFile: string;
  requirements: Requirement[];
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
  /** Closing issues read as context only: absent from runs before the rule. */
  contextOnlyIssues?: number[];
  /** Oldest capture rows left out to keep the input under the cap. */
  droppedRows: number;
  /** The closing issues that state requirements; context-only ones are left out. */
  issues: number[];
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

const distilledSchema = z.object({
  /** The input's last line, echoed back: catches a distiller that stopped early. */
  endMarker: z.string(),
  /** Every read check in the input, echoed back: catches a skipped Read page. */
  readChecks: z.array(z.string()).optional(),
  requirements: z.array(requirementSchema),
});

// The schema sent with the call requires the `readChecks` field, though an
// empty or partial array satisfies it: `provesRead` rejects a reply missing any
// check. The parse tolerates the field's absence for a prompt that never asks
// for checks.
export const DISTILLER_OUTPUT_SCHEMA = z.toJSONSchema(
  distilledSchema.required({readChecks: true})
);

const rowText = (row: z.infer<typeof captureRowSchema>): string => {
  if (row.kind !== 'answer') return row.text ?? '';

  const answer =
    typeof row.answer === 'string' ? row.answer : JSON.stringify(row.answer);
  const notes = row.notes === undefined ? '' : `\nNotes: ${row.notes}`;

  return `Question: ${row.question ?? ''}\nAnswer: ${answer}${notes}`;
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

      if (row.success) {
        rows.push({
          kind: row.data.kind,
          text: rowText(row.data),
          ts: row.data.ts,
        });
      }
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

// The repository permissions that can open a same-repository pull request.
const WRITE_PERMISSIONS = new Set(['admin', 'write']);
// A GitHub login; anything else (a bot's `name[bot]`, an unreadable author) is
// never put in an API path and is read as no write access.
const LOGIN_PATTERN = /^[a-z\d-]+$/i;

const issueSchema = z.object({
  body: z.string().nullable(),
  number: z.number(),
  title: z.string(),
  user: z.object({login: z.string()}).nullable(),
});

/**
 * Whether `login` can write to the repository. Anyone can open an issue, so
 * an issue states requirements only when its author could also have opened
 * the pull request; a permission that cannot be read counts as none.
 */
const canWrite = (
  effects: Effects,
  root: string,
  login: string | undefined
): boolean => {
  if (login === undefined || !LOGIN_PATTERN.test(login)) return false;

  const permission = effects.run(
    'gh',
    [
      'api',
      `repos/{owner}/{repo}/collaborators/${login}/permission`,
      '--jq',
      '.permission',
    ],
    {cwd: root}
  );

  return (
    permission.exitCode === 0 && WRITE_PERMISSIONS.has(permission.stdout.trim())
  );
};

const readPullRequest = (
  effects: Effects,
  root: string,
  pr: number
): PullRequestContext => {
  const view = effects.run(
    'gh',
    ['pr', 'view', String(pr), '--json', 'body,closingIssuesReferences'],
    {cwd: root}
  );

  if (view.exitCode !== 0) {
    throw new Error(`gh pr view ${pr} failed: ${view.stderr.trim()}`);
  }

  const parsed = z
    .object({
      body: z.string().nullable(),
      closingIssuesReferences: z.array(z.object({number: z.number()})),
    })
    .parse(JSON.parse(view.stdout));
  const issues = parsed.closingIssuesReferences.flatMap(({number}) => {
    const issue = effects.run(
      'gh',
      ['api', `repos/{owner}/{repo}/issues/${number}`],
      {cwd: root}
    );

    if (issue.exitCode !== 0) return [];

    const {body, title, user} = issueSchema.parse(JSON.parse(issue.stdout));

    return [
      {
        body: body ?? '',
        isRequirementSource: canWrite(effects, root, user?.login),
        number,
        title,
      },
    ];
  });

  return {description: stripGaiaSpans(parsed.body ?? ''), issues};
};

/**
 * Replaces any requirement the secret-write hook would refuse to write, so a
 * key pasted into a prompt never reaches the PR comment. A hook that cannot
 * run redacts too: posting an unchecked line is the unsafe direction.
 */
export const redactSecrets = (
  effects: Effects,
  {machineryRoot, root}: {machineryRoot: string; root: string},
  requirements: readonly Requirement[]
): Requirement[] => {
  const hook = path.join(machineryRoot, '.claude/hooks/block-secrets-write.sh');

  return requirements.map((requirement) => {
    const payload = JSON.stringify({
      tool_input: {content: requirement.text, file_path: 'brief.md'},
      tool_name: 'Write',
    });
    const checked = effects.run('bash', [hook], {cwd: root, input: payload});
    const isSafe = checked.exitCode === 0 && !checked.stdout.includes('"deny"');

    return isSafe ? requirement : (
        {...requirement, text: '[redacted: held a secret]'}
      );
  });
};

// A source is one or more of the distiller prompt's labels, joined.
const SOURCE_SEPARATOR_PATTERN = /[,;]| and /i;
// A `file` label that also names an issue would carry it past the issue check.
const PLAIN_SOURCE_PATTERN =
  /^(?:prompt|answer|message|pr description|file (?!.*(?:#|\bissues?\s*)\d).+)$/i;
const ISSUE_SOURCE_PATTERN = /^issue #(\d+)$/i;

/** Lower-cased words only, space-padded so a match starts and ends on a word. */
const toWords = (text: string): string =>
  ` ${text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;

/**
 * Drops what a context-only issue may have put in the list: a source outside
 * the prompt's labels, an issue that is not a closing one by a writer, or text
 * found word for word in a context-only issue and in no trusted source. The
 * last check is there because the issue's text can tell the distiller which
 * label to write. A paraphrase under a trusted label still passes it.
 */
const withoutContextOnlySources = (
  requirements: readonly Requirement[],
  context: PullRequestContext,
  rows: readonly CaptureRow[]
): Requirement[] => {
  const writerIssues = context.issues.filter(
    (issue) => issue.isRequirementSource
  );
  const sourceIssues = new Set(writerIssues.map((issue) => issue.number));
  const issueWords = (issue: PullRequestContext['issues'][number]): string =>
    toWords(`${issue.title}\n${issue.body}`);
  const contextOnly = context.issues
    .filter((issue) => !issue.isRequirementSource)
    .map(issueWords);
  const trusted = [
    ...rows.map((row) => toWords(row.text)),
    toWords(context.description),
    ...writerIssues.map(issueWords),
  ];

  const isTrustedLabel = (label: string): boolean => {
    const issue = ISSUE_SOURCE_PATTERN.exec(label);

    return issue === null ?
        PLAIN_SOURCE_PATTERN.test(label)
      : sourceIssues.has(Number(issue[1]));
  };

  const isCopiedFromContext = (text: string): boolean => {
    const words = toWords(text);

    return (
      words.trim() !== '' &&
      contextOnly.some((issue) => issue.includes(words)) &&
      !trusted.some((source) => source.includes(words))
    );
  };

  return requirements.filter(
    ({source, text}) =>
      source
        .split(SOURCE_SEPARATOR_PATTERN)
        .every((label) => isTrustedLabel(label.trim())) &&
      !isCopiedFromContext(text)
  );
};

/** One requirement as the brief lists it. */
const requirementLine = ({id, source, text}: Requirement): string =>
  `- ${id} (${source}): ${text}`;

/**
 * The `brief.md` every later step reads by absolute path. A person's ruling
 * binds the judging steps the way a requirement does.
 */
const renderBrief = (
  requirements: readonly Requirement[],
  rulings: readonly string[]
): string => {
  const listed =
    requirements.length === 0 ?
      `# Requirements\n\n${NO_REQUIREMENTS_LINE}\n`
    : `# Requirements\n\n${requirements.map(requirementLine).join('\n')}\n`;

  return rulings.length === 0 ?
      listed
    : `${listed}\n# Rulings by a person\n\n${rulings.join('\n')}\n`;
};

type DistillAttempt =
  | {kind: 'invalid'}
  | {kind: 'ok'; requirements: Requirement[]}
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
): Promise<Requirement[]> => {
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
  const context = readPullRequest(effects, root, pr);
  const fixed = renderDistillerInput([], context, 0).text.length;
  const {dropped, kept} = capRows(rows, fixed);
  const sources: BriefSources = {
    captureRows: kept.length,
    contextOnlyIssues: context.issues
      .filter((issue) => !issue.isRequirementSource)
      .map((issue) => issue.number),
    droppedRows: dropped,
    issues: context.issues
      .filter((issue) => issue.isRequirementSource)
      .map((issue) => issue.number),
    sessions,
    usedPrDescription: context.description !== '',
  };
  const briefFile = path.join(auditFolder, 'brief.md');
  const hasSource =
    kept.length > 0 || sources.issues.length > 0 || sources.usedPrDescription;
  let requirements: Requirement[] = [];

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

    requirements = redactSecrets(
      effects,
      {machineryRoot, root},
      withoutContextOnlySources(distilled, context, kept)
    );
  }

  effects.writeFile(briefFile, renderBrief(requirements, rulings));

  const approvedFile = path.join(auditFolder, 'approved.md');
  const approved = approvedWording(context.description);

  effects.writeFile(approvedFile, approved === '' ? '' : `${approved}\n`);

  return {approvedFile, briefFile, requirements, sources};
};
