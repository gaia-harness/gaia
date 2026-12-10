/** Findings no fixer call can land, settled before the fixer runs. */
import path from 'node:path';
import {applyCannotFix, protectedPathStatus} from './fix-commit.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';

const ENFORCEMENT_LIST_TIMEOUT_SECONDS = 30;

/**
 * The fix verifier's ENFORCEMENT_PATHS, read from its own definition in the
 * merge base's copy, so the audited branch cannot shorten it. Unreadable
 * returns none: the verifier still refuses an edit to a listed file, so the
 * cost is only the fixer call this saves.
 */
export const readEnforcementPaths = (
  context: FlowContext
): readonly string[] => {
  const {exitCode, stdout} = context.effects.run(
    'bash',
    [
      '-c',
      // eslint-disable-next-line no-template-curly-in-string -- bash array expansion, not a template
      '. "$1" && printf "%s\\n" "${ENFORCEMENT_PATHS[@]}"',
      'enforcement-paths',
      path.join(
        context.machineryRoot,
        '.gaia/scripts/audit-fix-verify-state-lib.sh'
      ),
    ],
    {timeoutSeconds: ENFORCEMENT_LIST_TIMEOUT_SECONDS}
  );

  if (exitCode !== 0) {
    logEvent(context, {exitCode, kind: 'enforcement-paths-unread'});

    return [];
  }

  return stdout.split('\n').filter((line) => line !== '');
};

/**
 * Takes out of `targets` each finding whose own file the fixer may not edit:
 * one on the verifier's enforcement list in every run, and, in an unattended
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
    if (enforcementPaths.includes(finding.file)) {
      applyCannotFix(context, finding, {
        protectedPath: '',
        reason: `${finding.file} is on the fix verifier's enforcement list, which no fixer may edit`,
      });

      return false;
    }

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

    return true;
  });
