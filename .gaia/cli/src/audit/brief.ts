import {z} from 'zod';
/**
 * The brief: the requirement list every review, challenger, fixer and judge
 * works against. A Sonnet call, retried once on an unreadable reply, distills
 * it from the branch's captured prompts, menu answers and relayed messages,
 * the issues the PR closes, and the PR description. Captures and the brief stay under the gitignored
 * `.gaia/local`; only the distilled list ever reaches GitHub.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import type {Effects} from './effects.js';
import type {CallResult, CallSpec} from './model.js';
import {AuditStop} from './model.js';
import {parseJson} from './preflight.js';
import type {CaptureKind, Requirement} from './state.js';
import {captureKinds, requirementSchema} from './state.js';

export type Brief = {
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
  /** The branch's run folder, holding `captures.list`. */
  runFolder: string;
};

/** What the brief was built from, for the comment's sources line. */
export type BriefSources = {
  captureRows: number;
  /** Oldest capture rows left out to keep the input under the cap. */
  droppedRows: number;
  issues: number[];
  sessions: number;
  usedPrDescription: boolean;
};

type CaptureRow = {kind: CaptureKind; text: string; ts: string};

type PullRequestContext = {
  description: string;
  issues: {body: string; number: number; title: string}[];
};

/** The brief's text when no source recorded any requirement. */
export const NO_REQUIREMENTS_LINE =
  'No requirements were recorded for this change.';

// Past about this many tokens of input the oldest captures are dropped, so a
// long-running branch still fits the distiller's window with room to reason.
const INPUT_TOKEN_CAP = 150_000;
const CHARACTERS_PER_TOKEN = 4;

const captureRowSchema = z.looseObject({
  answer: z.unknown().optional(),
  kind: z.literal(captureKinds),
  notes: z.string().optional(),
  question: z.string().optional(),
  text: z.string().optional(),
  ts: z.string(),
});

const distilledSchema = z.object({
  /** The input's last line, echoed back: proof the distiller read to its end. */
  endMarker: z.string(),
  requirements: z.array(requirementSchema),
});

export const DISTILLER_OUTPUT_SCHEMA = z.toJSONSchema(distilledSchema);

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
      ['issue', 'view', String(number), '--json', 'number,title,body'],
      {cwd: root}
    );

    if (issue.exitCode !== 0) return [];

    return [
      z
        .object({body: z.string(), number: z.number(), title: z.string()})
        .parse(JSON.parse(issue.stdout)),
    ];
  });

  return {description: stripGaiaSpans(parsed.body ?? ''), issues};
};

// What renderDistillerInput adds around a row's text: the `## n. kind at ts`
// header and the four newlines around the row. The index is counted at
// seven digits, far past any real row count.
const ROW_FRAMING_CHARACTERS = 20;

/** Drops the oldest rows until the whole input fits under the cap. */
export const capRows = (
  rows: readonly CaptureRow[],
  fixedCharacters: number
): {dropped: number; kept: CaptureRow[]} => {
  const budget = INPUT_TOKEN_CAP * CHARACTERS_PER_TOKEN - fixedCharacters;
  const kept: CaptureRow[] = [];
  let used = 0;

  for (const row of rows.toReversed()) {
    used +=
      row.text.length +
      row.kind.length +
      row.ts.length +
      ROW_FRAMING_CHARACTERS;
    if (used > budget) break;
    kept.unshift(row);
  }

  return {dropped: rows.length - kept.length, kept};
};

/** The one input file the distiller reads, sources labelled. */
const renderDistillerInput = (
  rows: readonly CaptureRow[],
  context: PullRequestContext,
  droppedRows: number
): string => {
  const sections: string[] = ['# Captures, oldest first', ''];

  if (droppedRows > 0) {
    sections.push(
      `(${droppedRows} oldest capture rows were left out to fit the input cap.)`,
      ''
    );
  }

  rows.forEach((row, index) => {
    sections.push(
      `## ${index + 1}. ${row.kind} at ${row.ts}`,
      '',
      row.text,
      ''
    );
  });

  if (rows.length === 0) sections.push('(no captures)', '');

  for (const issue of context.issues) {
    sections.push(
      `# issue #${issue.number}: ${issue.title}`,
      '',
      issue.body,
      ''
    );
  }

  sections.push('# PR description', '', context.description || '(empty)', '');

  return sections.join('\n');
};

// The marker is a digest of the input, so only a distiller that read to the
// last line can echo it; the same input always gives the same marker.
const withEndMarker = (input: string): {marker: string; text: string} => {
  const marker = `END-${createHash('sha256').update(input).digest('hex').slice(0, 16)}`;

  return {marker, text: `${input}\n# End of input\n\n${marker}\n`};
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

/** One requirement as the brief and the summary comment list it. */
export const requirementLine = ({id, source, text}: Requirement): string =>
  `- ${id} (${source}): ${text}`;

/** The `brief.md` every later step reads by absolute path. */
const renderBrief = (requirements: readonly Requirement[]): string =>
  requirements.length === 0 ?
    `# Requirements\n\n${NO_REQUIREMENTS_LINE}\n`
  : `# Requirements\n\n${requirements.map(requirementLine).join('\n')}\n`;

type DistillAttempt =
  | {kind: 'invalid'}
  | {kind: 'ok'; requirements: Requirement[]}
  | {kind: 'unread'};

const distill = async (
  call: (spec: Omit<CallSpec, 'deadlineSeconds'>) => Promise<CallResult>,
  prompt: string,
  marker: string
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

    return parsed.data.endMarker.trim() === marker ?
        {kind: 'ok', requirements: parsed.data.requirements}
      : {kind: 'unread'};
  };
  const first = await attempt('distiller-1', 'Brief');
  const final =
    first.kind === 'ok' ? first : await attempt('distiller-2', 'Brief (retry)');

  if (final.kind === 'ok') return final.requirements;

  throw new AuditStop(
    'parked',
    final.kind === 'unread' ?
      'the requirement distiller did not read its whole input'
    : 'the distiller returned no requirement list twice'
  );
};

/** Builds the brief and writes `brief.md` into the audit folder. */
export const buildBrief = async (
  input: BriefInput,
  call: (spec: Omit<CallSpec, 'deadlineSeconds'>) => Promise<CallResult>
): Promise<Brief> => {
  const {auditFolder, effects, machineryRoot, mainRoot, pr, root, runFolder} =
    input;
  const {rows, sessions} = readCaptureRows(effects, mainRoot, runFolder);
  const context = readPullRequest(effects, root, pr);
  const fixed = renderDistillerInput([], context, 0).length;
  const {dropped, kept} = capRows(rows, fixed);
  const sources: BriefSources = {
    captureRows: kept.length,
    droppedRows: dropped,
    issues: context.issues.map((issue) => issue.number),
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

    const distillerInput = withEndMarker(
      renderDistillerInput(kept, context, dropped)
    );

    effects.writeFile(inputFile, distillerInput.text);
    requirements = redactSecrets(
      effects,
      {machineryRoot, root},
      await distill(
        call,
        template.replaceAll('{{INPUT_FILE}}', inputFile),
        distillerInput.marker
      )
    );
  }

  effects.writeFile(briefFile, renderBrief(requirements));

  return {briefFile, requirements, sources};
};
