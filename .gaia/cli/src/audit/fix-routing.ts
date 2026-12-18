/** Findings no fixer call can land, settled before the fixer runs. */
import path from 'node:path';
import {applyCannotFix, protectedPathStatus} from './fix-commit.js';
import {isLoopAuthoredMinor, PAST_REACH_NOTE} from './minor-rubric.js';
import {NO_FIXER_MAY_EDIT} from './reason-tags.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';

const ENFORCEMENT_LIST_TIMEOUT_SECONDS = 30;

export const ENFORCEMENT_LIST_PATH =
  '.gaia/scripts/audit-fix-verify-state-lib.sh';

/**
 * The fix verifier's ENFORCEMENT_PATHS, read from its own definition in the
 * merge base's copy, so the audited branch cannot shorten it; undefined when
 * it cannot be read.
 */
export const tryReadEnforcementPaths = (
  context: FlowContext
): readonly string[] | undefined => {
  const {exitCode, stdout} = context.effects.run(
    'bash',
    [
      '-c',
      // eslint-disable-next-line no-template-curly-in-string -- bash array expansion, not a template
      '. "$1" && printf "%s\\n" "${ENFORCEMENT_PATHS[@]}"',
      'enforcement-paths',
      path.join(context.machineryRoot, ENFORCEMENT_LIST_PATH),
    ],
    {timeoutSeconds: ENFORCEMENT_LIST_TIMEOUT_SECONDS}
  );

  if (exitCode !== 0) {
    logEvent(context, {exitCode, kind: 'enforcement-paths-unread'});

    return undefined;
  }

  return stdout.split('\n').filter((line) => line !== '');
};

/**
 * The enforcement paths, none when unreadable: the verifier still refuses an
 * edit to a listed file, so the cost is only the fixer call this saves.
 */
export const readEnforcementPaths = (context: FlowContext): readonly string[] =>
  tryReadEnforcementPaths(context) ?? [];

/**
 * The fixer prompt's never-edit list. An unread list names where to read it,
 * so the fixer never sees an empty one and edits a file the verifier refuses.
 * It names the merge base's copy: the audited tree's own can be shorter. That
 * copy may be the very thing that could not be read, so the fallback also
 * bars the folders the list's files live in.
 */
export const enforcementPromptList = (
  enforcementPaths: readonly string[],
  machineryRoot: string
): string =>
  enforcementPaths.join(', ') ||
  `every path in the ENFORCEMENT_PATHS array in ${ENFORCEMENT_LIST_PATH} (before your first edit, read the copy at ${path.join(machineryRoot, ENFORCEMENT_LIST_PATH)}, not the one in the tree you are fixing; if you cannot read that copy, edit nothing under .claude/, .gaia/ or apps/web/.claude/ and return cannot_fix for a finding that needs such an edit)`;

const PROTECTED_LIST_PATH = '.gaia/autonomy-protected-paths.json';

/**
 * The globs no unattended fixer may edit under, for a prompt: the merge base's,
 * so the audited branch cannot shorten the list; none in an attended run. An
 * unread list names the file to read, so the prompt never shows an empty one.
 */
export const protectedPromptList = (context: FlowContext): string => {
  if (!context.isUnattendedAutonomy) return '';

  const {exitCode, stdout} = context.effects.run(
    'bash',
    [
      '-c',
      '. "$1" && autonomy_protected_globs "$2"',
      'protected-globs',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      context.machineryRoot,
    ],
    {timeoutSeconds: ENFORCEMENT_LIST_TIMEOUT_SECONDS}
  );
  const globs = stdout.split('\n').filter((line) => line !== '');

  if (exitCode === 0 && globs.length > 0) return globs.join(', ');

  logEvent(context, {exitCode, kind: 'protected-globs-unread'});

  return `every glob in ${path.join(context.machineryRoot, PROTECTED_LIST_PATH)} (read it; a \`package\` glob applies under each package's folder)`;
};

// A fixer decline the full loop's driver defers: the judge rules only on what
// a fixer could have reached. Any other flow keeps the decline alone.
const declinePastReach = (
  context: FlowContext,
  finding: Finding,
  reason: string
): void => {
  applyCannotFix(context, finding, {protectedPath: '', reason});

  if (isLoopAuthoredMinor(context, finding)) {
    finding.notes.push(PAST_REACH_NOTE);
  }
};

/**
 * Takes out of `targets` each finding whose own file the fixer may not edit:
 * one still absolute (outside the repository, which the verifier refuses), one
 * on the verifier's enforcement list in every run, and, in an unattended
 * run, a confirmed protected path. Each gets the fixer's cannot_fix handling;
 * the rest are returned for the fixer. An unreadable protected set routes
 * nothing here: the fixer's own cannot_fix report fails closed on it.
 */
export const routeUnfixable = (
  context: FlowContext,
  targets: readonly Finding[],
  enforcementPaths: readonly string[]
): Finding[] =>
  targets.filter((finding) => {
    // An empty file is not routed: a final-gate repair names none.
    if (path.isAbsolute(finding.file)) {
      declinePastReach(
        context,
        finding,
        `its file is outside the repository, ${NO_FIXER_MAY_EDIT}`
      );

      return false;
    }

    // Ahead of the enforcement list, so a file on both keeps its protected
    // handling.
    if (
      context.isUnattendedAutonomy &&
      finding.file !== '' &&
      protectedPathStatus(context, finding.file) === 'protected'
    ) {
      applyCannotFix(context, finding, {
        protectedPath: finding.file,
        reason:
          'its file is a protected path, which an unattended fixer may not edit',
      });

      return false;
    }

    if (enforcementPaths.includes(finding.file)) {
      declinePastReach(
        context,
        finding,
        `${finding.file} is on the fix verifier's enforcement list, ${NO_FIXER_MAY_EDIT}`
      );

      return false;
    }

    return true;
  });
