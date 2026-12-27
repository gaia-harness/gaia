/**
 * The files a reviewer says a finding's fix has to change besides the finding's
 * own (`fix_files`), and the ones a finding's scope budget admits for it.
 */
import {z} from 'zod';
import type {Finding} from './state.js';
import {parseArray, stringList} from './step-helpers.js';

// Marks a listed path as a file the fix has to create.
const NEW_FILE = 'new:';

// Nearly every fix changes fewer files, so a longer list only widens the budget.
const MAXIMUM_FIX_FILES = 8;

/**
 * The list in a judge's reply. The merge base's older prompt does not explain
 * it, so a missing or misshapen one reads as empty and fails no ruling.
 */
export const fixFilesField = z.array(z.string()).catch([]);

const withoutMark = (entry: string): string =>
  entry.startsWith(NEW_FILE) ? entry.slice(NEW_FILE.length).trim() : entry;

/**
 * Sets the files `stated` lists on `finding` in place of the ones it had. Text
 * from a model: a missing or misshapen list reads as empty, and a path past the
 * cap is dropped.
 */
export const setFixFiles = (finding: Finding, stated: unknown): void => {
  const listed = stringList(stated)
    .map((entry) => entry.trim())
    .filter((entry) => {
      const file = withoutMark(entry);

      return (
        file !== '' && file !== finding.file && file !== finding.trackedFile
      );
    });
  // One file takes one slot of the cap, with its mark if any entry has it.
  const byFile = new Map<string, string>();

  for (const entry of listed) {
    const file = withoutMark(entry);

    if (!byFile.has(file) || entry.startsWith(NEW_FILE)) {
      byFile.set(file, entry);
    }
  }

  const files = [...byFile.values()].slice(0, MAXIMUM_FIX_FILES);

  if (files.length === 0) delete finding.fixFiles;
  else finding.fixFiles = files;
};

/** Adds the files a re-report lists to those `finding` has, which keep their places under the cap. */
export const addFixFiles = (finding: Finding, stated: unknown): void => {
  if (!Array.isArray(stated)) return;

  setFixFiles(finding, [...(finding.fixFiles ?? []), ...(stated as unknown[])]);
};

// The label may be written as code or bold, as a verdict keyword may.
const REPLY_LABEL = /FIX-FILES[*`]*:[\s*`]*/g;

/**
 * The list after the last `FIX-FILES:` label of a dispute's reply, since a reply
 * can echo the prompt's own line before it answers; undefined with none. The
 * array may run over several lines.
 */
export const repliedFixFiles = (reply: string): undefined | unknown[] => {
  let start: number | undefined;

  for (const label of reply.matchAll(REPLY_LABEL)) {
    start = label.index + label[0].length;
  }

  if (start === undefined) return undefined;

  const rest = reply.slice(start);

  if (!rest.startsWith('[')) return undefined;

  // A path can hold `]` itself, so the array ends at the first one that parses.
  for (const {index} of rest.matchAll(/\]/g)) {
    const list = parseArray(rest.slice(0, index + 1));

    if (list !== undefined) return list;
  }

  return undefined;
};

/**
 * Whether `finding` lists `file`, a path git gave: one that is absolute, leaves
 * the repository or names a folder matches none. A file HEAD does not hold
 * counts only when the list marks it as new.
 */
export const listsFile = (
  {fixFiles = []}: Finding,
  file: string,
  {isAtHead}: {isAtHead: boolean}
): boolean =>
  fixFiles.some(
    (entry) =>
      withoutMark(entry) === file && (isAtHead || entry.startsWith(NEW_FILE))
  );
