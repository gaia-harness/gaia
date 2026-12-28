/** The summary comment's section on the notes: true findings nobody has to act on. */
import path from 'node:path';
import {codeSpan, defuseMarkup, listText, plural} from './comment-format.js';
import {keptRowSecuritySet} from './comment-withheld.js';
import type {AuditSummary} from './comment.js';
import type {NoteFinding} from './note-finding.js';
import {citedPath} from './repo-relative.js';
import {isCoveredBy} from './run-security.js';

// A longer list would invite a reviewer to pad it.
const MAXIMUM_LISTED = 5;

const sentence = (text: string): string => {
  const line = listText(text);

  return /[!.?]$/.test(line) ? line : `${line}.`;
};

const placeOf = ({file, line, trackedFile}: NoteFinding): string => {
  const named = citedPath(file);
  const shown =
    trackedFile ?? (named === '' ? '' : path.posix.normalize(named));

  if (shown === '') return '';

  const cited = line === undefined ? shown : `${shown}:${line}`;

  return `${codeSpan(defuseMarkup(cited))}: `;
};

const noteLine = (note: NoteFinding): string => {
  const summary = note.summary === '' ? '' : `${sentence(note.summary)} `;

  return `- ${placeOf(note)}${summary}Rare case: ${sentence(note.rareCase)} Worst outcome: ${sentence(note.worstOutcome)}`;
};

/**
 * Up to `MAXIMUM_LISTED` notes, one line each, and a count of the rest. One the
 * run's security findings cover is only counted.
 */
export const notesSection = (summary: AuditSummary): string[] => {
  const notes = summary.noteFindings ?? [];

  if (notes.length === 0) return [];

  const set = keptRowSecuritySet(summary);
  const listed = notes
    .filter(
      (note) =>
        !isCoveredBy(set, note) &&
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
