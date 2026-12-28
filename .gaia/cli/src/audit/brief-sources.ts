import {z} from 'zod';
import path from 'node:path';
import {closingReferenceSchema, readClosingIssues} from './closing-issues.js';
import type {CaptureRow, PullRequestContext} from './distiller-input.js';
import type {Effects} from './effects.js';
import {captureKinds} from './state.js';
import {GH_TIMEOUT_SECONDS, parseJson} from './step-helpers.js';

const captureRowSchema = z.looseObject({
  answer: z.unknown().optional(),
  kind: z.literal(captureKinds),
  notes: z.string().optional(),
  question: z.string().optional(),
  text: z.string().optional(),
  ts: z.string(),
});

const captureRow = (row: z.infer<typeof captureRowSchema>): CaptureRow => {
  if (row.kind !== 'answer') {
    return {kind: row.kind, text: row.text ?? '', ts: row.ts};
  }

  const answer =
    row.answer === undefined || typeof row.answer === 'string' ?
      row.answer
    : JSON.stringify(row.answer);
  const written = [answer, row.notes].filter((text) => text !== undefined);
  const userTexts = written.length === 0 ? [row.text ?? ''] : written;
  const lines = [
    `Question: ${row.question ?? ''}`,
    ...(answer === undefined ? [] : [`Answer: ${answer}`]),
    ...(row.notes === undefined ? [] : [`Notes: ${row.notes}`]),
    ...(written.length === 0 && row.text !== undefined ? [row.text] : []),
  ];

  return {kind: row.kind, text: lines.join('\n'), ts: row.ts, userTexts};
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

// GAIA's own spans in a PR body (the cost table, audit sections, stamps) are not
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

export const readPullRequest = (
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
