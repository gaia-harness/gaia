/** The summary's section on the notes: true findings nobody has to act on. */
import {z} from 'zod';
import path from 'node:path';
import {ENDS_BEFORE_FIX, problemText} from '../residue/left-row.js';
import {recordedAccepts} from './accept-settle.js';
import {
  asSentenceEnd,
  codeSpan,
  defuseMarkup,
  listText,
  plural,
} from './comment-format.js';
import {keptRowSecuritySet} from './comment-withheld.js';
import type {AuditSummary} from './comment.js';
import type {NoteFinding} from './note-finding.js';
import {citedPath} from './repo-relative.js';
import {comparableFile, findingFile, isCoveredBy} from './run-security.js';
import type {RunSecuritySet} from './run-security.js';
import {PR_BODY_FILE} from './state.js';
import {parseJson} from './step-helpers.js';

// A longer list would invite a reviewer to pad it.
const MAXIMUM_LISTED = 5;

// What `problemKey` writes: the finding's file and stated problem.
const problemKeySchema = z.tuple([z.string(), z.string()]);

const sentence = (text: string): string => asSentenceEnd(listText(text));

const placeOf = ({file, line, trackedFile}: NoteFinding): string => {
  const named = file === PR_BODY_FILE ? file : citedPath(file);
  const shown =
    trackedFile ?? (named === '' ? '' : path.posix.normalize(named));

  if (shown === '') return '';

  const cited = line === undefined ? shown : `${shown}:${line}`;

  return `${codeSpan(defuseMarkup(cited))}: `;
};

const noteLine = (note: NoteFinding): string => {
  // The review command ends a summary with a `Fix:` sentence, which a note drops.
  // With neither a closing mark nor a line break before its `Fix:`, a fix cannot
  // be told from a mid-sentence mention, so it is taken as one and still shows.
  const cut = problemText(note.summary);
  const isFixSentence =
    ENDS_BEFORE_FIX.test(cut) || /\n[\t ]*Fix:/.test(note.summary);
  const problem = isFixSentence ? cut : note.summary;
  const summary = problem === '' ? '' : `${sentence(problem)} `;

  return `- ${placeOf(note)}${summary}Rare case: ${sentence(note.rareCase)} Worst outcome: ${sentence(note.worstOutcome)}`;
};

// The set a note is held to, with the findings an accepted park withheld, which
// this run knows only by their count and keys. Undefined when the count holds
// more than the keys name, since any note could then sit beside one.
const noteSecuritySet = (summary: AuditSummary): RunSecuritySet | undefined => {
  const withheld = (summary.withheldProblems ?? []).flatMap((key) => {
    const parsed = problemKeySchema.safeParse(parseJson(key));

    return parsed.success ? [parsed.data] : [];
  });

  if ((summary.withheldDeferred ?? 0) > withheld.length) return undefined;

  const set = keptRowSecuritySet(summary);

  return {
    ...set,
    files: new Set([
      ...set.files,
      // As written too: `comparableFile` cuts some real paths short.
      ...withheld.flatMap(([file]) => [file, comparableFile(file)]),
    ]),
    words: new Set([...set.words, ...withheld.map(([, problem]) => problem)]),
  };
};

// Whether a security finding a person accepted cites `note`'s file among other
// text. An accept keeps its file as cited, with no tracked file, and
// `comparableFile` cuts some real paths short.
const isCitedByAccept = (summary: AuditSummary, note: NoteFinding): boolean => {
  const file = findingFile(note);

  return (
    file !== '' &&
    recordedAccepts(summary).some(
      ({finding}) =>
        finding.isSecurity &&
        finding.isSecurityByWords !== true &&
        path.posix.normalize(finding.file).includes(file)
    )
  );
};

/**
 * Up to `MAXIMUM_LISTED` notes, one line each, and a count of the rest. One the
 * run's or an accepted park's security findings cover is only counted.
 */
export const notesSection = (summary: AuditSummary): string[] => {
  const notes = summary.noteFindings ?? [];

  if (notes.length === 0) return [];

  const set = noteSecuritySet(summary);
  const listed =
    set === undefined ?
      []
    : notes
        .filter(
          (note) =>
            !isCoveredBy(set, note) &&
            !isCitedByAccept(summary, note) &&
            !(note.isUnlisted === true && set.files.size > 0)
        )
        .slice(0, MAXIMUM_LISTED);
  const rest = notes.length - listed.length;

  return [
    '### Notes',
    '',
    'True, but rare and harmless, so nothing was changed for them and nobody has to act.',
    '',
    ...listed.map(noteLine),
    ...(listed.length > 0 && rest > 0 ? [''] : []),
    ...(rest > 0 ?
      [`${plural(rest, listed.length > 0 ? 'more note' : 'note')} not listed.`]
    : []),
    '',
  ];
};
