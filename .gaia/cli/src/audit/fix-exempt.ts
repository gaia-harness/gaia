/** The comment that lets a fix keep a file it left over a length limit, until the file is split. */
import path from 'node:path';
import {isMarkerStale} from '../fitness/rules/line-limit.js';
import {
  EXEMPTION_NAME,
  isExemptFrom,
  withExemption,
  withoutExemption,
} from '../util/length-exemption.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {TooLong} from './fix-length.js';
import type {FixSession} from './fix-session.js';
import {changedPaths} from './fix-session.js';
import {logEvent} from './state.js';

/**
 * Exempts each file from the limit it is over. The caller has shown that length
 * is all that failed, and the comment is committed only with a tree that then
 * passes the whole gate.
 */
export const exemptFromLimit = (
  session: FixSession,
  files: readonly TooLong[]
): void => {
  const {context, round} = session;

  if (files.length > 0) session.hasExemptedLength = true;

  for (const {file, limit} of files) {
    const absolute = path.join(context.root, file);
    const text = context.effects.readFile(absolute) ?? '';

    if (isExemptFrom(text, limit)) {
      throw new FixAbandoned(
        `line limit: ${file} fails the ${limit} limit with its exemption comment in place`,
        "the fix takes a file over the line limit, and this branch's own check is too old to read the comment that exempts it: merge the base branch, then audit again"
      );
    }

    context.effects.writeFile(absolute, withExemption(text, file, limit));
    logEvent(context, {
      file,
      kind: 'fix-length-exempted',
      limit,
      round,
    });
  }
};

/** Takes the ESLint exemption out of each file it no longer excuses. */
export const removeLintExemptions = (
  {context}: FixSession,
  files: readonly string[]
): void => {
  for (const file of files) {
    const absolute = path.join(context.root, file);

    context.effects.writeFile(
      absolute,
      withoutExemption(context.effects.readFile(absolute) ?? '', 'lint')
    );
  }
};

/** Takes the marker out of each file the fix changed that is back within the harness limit; returns whether there was one. */
export const removeStaleMarkers = ({context}: FixSession): boolean => {
  if (!context.isMaintainerRepo) return false;

  let isAnyRemoved = false;

  for (const file of changedPaths(context)) {
    const absolute = path.join(context.root, file);
    const text = context.effects.readFile(absolute) ?? '';

    if (isMarkerStale(text)) {
      context.effects.writeFile(absolute, withoutExemption(text, 'harness'));
      isAnyRemoved = true;
    }
  }

  return isAnyRemoved;
};

/** What a later repair is told of a split that was undone and of the comments the driver wrote; empty when there is neither. A split is not told to leave lengths alone. */
export const lengthNote = (
  session: FixSession,
  {isSplitting}: {isSplitting: boolean}
): string =>
  [
    session.isSplitUndone === true ?
      ' A split you made to answer a line limit was undone: its files are back as they were before it. Do not split them again.'
    : '',
    session.hasExemptedLength === true ?
      ` Leave every comment that names \`${EXEMPTION_NAME}\` where it is${isSplitting ? '' : ', and do not shorten a file because of its length'}.`
    : '',
  ].join('');
