/** Saves a fix the driver is about to take out of the tree as a local patch, so no paid work is lost. */
import path from 'node:path';
import {publicName} from './challenge.js';
import {findingClass, isFixEntry} from './fix-entry.js';
import type {FixSession} from './fix-session.js';
import {listTreeChanges, readResult, workingTreeId} from './fix-session.js';
import type {AuditState, Finding} from './state.js';
import {logEvent} from './state.js';
import {git, gitText} from './step-helpers.js';

/** A saved fix. Its path is for the terminal only: a finding's note, the comment and the record are published or judged. */
export type DroppedFix = {
  /** The commit the patch applies to. */
  base: string;
  /** The findings whose fix the patch holds; empty when it holds no finding's fix, such as edits a disputed finding left. */
  findings: readonly Finding[];
  patch: string;
};

// The `findings` whose fix is among the saved `files`: not one an earlier drop
// already took out of the tree, one whose entry claims no fix, or one whose
// entry claims only files the patch leaves out.
const findingsIn = (
  session: FixSession,
  findings: readonly Finding[],
  files: readonly string[]
): Finding[] => {
  const entries = readResult(session)?.entries ?? [];

  return findings.filter((finding) => {
    if (session.dropped?.findings.includes(finding) === true) return false;

    const entry = entries.find(
      (candidate) => candidate.findingClass === findingClass(finding)
    );

    if (!isFixEntry(entry)) return false;
    if (entry === undefined) return true;

    const claimed =
      entry.changedPaths.length > 0 ? entry.changedPaths : [finding.file];

    return claimed.some((file) => files.includes(file));
  });
};

/**
 * Saves the changes about to be dropped as a patch in the audit folder: the
 * working tree against HEAD, or `range` when the tree no longer holds the fix or it is a commit, and
 * only `paths` when given. Of `targets`, it records those whose fix the patch
 * holds. No changes save nothing. A failure is logged and never thrown: the
 * caller's reset must still happen.
 */
export const saveDroppedFix = (
  session: FixSession,
  targets: readonly Finding[],
  {
    paths = [],
    range,
  }: {
    paths?: readonly string[];
    range?: {after: string; before: string};
  } = {}
): void => {
  const {context, round} = session;
  const saved = context.state.droppedFixes ?? [];
  const name = `dropped-fix-${round}-${saved.length + 1}`;
  const patch = path.join(context.auditFolder, `${name}.patch`);

  try {
    const base = range?.before ?? gitText(context, 'rev-parse', 'HEAD');
    const after = range?.after ?? workingTreeId(session, name);
    const written = git(
      context,
      'diff',
      '--binary',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      // A user's `diff.noprefix` or `diff.mnemonicPrefix` would change the
      // paths `git apply` reads.
      '--src-prefix=a/',
      '--dst-prefix=b/',
      // Git writes the file itself: a file that is not UTF-8 would not survive
      // being read as text here.
      `--output=${patch}`,
      base,
      after,
      '--',
      ...paths.map((file) => `:(literal)${file}`)
    );

    if (written.exitCode !== 0) throw new Error(written.stderr.trim());

    if ((context.effects.readFile(patch) ?? '') === '') return;

    const listed = listTreeChanges(context, base, after);
    const findings =
      'error' in listed ? targets : (
        findingsIn(
          session,
          targets,
          listed.paths.filter(
            (file) => paths.length === 0 || paths.includes(file)
          )
        )
      );

    context.state.droppedFixes = [...saved, {base, findings, patch}];
    logEvent(context, {
      findings: findings.map(({id}) => id).join(', '),
      kind: 'dropped-fix-saved',
      patch,
      round,
    });
  } catch (error) {
    logEvent(context, {
      detail: String(error).slice(0, 400),
      kind: 'dropped-fix-not-saved',
      round,
    });
  }
};

/**
 * The lines that tell the person at the terminal where each dropped fix is:
 * one for each patch that holds a fix of a finding no later round fixed, or
 * is recorded for no finding.
 */
export const droppedFixLines = ({
  droppedFixes = [],
}: Pick<AuditState, 'droppedFixes'>): string[] =>
  droppedFixes.flatMap(({base, findings, patch}) => {
    const unfixed = findings.filter(({outcome}) => outcome !== 'fixed');

    if (findings.length > 0 && unfixed.length === 0) return [];

    const names = [...new Set(unfixed.map((finding) => publicName(finding)))];
    const held =
      names.length === 0 ?
        'edits, recorded for no finding,'
      : `fix for ${names.join(', ')}`;

    return [
      `dropped ${held} saved as a patch on ${base.slice(0, 9)}: ${patch}`,
    ];
  });
